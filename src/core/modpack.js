'use strict';
// Instala/actualiza el modpack (.mrpack de Modrinth) dentro de la instancia del evento.
//
// Reglas de actualización:
//  - mods/, resourcepacks/, shaderpacks/: siempre iguales al modpack (hash verificado).
//    Los .jar de mods/ que no estén en el modpack se borran.
//  - config/ y demás overrides: se copian la primera vez. Después solo se sobrescriben
//    si el organizador cambió ese archivo en la versión nueva (respeta lo que toque el jugador).
//  - options.txt y servers.dat NUNCA se copian del paquete (los gestiona el launcher aparte).
//  - Nunca se tocan saves/, screenshots/, logs/, crash-reports/.
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const http = require('./http');
const zip = require('./zip');

const ENFORCED = ['mods/', 'resourcepacks/', 'shaderpacks/'];
const NEVER_COPY = new Set(['options.txt', 'servers.dat', 'servers.dat_old']);
const NEVER_TOUCH = ['saves/', 'screenshots/', 'logs/', 'crash-reports/', '.quantum/'];

const hashBuf = (buf, algo = 'sha1') => crypto.createHash(algo).update(buf).digest('hex');
const enforced = (rel) => ENFORCED.some((p) => rel.startsWith(p));

async function readState(gameDir) {
  try { return JSON.parse(await fsp.readFile(path.join(gameDir, '.quantum', 'estado.json'), 'utf8')); } catch { return { files: {} }; }
}
async function writeState(gameDir, state) {
  const f = path.join(gameDir, '.quantum', 'estado.json');
  await fsp.mkdir(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(state, null, 1));
  await fsp.rename(tmp, f);
}

/** Lee el índice y los overrides de un .mrpack. */
async function readPack(mrpackFile) {
  const entries = await zip.openZip(mrpackFile);
  const idxEntry = entries.find((e) => e.name === 'modrinth.index.json');
  if (!idxEntry) throw new Error('El .mrpack no tiene modrinth.index.json');
  const index = JSON.parse(idxEntry.getData().toString('utf8'));
  if (index.game !== 'minecraft') throw new Error('El .mrpack no es de Minecraft');
  if (!Array.isArray(index.files)) throw new Error('El .mrpack no tiene una lista válida de archivos');
  const overrides = new Map();
  // client-overrides tiene prioridad sobre overrides
  for (const prefix of ['overrides/', 'client-overrides/']) {
    for (const e of entries) {
      if (e.isDir || !e.name.startsWith(prefix)) continue;
      const rel = e.name.slice(prefix.length);
      if (!rel) continue;
      zip.safeJoin('/x', rel); // valida la ruta
      overrides.set(rel, e);
    }
  }
  return { index, overrides };
}

/**
 * Caché de hashes (SHA-1 + SHA-256).
 * En reparación o cuando cambia la versión del modpack, se recalcula siempre el hash real en disco.
 */
async function cachedHashes(file, size, mtimeMs, cache, forceVerify = false) {
  const c = cache[file];
  if (!forceVerify && c && c.size === size && c.mtimeMs === mtimeMs && c.sha1 && c.sha256) {
    return c;
  }
  const h = await http.fileHashes(file, ['sha1', 'sha256']);
  const entry = { size, mtimeMs, sha1: h.sha1, sha256: h.sha256 };
  cache[file] = entry;
  return entry;
}

/**
 * Sincroniza la instancia con el .mrpack.
 * opts: { gameDir, mrpackFile, packVersion, repair, ligeros, onProgress, log, concurrency, signal }
 */
async function syncPack(opts) {
  const {
    gameDir, mrpackFile, packVersion, repair = false, ligeros = new Set(),
    onProgress = () => {}, log = () => {}, concurrency = 8, signal = null,
  } = opts;
  const { index, overrides } = await readPack(mrpackFile);
  const prev = await readState(gameDir);
  const versionChanged = prev.packVersion && prev.packVersion !== packVersion;
  const forceVerify = repair || !!versionChanged;
  const hashCache = forceVerify ? {} : (prev.hashCache || {});
  const next = { packVersion, packName: index.name, dependencies: index.dependencies, files: {}, hashCache: {} };
  const report = { descargados: 0, copiados: 0, borrados: 0, respetados: 0, desactivados: 0 };

  const fileOk = async (abs, expected) => {
    let st; try { st = await fsp.stat(abs); } catch { return false; }
    if (!st.isFile()) return false;
    const h = await cachedHashes(abs, st.size, st.mtimeMs, hashCache, forceVerify);
    next.hashCache[abs] = hashCache[abs];
    if (expected.sha256 && h.sha256 !== String(expected.sha256).toLowerCase()) return false;
    if (expected.sha1 && h.sha1 !== String(expected.sha1).toLowerCase()) return false;
    return true;
  };

  // 1) Archivos del índice (descargados de Modrinth)
  const toDownload = [];
  const wanted = new Map();
  for (const f of index.files) {
    if (signal?.aborted) throw http.makeAbortError();
    if (f.env && f.env.client === 'unsupported') continue;
    const rel = f.path.replace(/\\/g, '/');
    const abs = zip.safeJoin(gameDir, rel);
    const hasHash = !!(f.hashes && (f.hashes.sha256 || f.hashes.sha512 || f.hashes.sha1));
    if (!hasHash) {
      throw new Error(`El archivo ${rel} del modpack no incluye ningún hash de verificación (sha256/sha512/sha1).`);
    }
    wanted.set(rel, {
      sha1: f.hashes.sha1 || null,
      sha256: f.hashes.sha256 || null,
      origen: 'indice',
      servidor: (f.env && f.env.server) || 'required',
    });
    const off = ligeros.has(rel);
    const target = off ? `${abs}.disabled` : abs;
    const other = off ? abs : `${abs}.disabled`;
    const expect = { sha1: f.hashes.sha1, sha256: f.hashes.sha256 };
    if (await fileOk(target, expect)) { await fsp.rm(other, { force: true }); continue; }
    if (await fileOk(other, expect)) {
      await fsp.rename(other, target);
      delete next.hashCache[other];
      report.desactivados++;
      continue;
    }
    toDownload.push({ f, rel, target, other });
  }

  const totalBytes = toDownload.reduce((s, x) => s + (x.f.fileSize || 0), 0);
  if (totalBytes > 0) {
    await http.checkDiskSpace(gameDir, totalBytes);
  }

  let got = 0; let last = 0;
  await http.pool(toDownload, concurrency, async ({ f, rel, target, other }) => {
    await http.download(f.downloads, target, {
      sha1: f.hashes.sha1,
      sha256: f.hashes.sha256,
      sha512: f.hashes.sha512,
      size: f.fileSize,
    }, (n) => {
      got += n;
      if (Date.now() - last > 120) {
        last = Date.now();
        onProgress({ etapa: 'modpack', texto: 'Descargando mods', actual: Math.max(0, got), total: totalBytes, bytes: true });
      }
    }, { signal });
    await fsp.rm(other, { force: true });
    const st = await fsp.stat(target);
    const h = await http.fileHashes(target, ['sha1', 'sha256']);
    next.hashCache[target] = { size: st.size, mtimeMs: st.mtimeMs, sha1: h.sha1, sha256: h.sha256 };
    report.descargados++;
    log(`mod descargado: ${rel}`);
  }, { signal });

  // 2) Overrides
  if (signal?.aborted) throw http.makeAbortError();
  onProgress({ etapa: 'modpack', texto: 'Copiando configuración del evento…' });
  for (const [rel, entry] of overrides) {
    if (signal?.aborted) throw http.makeAbortError();
    if (NEVER_COPY.has(rel) || NEVER_TOUCH.some((p) => rel.startsWith(p))) continue;
    const data = entry.getData();
    const h1 = hashBuf(data, 'sha1');
    const h256 = hashBuf(data, 'sha256');
    wanted.set(rel, { sha1: h1, sha256: h256, origen: 'override' });
    const abs = zip.safeJoin(gameDir, rel);
    const isEnforced = enforced(rel);
    const off = ligeros.has(rel);
    const target = off ? `${abs}.disabled` : abs;
    if (await fileOk(target, { sha1: h1, sha256: h256 })) continue;
    if (!isEnforced && !repair && await http.exists(abs)) {
      const before = prev.files?.[rel];
      if (before && before.sha1 === h1) { report.respetados++; continue; }
    }
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, data);
    if (off) await fsp.rm(abs, { force: true }); else await fsp.rm(`${abs}.disabled`, { force: true });
    const st = await fsp.stat(target);
    next.hashCache[target] = { size: st.size, mtimeMs: st.mtimeMs, sha1: h1, sha256: h256 };
    report.copiados++;
  }

  // 3) Borrar lo que ya no está en el modpack
  for (const rel of Object.keys(prev.files || {})) {
    if (wanted.has(rel)) continue;
    if (NEVER_TOUCH.some((p) => rel.startsWith(p))) continue;
    const abs = zip.safeJoin(gameDir, rel);
    for (const f of [abs, `${abs}.disabled`]) {
      if (await http.exists(f)) {
        await fsp.rm(f, { force: true });
        report.borrados++;
        log(`borrado (ya no está en el modpack): ${rel}`);
      }
    }
  }
  // Cualquier .jar en mods/ que no sea del modpack (evita mods no permitidos en el evento)
  const modsDir = path.join(gameDir, 'mods');
  let modFiles = [];
  try { modFiles = await fsp.readdir(modsDir, { withFileTypes: true }); } catch { /* */ }
  for (const d of modFiles) {
    if (!d.isFile()) continue;
    const rel = `mods/${d.name}`;
    const base = rel.replace(/\.disabled$/, '');
    if (!/\.jar(\.disabled)?$/i.test(d.name)) continue;
    if (wanted.has(base)) continue;
    await fsp.rm(path.join(modsDir, d.name), { force: true });
    report.borrados++;
    log(`borrado mod ajeno al evento: ${d.name}`);
  }

  for (const [rel, v] of wanted) next.files[rel] = v;
  await writeState(gameDir, next);
  return { ...report, index };
}

module.exports = { syncPack, readPack, readState, writeState };
