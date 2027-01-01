'use strict';
// Orquestador: manifiesto remoto (con verificación Ed25519) → Java → Minecraft + Fabric
// → modpack (con rollback seguro y hashes SHA-256) → opciones → lanzar.
// No depende de Electron: el proceso principal y las pruebas lo usan directamente.
const fsp = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const http = require('./http');
const { ensureJava, inspectJava } = require('./java');
const { MinecraftInstaller, buildLaunchArgs, toArgFile } = require('./minecraft');
const { syncPack } = require('./modpack');
const { ensureServer } = require('./servers-dat');
const hardware = require('./hardware');
const { verifyManifest, redactSecrets } = require('./security');

/**
 * Comparador SemVer 2.0 real (soporta prereleases como 2.6.0-alpha.1 < 2.6.0-alpha.2 < 2.6.0).
 */
function cmpVersion(a, b) {
  const parse = (v) => {
    const clean = String(v || '0.0.0').trim().replace(/^v/i, '').split('+')[0];
    const dash = clean.indexOf('-');
    const coreStr = dash >= 0 ? clean.slice(0, dash) : clean;
    const preStr = dash >= 0 ? clean.slice(dash + 1) : '';
    const core = coreStr.split('.').map((x) => parseInt(x, 10) || 0);
    const pre = preStr ? preStr.split('.').filter(Boolean) : [];
    return { core, pre };
  };
  const A = parse(a);
  const B = parse(b);
  for (let i = 0; i < Math.max(A.core.length, B.core.length); i++) {
    const d = (A.core[i] || 0) - (B.core[i] || 0);
    if (d) return Math.sign(d);
  }
  if (!A.pre.length && !B.pre.length) return 0;
  if (!A.pre.length) return 1;
  if (!B.pre.length) return -1;
  for (let i = 0; i < Math.max(A.pre.length, B.pre.length); i++) {
    if (i >= A.pre.length) return -1;
    if (i >= B.pre.length) return 1;
    const pa = A.pre[i];
    const pb = B.pre[i];
    const na = /^\d+$/.test(pa);
    const nb = /^\d+$/.test(pb);
    if (na && nb) {
      const diff = Number(pa) - Number(pb);
      if (diff) return Math.sign(diff);
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (pa !== pb) {
      return pa < pb ? -1 : 1;
    }
  }
  return 0;
}

function javaLen(prep) { return String(prep.java.path).length + 3; }

function cleanEnv() {
  const env = { ...process.env };
  for (const k of ['JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS', 'CLASSPATH']) delete env[k];
  return env;
}

function texturasDelPack(overrides) {
  const e = overrides?.get('options.txt');
  if (!e) return [];
  const l = e.getData().toString('utf8').split(/\r?\n/).find((x) => x.startsWith('resourcePacks:'));
  try {
    const v = JSON.parse(l.slice('resourcePacks:'.length));
    return Array.isArray(v) ? v.filter((p) => typeof p === 'string' && p.startsWith('file/')) : [];
  } catch { return []; }
}

function argsJavaJugador(texto) {
  if (!texto || typeof texto !== 'string') return [];
  return texto.split(/\s+/).filter((a) => /^-(XX:|D[\w.]+=?|X(?!mx|ms|ss)\w)/.test(a) && a.length < 200).slice(0, 30);
}

/** Calcula porcentaje, velocidad suavizada (B/s) y ETA (s) para eventos de progreso. */
class ProgressMeter {
  constructor(emit) {
    this.emit = emit;
    this.stage = '';
    this.lastBytes = 0;
    this.lastTime = Date.now();
    this.speedBps = 0;
  }

  send(p) {
    const payload = { ...p };
    if (payload.etapa !== this.stage) {
      this.stage = payload.etapa || '';
      this.lastBytes = payload.bytes ? (payload.actual || 0) : 0;
      this.lastTime = Date.now();
      this.speedBps = 0;
    }
    if (payload.total > 0) {
      payload.porcentaje = Math.max(0, Math.min(100, Number(((payload.actual / payload.total) * 100).toFixed(1))));
    } else {
      payload.porcentaje = null;
    }
    if (payload.bytes && payload.total > 0) {
      const now = Date.now();
      const dt = (now - this.lastTime) / 1000;
      if (dt >= 0.15) {
        const db = (payload.actual || 0) - this.lastBytes;
        const instant = db > 0 ? db / dt : 0;
        this.speedBps = this.speedBps > 0 ? (this.speedBps * 0.65 + instant * 0.35) : instant;
        this.lastBytes = payload.actual || 0;
        this.lastTime = now;
      }
      payload.velocidadBps = Math.max(0, Math.round(this.speedBps));
      const remaining = Math.max(0, payload.total - (payload.actual || 0));
      payload.etaSeg = this.speedBps > 1024 ? Math.ceil(remaining / this.speedBps) : null;
    }
    this.emit(payload);
  }
}

class QuantumCore {
  constructor(cfg, dataDir, { onProgress = () => {}, onLog = () => {}, launcherVersion = '2.9.0', getSecrets = () => [], enlacePrivado = null } = {}) {
    this.enlacePrivado = enlacePrivado;
    this.cfg = cfg;
    this.launcherVersion = launcherVersion;
    this.getSecrets = getSecrets;
    this.dirs = {
      data: dataDir,
      shared: path.join(dataDir, 'compartido'),
      runtime: path.join(dataDir, 'compartido', 'runtime'),
      game: path.join(dataDir, 'instancias', cfg.instancia),
      cache: path.join(dataDir, 'cache'),
      modpacks: path.join(dataDir, 'modpacks'),
    };
    this.meter = new ProgressMeter(onProgress);
    this.onProgress = (p) => this.meter.send(p);
    this.logLines = [];
    this.gameLog = [];
    this.onLog = onLog;
    this.child = null;
    this.activeAbort = null;
    this.lastManifestStatus = { verified: false, unsigned: true, keyId: null };
  }

  log(line) {
    const clean = redactSecrets(line, this.getSecrets());
    const l = `[${new Date().toLocaleTimeString('es-CO', { hour12: false })}] ${clean}`;
    this.logLines.push(l);
    if (this.logLines.length > 4000) this.logLines.splice(0, 1000);
    this.onLog(l);
  }

  cancelarPreparacion() {
    if (this.activeAbort && !this.activeAbort.signal.aborted) {
      this.activeAbort.abort();
      this.log('Cancelación solicitada por el jugador.');
      return true;
    }
    return false;
  }

  // ---------- Manifiesto remoto + verificación Ed25519 ----------
  verificarManifiesto(m) {
    const sec = this.cfg.seguridad || {};
    const status = verifyManifest(m, sec.clavePublicaManifest || '', {
      requireSignature: !!sec.exigirFirma,
    });
    this.lastManifestStatus = status;
    if (status.verified) {
      this.log(`Manifiesto verificado con firma Ed25519 (keyId: ${status.keyId || 'default'}).`);
    } else if (status.unsigned) {
      this.log('Aviso de seguridad: el manifiesto aún no incluye firma Ed25519 (se valida con hashes de integridad del archivo).');
    }
    return status;
  }

  /** La última copia leída, sin pedir nada a internet. */
  async manifiestoGuardado() {
    try { return JSON.parse(await fsp.readFile(path.join(this.dirs.cache, 'manifest.json'), 'utf8')); } catch { return null; }
  }

  async leerManifiesto({ signal = null } = {}) {
    const cacheFile = path.join(this.dirs.cache, 'manifest.json');
    try {
      const sep = this.cfg.urls.manifiesto.includes('?') ? '&' : '?';
      const m = await http.fetchJson(`${this.cfg.urls.manifiesto}${sep}t=${Date.now()}`, { retries: 1, timeoutMs: 15000, signal });
      if (!m?.modpack?.url || !m?.modpack?.version) throw new Error('El manifiesto no tiene modpack.version/modpack.url');
      this.verificarManifiesto(m);
      await fsp.mkdir(this.dirs.cache, { recursive: true });
      await fsp.writeFile(cacheFile, JSON.stringify(m, null, 1));
      return { ...m, desdeCache: false, firmaEstado: this.lastManifestStatus };
    } catch (e) {
      // Si la firma criptográfica es inválida o falta cuando es obligatoria, NO caer a caché ni continuar.
      if (/^MANIFEST_/.test(String(e?.code || ''))) throw e;
      if (http.isAbortError(e)) throw e;
      this.log(`No se pudo leer el manifiesto (${e.message}). Se usa la última copia guardada.`);
      try {
        const cached = JSON.parse(await fsp.readFile(cacheFile, 'utf8'));
        this.verificarManifiesto(cached);
        return { ...cached, desdeCache: true, firmaEstado: this.lastManifestStatus };
      } catch (ce) {
        if (/^MANIFEST_/.test(String(ce?.code || ''))) throw ce;
        return null;
      }
    }
  }

  async leerNoticias() {
    const cacheFile = path.join(this.dirs.cache, 'noticias.json');
    try {
      const sep = this.cfg.urls.noticias.includes('?') ? '&' : '?';
      const n = await http.fetchJson(`${this.cfg.urls.noticias}${sep}t=${Date.now()}`, { retries: 1, timeoutMs: 10000 });
      await fsp.mkdir(this.dirs.cache, { recursive: true });
      await fsp.writeFile(cacheFile, JSON.stringify(n));
      return n;
    } catch {
      try { return JSON.parse(await fsp.readFile(cacheFile, 'utf8')); } catch { return { noticias: [] }; }
    }
  }

  async leerRemoto(nombre, url) {
    const cacheFile = path.join(this.dirs.cache, `${nombre}.json`);
    if (!url) { try { return JSON.parse(await fsp.readFile(cacheFile, 'utf8')); } catch { return null; } }
    try {
      const sep = url.includes('?') ? '&' : '?';
      const n = await http.fetchJson(`${url}${sep}t=${Date.now()}`, { retries: 1, timeoutMs: 10000 });
      await fsp.mkdir(this.dirs.cache, { recursive: true });
      await fsp.writeFile(cacheFile, JSON.stringify(n));
      return n;
    } catch {
      try { return JSON.parse(await fsp.readFile(cacheFile, 'utf8')); } catch { return null; }
    }
  }

  async estadoInstalacion() {
    try { return JSON.parse(await fsp.readFile(path.join(this.dirs.game, '.quantum', 'estado.json'), 'utf8')); } catch { return null; }
  }

  async infoRollback() {
    const rbMeta = path.join(this.dirs.game, '.quantum', 'rollback', 'meta.json');
    try {
      const meta = JSON.parse(await fsp.readFile(rbMeta, 'utf8'));
      const mrpack = path.join(this.dirs.modpacks, `${this.cfg.instancia}-${meta.packVersion}.mrpack`);
      if (meta.packVersion && await http.exists(mrpack)) {
        return { disponible: true, version: meta.packVersion, fecha: meta.fecha || null, mrpack };
      }
    } catch { /* sin respaldo */ }
    return { disponible: false, version: null, fecha: null };
  }

  async guardarSnapshotRollback(prevVersion) {
    if (!prevVersion) return;
    const prevMrpack = path.join(this.dirs.modpacks, `${this.cfg.instancia}-${prevVersion}.mrpack`);
    const prevEstado = path.join(this.dirs.game, '.quantum', 'estado.json');
    if (!(await http.exists(prevMrpack)) || !(await http.exists(prevEstado))) return;
    const rbDir = path.join(this.dirs.game, '.quantum', 'rollback');
    await fsp.mkdir(rbDir, { recursive: true });
    await fsp.copyFile(prevEstado, path.join(rbDir, 'estado.json'));
    await fsp.writeFile(path.join(rbDir, 'meta.json'), JSON.stringify({
      packVersion: prevVersion,
      fecha: new Date().toISOString(),
    }, null, 1));
  }

  async limpiarModpacksAntiguos(keepVersions = new Set()) {
    let entries = [];
    try { entries = await fsp.readdir(this.dirs.modpacks); } catch { return; }
    for (const f of entries) {
      if (!f.startsWith(`${this.cfg.instancia}-`) || !f.endsWith('.mrpack')) continue;
      const keep = [...keepVersions].some((v) => v && f === `${this.cfg.instancia}-${v}.mrpack`);
      if (!keep) await fsp.rm(path.join(this.dirs.modpacks, f), { force: true }).catch(() => {});
    }
  }

  /** Revierte el modpack a la versión anterior guardada en el snapshot de rollback. */
  async rollbackModpack({ ajustes = {}, hw = null } = {}) {
    const info = await this.infoRollback();
    if (!info.disponible) throw new Error('No hay ninguna versión anterior del modpack disponible para revertir.');
    this.log(`Iniciando rollback del modpack a la versión ${info.version}…`);
    const rep = await syncPack({
      gameDir: this.dirs.game,
      mrpackFile: info.mrpack,
      packVersion: info.version,
      repair: true,
      ligeros: new Set(),
      onProgress: this.onProgress,
      log: (l) => this.log(l),
    });
    const rbDir = path.join(this.dirs.game, '.quantum', 'rollback');
    await fsp.rm(rbDir, { recursive: true, force: true }).catch(() => {});
    this.onProgress({ etapa: 'listo', texto: `Modpack revertido a ${info.version}` });
    this.log(`Rollback completado a ${info.version} (${rep.descargados} descargados, ${rep.copiados} copiados).`);
    return { packVersion: info.version, reporte: rep };
  }

  /** Mods propios del jugador y revisión anti-trampas de mods, texturas y shaders. */
  async antitrampas(index, overrides) {
    const { analizarMod, analizarTexturas } = require('./anticheat');
    const g = this.dirs.game;
    const bloq = path.join(g, '.quantum', 'bloqueados');
    const dirJ = path.join(this.dirs.data, 'mods-jugador');
    let estado = {}; try { estado = JSON.parse(await fsp.readFile(path.join(dirJ, 'estado.json'), 'utf8')); } catch { /* */ }
    let lista = []; try { lista = (await fsp.readdir(dirJ)).filter((f) => /\.jar$/i.test(f)); } catch { /* */ }
    const delPack = new Set(index.files.map((f) => path.basename(f.path).toLowerCase()));
    for (const f of lista) {
      const e = estado[f] || (estado[f] = { activo: true });
      if (!e.activo) continue;
      const r = analizarMod(await fsp.readFile(path.join(dirJ, f)), f);
      Object.assign(e, { ok: r.ok, motivo: r.motivo, nombre: r.nombre || f });
      if (!r.ok) { this.log(`Anti-trampas: mod bloqueado ${f}: ${r.motivo}`); continue; }
      if (delPack.has(f.toLowerCase())) continue;
      await fsp.copyFile(path.join(dirJ, f), path.join(g, 'mods', `jugador--${f}`));
      this.log(`Mod propio activado: ${f}`);
    }
    if (lista.length) await fsp.writeFile(path.join(dirJ, 'estado.json'), JSON.stringify(estado, null, 1)).catch(() => {});
    const propios = new Set([...index.files.map((f) => f.path), ...[...overrides.keys()]]);
    for (const [carpeta, analizar] of [['resourcepacks', true], ['shaderpacks', false]]) {
      let fs2 = []; try { fs2 = await fsp.readdir(path.join(g, carpeta)); } catch { continue; }
      for (const f of fs2) {
        if (propios.has(`${carpeta}/${f}`)) continue;
        const abs = path.join(g, carpeta, f);
        let r = { ok: !/x-?ray|ore\s*finder/i.test(f), motivo: 'Los paquetes X-Ray están prohibidos.' };
        if (r.ok && analizar && /\.zip$/i.test(f)) { try { r = analizarTexturas(await fsp.readFile(abs), f); } catch { /* */ } }
        if (r.ok) continue;
        await fsp.mkdir(bloq, { recursive: true });
        await fsp.rename(abs, path.join(bloq, f)).catch(() => fsp.rm(abs, { recursive: true, force: true }));
        this.log(`Anti-trampas: ${carpeta}/${f} bloqueado (${r.motivo})`);
      }
    }
  }

  /** ¿Hay versión nueva del modpack o del launcher? */
  async comprobarActualizacion() {
    const m = await this.leerManifiesto();
    const est = await this.estadoInstalacion();
    const rb = await this.infoRollback();
    return {
      manifiesto: m,
      instalada: est?.packVersion || null,
      disponible: m?.modpack?.version || null,
      hayNueva: !!(m && (!est || est.packVersion !== m.modpack.version)),
      launcherNuevo: !!(m?.launcher?.version && cmpVersion(m.launcher.version, this.launcherVersion) > 0),
      firmaEstado: this.lastManifestStatus,
      rollback: rb,
    };
  }

  async diagnostico({ customJavaPath = '' } = {}) {
    const est = await this.estadoInstalacion();
    const java = await inspectJava({
      runtimeDir: this.dirs.runtime,
      customPath: customJavaPath,
      major: this.cfg.java || 21,
      allowSystem: this.cfg.usarJavaDelSistema !== false,
    });
    const rb = await this.infoRollback();
    let espacioLibreMB = null;
    try {
      if (typeof fsp.statfs === 'function') {
        const st = await fsp.statfs(this.dirs.data);
        espacioLibreMB = Math.floor((Number(st.bavail ?? st.bfree ?? 0) * Number(st.bsize || 0)) / 1048576);
      }
    } catch { /* ignorar */ }
    return {
      version: this.launcherVersion,
      modpackInstalado: est?.packVersion || null,
      minecraft: this.cfg.minecraft,
      fabricLoader: this.cfg.fabricLoader,
      java,
      firmaManifiesto: this.lastManifestStatus,
      rollback: rb,
      espacioLibreMB,
      rutas: this.dirs,
    };
  }

  // ---------- Instalación ----------
  async descargarPack(m, { signal = null } = {}) {
    const p = m.modpack;
    const file = path.join(this.dirs.modpacks, `${this.cfg.instancia}-${p.version}.mrpack`);
    const expect = { sha256: p.sha256, sha512: p.sha512, sha1: p.sha1, size: p.size };
    if (!expect.sha256 && !expect.sha512 && !expect.sha1) {
      throw new Error(`El manifiesto del modpack ${p.version} no incluye ningún hash de verificación (sha256/sha512/sha1). Descarga cancelada por seguridad.`);
    }
    if (await http.isValid(file, expect)) return file;
    if (p.size > 0) await http.checkDiskSpace(this.dirs.modpacks, p.size * 2);
    let got = 0;
    this.log(`Descargando modpack ${p.version}`);
    // Con `privado`, el manifiesto trae el número del archivo y la web da un enlace temporal solo a los testers.
    const url = p.privado && this.enlacePrivado ? await this.enlacePrivado(p.privado) : p.url;
    await http.download(url, file, expect, (n) => {
      got += n;
      this.onProgress({
        etapa: 'modpack',
        texto: `Descargando modpack ${p.version}`,
        actual: Math.max(0, got),
        total: p.size || 0,
        bytes: true,
      });
    }, { signal });
    return file;
  }

  async preparar({ reparar = false, ajustes = {}, hw = null, sinTexturas = false } = {}) {
    const t0 = Date.now();
    this.activeAbort = new AbortController();
    const signal = this.activeAbort.signal;
    try {
      this.log(`Preparando instalación${reparar ? ' (reparación completa)' : ''}`);
      await fsp.mkdir(this.dirs.game, { recursive: true });

      // 1) Manifiesto y modpack
      this.onProgress({ etapa: 'manifiesto', texto: 'Buscando actualizaciones…' });
      const m = await this.leerManifiesto({ signal });
      const est = await this.estadoInstalacion();
      let mrpack;
      let packVersion;
      if (m) {
        mrpack = await this.descargarPack(m, { signal });
        packVersion = m.modpack.version;
      } else if (est) {
        const f = path.join(this.dirs.modpacks, `${this.cfg.instancia}-${est.packVersion}.mrpack`);
        if (!(await http.exists(f))) throw new Error('No hay conexión y falta el modpack. Conéctate a internet.');
        mrpack = f; packVersion = est.packVersion;
      } else {
        throw new Error('No hay conexión a internet para la primera instalación. Revisa tu conexión y vuelve a intentarlo.');
      }

      const { readPack } = require('./modpack');
      const { index, overrides } = await readPack(mrpack);
      const mcVersion = index.dependencies.minecraft || this.cfg.minecraft;
      const loaderVersion = index.dependencies['fabric-loader'] || this.cfg.fabricLoader;

      // 2) Java
      this.onProgress({ etapa: 'java', texto: 'Comprobando Java…' });
      const java = await ensureJava({
        runtimeDir: this.dirs.runtime,
        customPath: reparar ? '' : (ajustes.javaPath || ''),
        major: this.cfg.java || 21,
        adoptiumApi: this.cfg.endpoints?.adoptium,
        onProgress: this.onProgress,
        log: (l) => this.log(l),
        allowSystem: this.cfg.usarJavaDelSistema !== false && !reparar,
        signal,
      });
      this.log(`Java ${java.version} (${java.origen}): ${java.path}`);

      // 3) Minecraft + Fabric
      const mc = new MinecraftInstaller({ sharedDir: this.dirs.shared, endpoints: this.cfg.endpoints, onProgress: this.onProgress, log: (l) => this.log(l) });
      const install = await mc.install({ mcVersion, loaderVersion, verify: reparar, signal });

      // 4) Modpack (con snapshot previo para rollback automático en caso de fallo)
      const ligeros = new Set();
      const modoLigero = ajustes.modoLigero ?? (hw ? hardware.PERFILES[hardware.perfilAuto(hw)].ligero : false);
      if (modoLigero) {
        for (const f of index.files) {
          const name = path.basename(f.path);
          if ((this.cfg.modsLigeros || []).some((p) => name.toLowerCase().startsWith(p.toLowerCase()))) ligeros.add(f.path);
        }
      }
      const elegidos = ajustes.modulos || {};
      const porId = new Map((this.cfg.modulos || []).map((x) => [x.id, x]));
      const activo = (mod, n = 0) => (elegidos[mod.id] ?? mod.defecto !== false) && (!mod.requiere || n > 5 || !porId.has(mod.requiere) || activo(porId.get(mod.requiere), n + 1));
      for (const mod of this.cfg.modulos || []) {
        if (activo(mod) || !Array.isArray(mod.prefijos)) continue;
        for (const f of index.files) {
          const name = path.basename(f.path).toLowerCase();
          if (f.path.startsWith('mods/') && mod.prefijos.some((p) => name.startsWith(p.toLowerCase()))) ligeros.add(f.path);
        }
      }
      for (const nombre of ajustes.modsOff || []) {
        const f = index.files.find((x) => x.path === `mods/${nombre}`);
        if (f && f.env && f.env.server !== 'required') ligeros.add(f.path);
      }

      const packAnterior = est?.packVersion || null;
      const changingPack = !!(packAnterior && packAnterior !== packVersion);
      if (changingPack) await this.guardarSnapshotRollback(packAnterior);

      let rep;
      try {
        rep = await syncPack({
          gameDir: this.dirs.game,
          mrpackFile: mrpack,
          packVersion,
          repair: reparar,
          ligeros,
          onProgress: this.onProgress,
          log: (l) => this.log(l),
          signal,
        });
      } catch (err) {
        if (changingPack) {
          const rb = await this.infoRollback();
          if (rb.disponible) {
            this.log(`Error actualizando modpack (${err.message}). Restaurando versión anterior ${rb.version}…`);
            try {
              await syncPack({
                gameDir: this.dirs.game,
                mrpackFile: rb.mrpack,
                packVersion: rb.version,
                repair: true,
                ligeros,
                onProgress: this.onProgress,
                log: (l) => this.log(l),
              });
            } catch (rbe) {
              this.log(`No se pudo completar la restauración automática: ${rbe.message}`);
            }
          }
        }
        throw err;
      }

      this.log(`Modpack ${packVersion}: ${rep.descargados} descargados, ${rep.copiados} copiados, ${rep.borrados} borrados, ${rep.respetados} ajustes del jugador respetados`);

      // Conservar solo la versión actual + 1 versión anterior de respaldo para rollback.
      const keep = new Set([packVersion]);
      const rbInfo = await this.infoRollback();
      if (rbInfo.disponible && rbInfo.version) keep.add(rbInfo.version);
      await this.limpiarModpacksAntiguos(keep);

      if (changingPack) {
        await fsp.rm(path.join(this.dirs.game, 'showdown'), { recursive: true, force: true }).catch(() => {});
        this.log('Motor de combates de Cobblemon regenerado por cambio de modpack');
      }
      await this.antitrampas(index, overrides);

      const modShaders = (this.cfg.modulos || []).find((x) => x.id === 'shaders');
      if (modShaders) {
        try {
          const f = path.join(this.dirs.game, 'config', 'iris.properties');
          let t = ''; try { t = await fsp.readFile(f, 'utf8'); } catch { /* aún no existe */ }
          const linea = `enableShaders=${activo(modShaders)}`;
          t = /^enableShaders=.*$/m.test(t) ? t.replace(/^enableShaders=.*$/m, linea) : `${t}${t && !t.endsWith('\n') ? '\n' : ''}${linea}\n`;
          if (modShaders.pack && !/^shaderPack=.+$/m.test(t)) t += `shaderPack=${modShaders.pack}\n`;
          await fsp.mkdir(path.dirname(f), { recursive: true }); await fsp.writeFile(f, t);
        } catch (e) { this.log(`No se pudo ajustar los shaders: ${e.message}`); }
      }

      // 5) servers.dat y options.txt
      const s = this.cfg.servidor;
      await ensureServer(path.join(this.dirs.game, 'servers.dat'), { nombre: s.nombre, ip: `${s.host}:${s.puerto}`, aceptarTexturas: true }, this.cfg.servidoresAntiguos || [], this.cfg.soloServidor === true);
      const optFile = path.join(this.dirs.game, 'options.txt');
      if (!(await http.exists(optFile))) {
        const perfil = ajustes.perfil && ajustes.perfil !== 'auto' ? ajustes.perfil : hardware.perfilAuto(hw || hardware.detectar());
        await fsp.writeFile(optFile, hardware.optionsTxt(perfil, this.cfg.opcionesIniciales || {}));
        this.log(`options.txt creado con el perfil gráfico "${perfil}"`);
      }
      if (ajustes.idiomaJuego) await this.ponerOpcion('lang', ajustes.idiomaJuego);
      await this.aplicarTeclas(m && m.teclas);
      await this.texturas(sinTexturas, texturasDelPack(overrides));
      this.onProgress({ etapa: 'listo', texto: 'Todo listo', actual: 1, total: 1 });
      this.log(`Instalación verificada en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      return { java, install, packVersion, mcVersion, loaderVersion, reporte: rep, rollback: rbInfo };
    } finally {
      this.activeAbort = null;
    }
  }

  /** Pone las teclas recomendadas aunque ya se hubieran aplicado. Devuelve false si el juego aún no se ha abierto nunca. */
  async restablecerTeclas() {
    let remotas = null;
    try { const m = await this.leerManifiesto(); remotas = m && m.teclas; } catch { /* sin conexión: las que trae el launcher */ }
    return this.aplicarTeclas(remotas, true);
  }

  async aplicarTeclas(remotas, forzar = false) {
    const t = remotas && remotas.mapa && remotas.version ? remotas : this.cfg.teclas;
    if (!t || !t.mapa) return false;
    const marca = path.join(this.dirs.game, '.quantum', 'teclas.json');
    let hecha = 0; try { hecha = JSON.parse(await fsp.readFile(marca, 'utf8')).version || 0; } catch { /* primera vez */ }
    if (!forzar && hecha >= t.version) return false;
    const optFile = path.join(this.dirs.game, 'options.txt');
    let txt = ''; try { txt = await fsp.readFile(optFile, 'utf8'); } catch { return false; }
    const lineas = txt.split(/\r?\n/).filter(Boolean);
    for (const [k, v] of Object.entries(t.mapa)) {
      const clave = `key_${k}:`; const i = lineas.findIndex((l) => l.startsWith(clave));
      if (i >= 0) lineas[i] = `${clave}${v}`; else lineas.push(`${clave}${v}`);
    }
    await fsp.writeFile(optFile, `${lineas.join('\n')}\n`);
    await fsp.mkdir(path.dirname(marca), { recursive: true });
    await fsp.writeFile(marca, JSON.stringify({ version: t.version }));
    this.log(`Controles del evento aplicados (versión ${t.version})`);
    return true;
  }

  async ponerOpcion(clave, valor) {
    const optFile = path.join(this.dirs.game, 'options.txt');
    let txt = '';
    try { txt = await fsp.readFile(optFile, 'utf8'); } catch { return; }
    const lineas = txt.split(/\r?\n/).filter(Boolean);
    const i = lineas.findIndex((l) => l.startsWith(`${clave}:`));
    if (i >= 0) lineas[i] = `${clave}:${valor}`; else lineas.push(`${clave}:${valor}`);
    await fsp.writeFile(optFile, `${lineas.join('\n')}\n`);
  }

  async aplicarPerfil(perfilId) {
    const optFile = path.join(this.dirs.game, 'options.txt');
    const p = hardware.PERFILES[perfilId];
    if (!p) throw new Error('Perfil desconocido');
    let txt = '';
    try { txt = await fsp.readFile(optFile, 'utf8'); } catch { /* */ }
    const map = new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => { const i = l.indexOf(':'); return [l.slice(0, i), l.slice(i + 1)]; }));
    if (!map.size) { await fsp.mkdir(this.dirs.game, { recursive: true }); await fsp.writeFile(optFile, hardware.optionsTxt(perfilId, this.cfg.opcionesIniciales || {})); return; }
    for (const k of ['renderDistance', 'simulationDistance', 'graphicsMode', 'particles', 'entityShadows', 'biomeBlendRadius', 'maxFps']) map.set(k, String(p[k]));
    await fsp.writeFile(optFile, `${[...map].map(([k, v]) => `${k}:${v}`).join('\n')}\n`);
  }

  async texturas(sinTexturas, obligatorias = []) {
    const optFile = path.join(this.dirs.game, 'options.txt');
    const guardadas = path.join(this.dirs.game, '.quantum', 'texturas.json');
    const base = ['vanilla', 'fabric'];
    let txt = '';
    try { txt = await fsp.readFile(optFile, 'utf8'); } catch { return; }
    const lineas = txt.split(/\r?\n/).filter(Boolean);
    const i = lineas.findIndex((l) => l.startsWith('resourcePacks:'));
    let actual = [];
    try { actual = i >= 0 ? JSON.parse(lineas[i].slice('resourcePacks:'.length)) : []; } catch { actual = []; }
    if (!Array.isArray(actual)) actual = [];
    const soloBase = actual.every((p) => base.includes(p));
    const escribir = async (lista) => {
      const l = `resourcePacks:${JSON.stringify(lista)}`;
      if (i >= 0) lineas[i] = l; else lineas.push(l);
      const j = lineas.findIndex((x) => x.startsWith('incompatibleResourcePacks:'));
      if (j >= 0) lineas[j] = 'incompatibleResourcePacks:[]';
      await fsp.writeFile(optFile, `${lineas.join('\n')}\n`);
    };
    if (sinTexturas) {
      if (!soloBase) {
        await fsp.mkdir(path.dirname(guardadas), { recursive: true });
        if (!(await http.exists(guardadas))) await fsp.writeFile(guardadas, JSON.stringify(actual));
        await escribir(base);
      }
      this.log('Modo seguro: inicio sin paquetes de texturas');
      return;
    }
    let lista = actual;
    if (await http.exists(guardadas)) {
      try {
        const g = JSON.parse(await fsp.readFile(guardadas, 'utf8'));
        if (soloBase && Array.isArray(g) && g.length) { lista = g; this.log('Paquetes de texturas restaurados'); }
      } catch { /* archivo dañado: se ignora */ }
      await fsp.rm(guardadas, { force: true });
    }
    const presentes = [];
    for (const p of obligatorias) {
      if (!p.startsWith('file/')) continue;
      if (await http.exists(path.join(this.dirs.game, 'resourcepacks', p.slice(5)))) presentes.push(p);
    }
    const final = [...lista.filter((p) => !presentes.includes(p)), ...presentes];
    for (const b of [...base].reverse()) if (!final.includes(b)) final.unshift(b);
    if (JSON.stringify(final) !== JSON.stringify(actual)) await escribir(final);
  }

  // ---------- Lanzar ----------
  async lanzar(prep, cuenta, ajustes = {}, { onStarted = () => {} } = {}) {
    const g = this.dirs.game;
    const natives = path.join(g, '.quantum', 'natives');
    const mc = new MinecraftInstaller({ sharedDir: this.dirs.shared, endpoints: this.cfg.endpoints, log: (l) => this.log(l) });
    await mc.extractNatives(prep.install.libs, natives);
    const s = this.cfg.servidor;
    const args = buildLaunchArgs(prep.install, mc.dirs, {
      account: { ...cuenta, clientId: this.cfg.microsoft?.clientId },
      gameDir: g, nativesDir: natives,
      ramMB: ajustes.ramMB || this.cfg.ram?.defectoMB || 4096,
      width: ajustes.ancho, height: ajustes.alto, fullscreen: !!ajustes.pantallaCompleta,
      quickPlay: ajustes.conectarDirecto === false ? '' : `${s.hostDirecto || s.host}:${s.puerto}`,
      launcherVersion: this.launcherVersion,
      jvmExtra: [...(this.cfg.jvmExtra || []), ...argsJavaJugador(ajustes.javaArgs)],
    });
    const all = [...args.jvm, args.mainClass, ...args.game];
    const argFile = path.join(g, '.quantum', 'args.txt');
    const largo = all.reduce((n, a) => n + String(a).length + 3, javaLen(prep));
    const usarArchivo = largo > 30000 || process.env.QUANTUM_ARGFILE === '1';
    if (usarArchivo) await fsp.writeFile(argFile, toArgFile(all), { mode: 0o600 });
    const javaBin = ajustes.consolaJava ? prep.java.console : prep.java.path;
    const secrets = [cuenta.accessToken, cuenta.refreshToken, ...this.getSecrets()].filter(Boolean);
    const seguro = (t) => redactSecrets(t, secrets);
    this.log(`Iniciando Minecraft ${prep.mcVersion} (Fabric ${prep.loaderVersion}) como ${cuenta.nombre} [${cuenta.tipo === 'microsoft' ? 'premium' : 'no premium'}], RAM ${ajustes.ramMB || 4096} MB`);
    const gameLog = []; this.gameLog = gameLog;
    const startedAt = Date.now();
    const crashDir = path.join(g, 'crash-reports');
    const crashBefore = new Set(await fsp.readdir(crashDir).catch(() => []));
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(javaBin, usarArchivo ? [`@${argFile}`] : all, { cwd: g, windowsHide: false, env: cleanEnv() });
      } catch (e) { reject(e); return; }
      this.child = child;
      const take = (d) => {
        for (const line of seguro(d.toString('utf8')).split(/\r?\n/)) {
          if (!line) continue;
          gameLog.push(line); if (gameLog.length > 3000) gameLog.shift();
          this.onLog(line);
        }
      };
      child.stdout.on('data', take);
      child.stderr.on('data', take);
      child.on('error', (e) => { this.child = null; reject(new Error(`No se pudo iniciar Java: ${e.message}`)); });
      child.on('spawn', () => onStarted(child.pid));
      child.on('close', async (code) => {
        this.child = null;
        await fsp.rm(argFile, { force: true }).catch(() => {});
        const after = await fsp.readdir(crashDir).catch(() => []);
        const nuevo = after.filter((f) => !crashBefore.has(f)).sort().pop();
        let crash = null;
        if (nuevo) crash = { archivo: path.join(crashDir, nuevo), texto: seguro(await fsp.readFile(path.join(crashDir, nuevo), 'utf8').catch(() => '')) };
        const minutos = ((Date.now() - startedAt) / 60000).toFixed(1);
        this.log(`Minecraft se cerró (código ${code}) tras ${minutos} min`);
        const fallo = code !== 0 || !!crash;
        let logFile = null;
        if (fallo) {
          logFile = path.join(g, 'logs', `quantum-error-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
          await fsp.mkdir(path.dirname(logFile), { recursive: true });
          await fsp.writeFile(logFile, seguro([...this.logLines, '----- Salida del juego -----', ...gameLog].join('\n'))).catch(() => {});
        }
        resolve({ code, fallo, crash, log: gameLog.slice(-400).join('\n'), logFile });
      });
    });
  }

  detener() { if (this.child) this.child.kill(); }
}

module.exports = { argsJavaJugador, QuantumCore, cmpVersion, texturasDelPack, ProgressMeter };
