'use strict';
// Proceso principal de Electron: ventana, System Tray, barra de tareas, notificaciones,
// Discord Rich Presence, IPC validado, safeStorage fail-closed y actualizaciones.
const { app, BrowserWindow, ipcMain, shell, net, safeStorage, dialog, nativeImage, Tray, Menu, Notification, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('../core/http');
const { QuantumCore } = require('../core/launcher');
const accounts = require('../core/accounts');
const { Acceso } = require('../core/acceso');
const hardware = require('../core/hardware');
const { ping } = require('../core/status');
const { inspectJava } = require('../core/java');
const { DiscordRPC } = require('../core/discord-rpc');
const {
  createSafeStorageCipher,
  isAllowedExternalUrl,
  isTrustedRendererUrl,
  redactSecrets,
  sanitizeSettingsPatch,
} = require('../core/security');

const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const WEB_PREFS = {
  preload: path.join(__dirname, 'preload.js'),
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
};

const cfg = JSON.parse(fs.readFileSync(process.env.QUANTUM_CONFIG || path.join(__dirname, '..', '..', 'evento.config.json'), 'utf8'));
const VERSION = app.getVersion();
const PORTABLE = !!process.env.PORTABLE_EXECUTABLE_DIR;
const REAL_SMOKE = process.env.QUANTUM_REAL_SMOKE === '1';

const baseDataDir = PORTABLE
  ? path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'QuantumLauncher-datos')
  : path.join(app.getPath('appData'), 'QuantumLauncher');
app.setPath('userData', path.join(baseDataDir, 'electron'));

const bootstrapFile = path.join(baseDataDir, 'bootstrap.json');
function leerBootstrap() {
  try {
    const b = JSON.parse(fs.readFileSync(bootstrapFile, 'utf8'));
    if (b && typeof b.installDir === 'string' && b.installDir.trim()) return b;
  } catch { /* sin ruta personalizada */ }
  return {};
}
function guardarBootstrap(b) {
  fs.mkdirSync(baseDataDir, { recursive: true });
  fs.writeFileSync(bootstrapFile, JSON.stringify(b, null, 2));
}

let dataDir = leerBootstrap().installDir || baseDataDir;
if (!fs.existsSync(dataDir)) {
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch { dataDir = baseDataDir; }
}

if (!REAL_SMOKE && !app.requestSingleInstanceLock()) { app.quit(); }

let win = null;
let tray = null;
let core = null;
let store = null;
let acceso = null;
let hw = null;
let jugando = false;
let saliendoDeVerdad = false;
let avisoBandejaMostrado = false;
let ultimoEstadoServidor = { online: false, jugadores: 0, max: 0 };
const rpc = new DiscordRPC();
const ajustesFile = path.join(baseDataDir, 'ajustes.json');
const statsFile = path.join(baseDataDir, 'estadisticas.json');

const cipher = createSafeStorageCipher(safeStorage);

function getKnownSecrets() {
  try { return [...(store ? store.knownSecrets() : []), ...(acceso ? acceso.secretos() : [])]; } catch { return []; }
}

function send(canal, datos) {
  if (win && !win.isDestroyed()) win.webContents.send(canal, datos);
}

function mostrarVentana() {
  if (!win || win.isDestroyed()) { crearVentana(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function notificar(titulo, cuerpo, { soloSiOculta = true } = {}) {
  try {
    const aj = leerAjustes();
    if (!aj.notificaciones) return;
    if (soloSiOculta && win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused()) return;
    if (Notification && Notification.isSupported()) {
      const iconPath = path.join(__dirname, '..', '..', 'assets', 'icon.png');
      const n = new Notification({ title: titulo, body: cuerpo, icon: fs.existsSync(iconPath) ? iconPath : undefined, silent: true });
      n.on('click', () => mostrarVentana());
      n.show();
    }
  } catch { /* sin notificaciones del SO */ }
}

function actualizarPresencia(modo, startTimestamp = null) {
  try {
    const aj = hw ? leerAjustes() : { discordRpc: true };
    if (!aj.discordRpc || !cfg.discordClientId) { rpc.disconnect(); return; }
    rpc.connect(cfg.discordClientId);
    if (modo === 'jugando') {
      rpc.setActivity({
        details: 'Jugando en Quantum Network',
        state: `Cobblemon ${cfg.minecraft || '1.21.1'}`,
        startTimestamp: startTimestamp || Date.now(),
        largeImageText: 'Quantum Network',
      });
    } else if (modo === 'preparando') {
      rpc.setActivity({
        details: 'Preparando Quantum Network',
        state: 'Verificando archivos…',
        largeImageText: 'Quantum Launcher',
      });
    } else {
      rpc.setActivity({
        details: `Quantum Launcher ${VERSION}`,
        state: 'En el menú principal',
        largeImageText: 'Quantum Network',
      });
    }
  } catch { /* nunca romper por RPC */ }
}

function actualizarBarraProgreso(p) {
  if (!win || win.isDestroyed() || typeof win.setProgressBar !== 'function') return;
  try {
    if (!p || p.etapa === 'listo' || p.etapa === 'juego') {
      win.setProgressBar(-1);
    } else if (p.total > 0 && p.actual >= 0) {
      win.setProgressBar(Math.max(0, Math.min(1, p.actual / p.total)));
    } else {
      win.setProgressBar(2); // indeterminado en Windows
    }
  } catch { /* no soportado */ }
}

function actualizarMenuTray() {
  if (!tray || tray.isDestroyed?.() || !Menu?.buildFromTemplate) return;
  const s = ultimoEstadoServidor;
  const estadoLabel = s.online
    ? `Quantum Network · En línea (${s.jugadores}/${s.max})`
    : 'Quantum Network · Sin conexión';
  const items = [
    { label: estadoLabel, enabled: false },
    { type: 'separator' },
    { label: 'Abrir Quantum Launcher', click: () => mostrarVentana() },
    ...(jugando
      ? [
          { label: 'Minecraft en ejecución', enabled: false },
          { label: 'Cerrar Minecraft', click: () => { core?.detener(); } },
        ]
      : [
          { label: 'Jugar ahora', click: () => { mostrarVentana(); send('tray:accion', 'jugar'); } },
        ]),
    { label: 'Abrir consola', click: () => abrirConsola() },
    {
      label: 'Abrir carpeta del juego',
      click: () => { const d = carpeta('juego'); fs.mkdirSync(d, { recursive: true }); shell.openPath(d); },
    },
    {
      label: 'Comprobar actualizaciones',
      click: () => {
        mostrarVentana();
        send('tray:accion', 'actualizacion');
        autoUpdater?.checkForUpdates().catch(() => {});
      },
    },
    { type: 'separator' },
    { label: 'Salir completamente', click: () => { saliendoDeVerdad = true; app.quit(); } },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(items));
  tray.setToolTip(s.online ? `Quantum Launcher · ${s.jugadores}/${s.max} en línea` : 'Quantum Launcher · Quantum Network');
}

function crearTray() {
  if (tray || !Tray || !Menu) return;
  try {
    const iconCandidate = path.join(__dirname, '..', '..', 'assets', 'icon.png');
    const marcaCandidate = path.join(__dirname, '..', '..', 'assets', 'marca.png');
    const imgPath = fs.existsSync(marcaCandidate) ? marcaCandidate : iconCandidate;
    let img = nativeImage.createFromPath(imgPath);
    if (img && !img.isEmpty() && typeof img.resize === 'function') {
      img = img.resize({ width: 16, height: 16, quality: 'best' });
    }
    tray = new Tray(img);
    tray.on('click', () => {
      if (!win || win.isDestroyed()) { crearVentana(); return; }
      if (win.isVisible() && !win.isMinimized()) win.focus();
      else mostrarVentana();
    });
    tray.on('double-click', () => mostrarVentana());
    actualizarMenuTray();
  } catch (e) {
    core?.log(`No se pudo crear el icono de bandeja: ${e.message}`);
    tray = null;
  }
}

function leerAjustes() {
  const lim = hardware.limitesRam(hw.ramMB, cfg.ram);
  const def = {
    ramMB: lim.recomendado,
    ancho: 1280,
    alto: 720,
    pantallaCompleta: false,
    perfil: 'auto',
    modoLigero: null,
    modoSeguro: false,
    conectarDirecto: true,
    cerrarAlJugar: false,
    idioma: 'es',
    sonidos: true,
    volumen: 60,
    animaciones: true,
    minimizarABandeja: true,
    notificaciones: true,
    discordRpc: true,
    consola: false,
    javaArgs: '',
    javaPath: '',
    idiomaJuego: 'es_es',
    canal: VERSION.includes('-alpha') ? 'alpha' : 'stable',
    modsOff: [],
    modulos: {},
  };
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(ajustesFile, 'utf8')); } catch { raw = {}; }
  return sanitizeSettingsPatch(def, raw, lim, cfg);
}

function guardarAjustes(a) {
  const lim = hardware.limitesRam(hw.ramMB, cfg.ram);
  const limpio = sanitizeSettingsPatch(leerAjustes(), a, lim, cfg);
  fs.mkdirSync(baseDataDir, { recursive: true });
  const tmp = `${ajustesFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(limpio, null, 1));
  fs.renameSync(tmp, ajustesFile);
  if (!jugando) actualizarPresencia('idle');
  return limpio;
}

// ---------- Tiempo de juego ----------
function leerStats() {
  try { return { totalMs: 0, sesiones: 0, ultima: null, ...JSON.parse(fs.readFileSync(statsFile, 'utf8')) }; }
  catch { return { totalMs: 0, sesiones: 0, ultima: null }; }
}
function sumarSesion(ms) {
  if (!(ms > 15000)) return;
  const s = leerStats();
  s.totalMs += ms; s.sesiones += 1; s.ultima = new Date().toISOString(); s.ultimaMs = ms;
  try { fs.mkdirSync(baseDataDir, { recursive: true }); fs.writeFileSync(statsFile, JSON.stringify(s)); } catch { /* */ }
}

// ---------- Capturas, mods y carpetas ----------
const CARPETAS = { juego: '', capturas: 'screenshots', mods: 'mods', texturas: 'resourcepacks', registros: 'logs' };
function carpeta(id) {
  const key = String(id || 'juego');
  if (key === 'datos') return dataDir;
  if (key === 'config') return baseDataDir;
  if (!Object.prototype.hasOwnProperty.call(CARPETAS, key)) throw new Error('Carpeta no permitida.');
  return path.join(core.dirs.game, CARPETAS[key]);
}
function capturaSegura(nombre) {
  const base = path.basename(String(nombre || ''));
  if (!/\.(png|jpe?g)$/i.test(base)) throw new Error('Archivo no válido');
  const dir = path.resolve(carpeta('capturas'));
  const target = path.resolve(dir, base);
  if (!target.startsWith(dir + path.sep)) throw new Error('Ruta no permitida');
  return target;
}
function listarCapturas() {
  const dir = carpeta('capturas');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /\.(png|jpe?g)$/i.test(f)); } catch { return []; }
  return files.map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t).slice(0, 48).map(({ f, t }) => {
    let miniatura = '';
    try { miniatura = nativeImage.createFromPath(path.join(dir, f)).resize({ width: 360, quality: 'good' }).toDataURL(); } catch { /* */ }
    return { nombre: f, fecha: new Date(t).toISOString(), miniatura };
  });
}
const dirJugador = () => path.join(dataDir, 'mods-jugador');
function estadoJugador() { try { return JSON.parse(fs.readFileSync(path.join(dirJugador(), 'estado.json'), 'utf8')); } catch { return {}; } }
function guardarEstadoJugador(e) { fs.mkdirSync(dirJugador(), { recursive: true }); fs.writeFileSync(path.join(dirJugador(), 'estado.json'), JSON.stringify(e, null, 1)); }
function listarMods() {
  const kb = (f) => { try { return Math.round(fs.statSync(f).size / 1024); } catch { return 0; } };
  let estado = { files: {} }; try { estado = JSON.parse(fs.readFileSync(path.join(carpeta('juego'), '.quantum', 'estado.json'), 'utf8')); } catch { /* */ }
  const off = new Set(leerAjustes().modsOff || []);
  const pack = Object.entries(estado.files || {}).filter(([rel]) => /^mods\/.+\.jar$/i.test(rel)).map(([rel, v]) => {
    const archivo = rel.slice(5);
    return { archivo, activo: !off.has(archivo), obligatorio: v.servidor !== 'unsupported' && v.servidor !== 'optional', kb: kb(path.join(carpeta('mods'), archivo)) || kb(path.join(carpeta('mods'), `${archivo}.disabled`)) };
  });
  const ej = estadoJugador();
  let jug = []; try { jug = fs.readdirSync(dirJugador()).filter((f) => /\.jar$/i.test(f)); } catch { /* */ }
  const jugador = jug.map((f) => ({ archivo: f, activo: (ej[f] || {}).activo !== false, ok: (ej[f] || {}).ok !== false, motivo: (ej[f] || {}).motivo || '', kb: kb(path.join(dirJugador(), f)) }));
  let bloqueados = []; try { bloqueados = fs.readdirSync(path.join(carpeta('juego'), '.quantum', 'bloqueados')); } catch { /* */ }
  const leer = (id, filtro) => { try { return fs.readdirSync(carpeta(id)).filter(filtro).map((f) => ({ nombre: f, kb: kb(path.join(carpeta(id), f)) })); } catch { return []; } };
  return { pack, jugador, bloqueados, texturas: leer('texturas', (f) => /\.zip$/i.test(f) || !f.includes('.')) };
}
async function anadirMods() {
  const { analizarMod } = require('../core/anticheat');
  const r = await dialog.showOpenDialog(win, { title: 'Añadir mods', filters: [{ name: 'Mods de Fabric', extensions: ['jar'] }], properties: ['openFile', 'multiSelections'] });
  if (r.canceled) return { lista: listarMods(), resultado: [] };
  fs.mkdirSync(dirJugador(), { recursive: true });
  const ej = estadoJugador(); const resultado = [];
  for (const f of r.filePaths) {
    const nombre = path.basename(f).replace(/[^\w.+\-() ]/g, '_');
    const a = analizarMod(fs.readFileSync(f), nombre);
    resultado.push({ archivo: nombre, ok: a.ok, motivo: a.motivo });
    if (!a.ok) { core?.log(`Anti-trampas: rechazado ${nombre}: ${a.motivo}`); continue; }
    fs.copyFileSync(f, path.join(dirJugador(), nombre));
    ej[nombre] = { activo: true, ok: true, motivo: '', nombre: a.nombre };
  }
  guardarEstadoJugador(ej);
  return { lista: listarMods(), resultado };
}

function initCore() {
  core = new QuantumCore(cfg, dataDir, {
    launcherVersion: VERSION,
    getSecrets: getKnownSecrets,
    enlacePrivado: (asset) => acceso.enlaceModpack(asset),
    onProgress: (p) => { send('progreso', p); actualizarBarraProgreso(p); },
    onLog: (l) => enviarLog(l),
  });
}

async function detectarHardware() {
  let gpu = '';
  try {
    const info = await app.getGPUInfo('complete');
    const raw = info?.auxAttributes?.glRenderer || '';
    const m = /^ANGLE \([^,]*,\s*([^,]+)/.exec(raw);
    gpu = (m ? m[1] : raw).replace(/\s*\(0x[0-9a-f]+\)/i, '').replace(/\s+(Direct3D|OpenGL|Vulkan|Metal).*$/i, '').trim();
  } catch { /* sin información de GPU */ }
  return hardware.detectar({ nombre: gpu });
}

function cerrarOOcultarVentana() {
  if (!win || win.isDestroyed()) return;
  const aj = leerAjustes();
  const puedeBandeja = !!tray;
  if (saliendoDeVerdad || (!jugando && (!aj.minimizarABandeja || !puedeBandeja))) {
    saliendoDeVerdad = true;
    app.quit();
    return;
  }
  win.hide();
  if (!avisoBandejaMostrado && !jugando) {
    avisoBandejaMostrado = true;
    notificar('Quantum Launcher sigue activo', 'Puedes abrirlo o cerrarlo desde el icono de la barra de tareas.', { soloSiOculta: false });
  }
}

function crearVentana() {
  win = new BrowserWindow({
    width: 1200, height: 730, minWidth: 960, minHeight: 620,
    frame: false, backgroundColor: '#070b14', show: false,
    title: cfg.nombre === cfg.evento ? cfg.nombre : `${cfg.nombre}: ${cfg.evento}`,
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: WEB_PREFS,
  });
  win.loadFile(path.join(RENDERER_DIR, 'index.html'));
  win.once('ready-to-show', () => {
    if (!REAL_SMOKE) win.show();
  });
  win.on('close', (e) => {
    if (!saliendoDeVerdad && !REAL_SMOKE && (leerAjustes().minimizarABandeja && tray || jugando)) {
      e.preventDefault();
      cerrarOOcultarVentana();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { abrirExterno(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  if (REAL_SMOKE) {
    const errs = [];
    win.webContents.on('console-message', (_e, level, msg) => {
      if (level >= 3) errs.push(`console:${msg}`);
    });
    win.webContents.on('render-process-gone', (_e, details) => {
      console.error('RENDER_CRASH', details);
      app.exit(2);
    });
    win.webContents.once('did-finish-load', async () => {
      try {
        await new Promise((r) => setTimeout(r, 900));
        const res = await win.webContents.executeJavaScript(`(async () => {
          const hasQuantum = typeof window.quantum === 'object' && typeof window.quantum.init === 'function';
          const hasWorlds = !!document.getElementById('cine-a') && document.querySelectorAll('#mundo-puntos button').length === 12;
          const noSidebar = !document.getElementById('riel');
          const hasTopNav = !!document.querySelector('.top-nav');
          const hasDashSkin = !!document.getElementById('dash-skin-3d');
          const hasQuickMenu = !!document.getElementById('btn-acciones-rapidas');
          const noThemePicker = !document.getElementById('op-tema');
          const noColorPicker = !document.getElementById('op-acento') && !document.querySelector('.chips.colores');
          const hasPlay = !!document.getElementById('jugar');
          const hasCancel = !!document.getElementById('btn-cancelar-descarga');
          const hasServer = !!document.getElementById('servidor');
          const hasVersionCard = !!document.getElementById('ficha-version');
          const noDataTheme = !document.documentElement.hasAttribute('data-tema') && !document.documentElement.hasAttribute('data-acento');
          const versionText = document.getElementById('version-badge')?.textContent || '';
          return { hasQuantum, hasWorlds, noSidebar, hasTopNav, hasDashSkin, hasQuickMenu, noThemePicker, noColorPicker, hasPlay, hasCancel, hasServer, hasVersionCard, noDataTheme, versionText, title: document.title };
        })()`, true);
        console.log('REAL_SMOKE_RESULT', JSON.stringify({ ...res, hasTray: !!tray, errs }));
        const ok = res.hasQuantum && res.hasWorlds && res.noSidebar && res.hasTopNav && res.hasDashSkin && res.hasQuickMenu && res.noThemePicker && res.noColorPicker && res.hasPlay && res.hasCancel && res.hasServer && res.hasVersionCard && res.noDataTheme && errs.length === 0;
        saliendoDeVerdad = true;
        app.exit(ok ? 0 : 1);
      } catch (e) {
        console.error('REAL_SMOKE_ERROR', e);
        saliendoDeVerdad = true;
        app.exit(1);
      }
    });
  }
}

function abrirExterno(url) {
  if (isAllowedExternalUrl(url)) shell.openExternal(url);
}

// ---------- Acceso a la Alpha ----------
/** Se puede apagar desde el manifiesto (`launcher.acceso: false`) cuando el servidor se abra a todos. */
async function accesoExigido() {
  if (!cfg.acceso?.activo) return false;
  return (await core.manifiestoGuardado())?.launcher?.acceso !== false;
}
async function estadoAcceso() {
  return { exigido: await accesoExigido(), unido: acceso.unido, nick: acceso.nick };
}
/** El pase es para un nick concreto: la cuenta activa tiene que ser esa, con sus mayúsculas. */
async function cuentaDelAcceso() {
  const activa = store.active();
  if (activa?.nombre === acceso.nick && activa?.tipo === 'microsoft') return activa;
  const lista = store.list();
  const suyaMs = lista.find((c) => c.nombre === acceso.nick && c.tipo === 'microsoft');
  if (suyaMs) { await store.select(suyaMs.id); return store.active(); }
  if (activa?.nombre === acceso.nick) return activa;
  const suya = lista.find((c) => c.nombre === acceso.nick);
  if (suya) await store.select(suya.id); else await store.upsert(accounts.crearOffline(acceso.nick));
  return store.active();
}

// ---------- Inicio de sesión de Microsoft ----------
let loginActivo = null;
const UA_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';

async function loginMicrosoft() {
  if (!cipher.isAvailable()) {
    const err = new Error('El almacenamiento seguro del sistema no está disponible. Por seguridad, Quantum Launcher no guarda credenciales de Microsoft en texto plano.');
    err.code = 'SECURE_STORAGE_UNAVAILABLE';
    throw err;
  }
  const { clientId } = cfg.microsoft;
  if (!clientId || clientId.startsWith('PEGA_AQUI')) {
    throw new Error('El inicio de sesión premium no está disponible por ahora. Puedes jugar con el modo no premium.');
  }
  const authEp = cfg.endpoints?.auth || {};
  if (!cfg.microsoft.usarCodigo) return loginVentana();
  let dc = null;
  try { dc = await accounts.pedirCodigoDispositivo({ clientId, endpoints: authEp }); }
  catch (e) { core?.log(`Inicio de sesión con código no disponible (${e.body?.error || e.message}); se usa la ventana.`); }
  if (!dc) return loginVentana();
  const estadoLogin = { cancelado: false };
  loginActivo = estadoLogin;
  send('cuentas:codigo', { codigo: dc.codigo, url: dc.url, expira: dc.expira });
  abrirExterno(`https://www.microsoft.com/link?otc=${encodeURIComponent(dc.codigo)}`);
  try {
    return await accounts.esperarCodigoDispositivo(dc, { clientId, endpoints: authEp, cancelado: () => estadoLogin.cancelado });
  } finally {
    if (loginActivo === estadoLogin) loginActivo = null;
    send('cuentas:codigo', null);
  }
}

function loginVentana() {
  const { clientId, redirectUri } = cfg.microsoft;
  const { verifier, challenge, state } = accounts.pkce();
  const authEp = cfg.endpoints?.auth || {};
  return new Promise((resolve, reject) => {
    const w = new BrowserWindow({
      parent: win, modal: true, width: 520, height: 680, autoHideMenuBar: true,
      title: 'Iniciar sesión con Microsoft', backgroundColor: '#ffffff',
      webPreferences: {
        partition: 'persist:msauth',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
      },
    });
    w.webContents.setUserAgent(UA_CHROME);
    w.webContents.setWindowOpenHandler(({ url }) => { if (isAllowedExternalUrl(url)) w.loadURL(url); return { action: 'deny' }; });
    let terminado = false;
    const fin = (err, val) => { if (terminado) return; terminado = true; if (!w.isDestroyed()) w.close(); if (err) reject(err); else resolve(val); };
    const revisar = (e, url) => {
      if (!url.startsWith(redirectUri)) return;
      if (e?.preventDefault) e.preventDefault();
      const u = new URL(url);
      if (u.searchParams.get('state') !== state) return fin(new Error('Respuesta de inicio de sesión no válida. Inténtalo otra vez.'));
      const error = u.searchParams.get('error');
      if (error) return fin(new Error(error === 'access_denied' ? 'Cancelaste el inicio de sesión.' : `Microsoft: ${u.searchParams.get('error_description') || error}`));
      const code = u.searchParams.get('code');
      accounts.canjearCodigo({ code, verifier, clientId, redirectUri, endpoints: authEp }).then((c) => fin(null, c), (er) => fin(er));
      if (!w.isDestroyed()) w.hide();
    };
    w.webContents.on('will-redirect', revisar);
    w.webContents.on('will-navigate', revisar);
    w.webContents.on('did-navigate', (e, url) => revisar(null, url));
    w.webContents.on('did-fail-load', (_e, code, desc, url, principal) => {
      if (!principal || code === -3 || url.startsWith(redirectUri)) return;
      core?.log(`Inicio de sesión: no cargó ${url} (${desc})`);
      fin(new Error('No se pudo abrir la página de Microsoft. Revisa tu internet o el antivirus y vuelve a intentarlo.'));
    });
    w.on('closed', () => fin(new Error('Cancelaste el inicio de sesión.')));
    w.loadURL(accounts.authorizeUrl({ clientId, redirectUri, challenge, state, endpoints: authEp }));
  });
}

// ---------- Actualización del propio launcher ----------
let autoUpdater = null;
function iniciarAutoUpdate() {
  if (!app.isPackaged || PORTABLE || REAL_SMOKE) return;
  try { ({ autoUpdater } = require('electron-updater')); } catch { return; }
  const isAlpha = VERSION.includes('-alpha');
  autoUpdater.autoDownload = true;
  autoUpdater.allowPrerelease = isAlpha;
  if (isAlpha) autoUpdater.channel = 'alpha';
  autoUpdater.on('update-available', (i) => {
    send('launcher:update', { estado: 'descargando', version: i.version, canal: isAlpha ? 'alpha' : 'stable' });
  });
  autoUpdater.on('download-progress', (p) => {
    send('launcher:update', {
      estado: 'progreso',
      porcentaje: Math.round(p.percent || 0),
      velocidadBps: Math.round(p.bytesPerSecond || 0),
      actual: p.transferred || 0,
      total: p.total || 0,
    });
  });
  autoUpdater.on('update-downloaded', (i) => {
    send('launcher:update', { estado: 'listo', version: i.version });
    notificar('Actualización lista', `Quantum Launcher ${i.version} está listo. Reinicia para instalar.`);
  });
  autoUpdater.on('error', (e) => core?.log(`Actualizador del launcher: ${e.message}`));
  autoUpdater.checkForUpdates().catch(() => {});
}

// ---------- Skin y capas ----------
const MC_PERFIL = 'https://api.minecraftservices.com/minecraft/profile';
async function aDataUrl(url) {
  const r = await net.fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return `data:image/png;base64,${Buffer.from(await r.arrayBuffer()).toString('base64')}`;
}
async function cuentaPremium() {
  let c = store.active();
  if (!c || c.tipo !== 'microsoft') throw new Error('Necesitas una cuenta premium.');
  c = await accounts.renovarSiHaceFalta(c, { clientId: cfg.microsoft.clientId, endpoints: cfg.endpoints?.auth });
  await store.upsert(c);
  return c;
}
async function apiPerfil(c, metodo = 'GET', ruta = '', cuerpo) {
  const opts = { method: metodo, headers: { Authorization: `Bearer ${c.accessToken}` } };
  if (cuerpo instanceof FormData) opts.body = cuerpo;
  else if (cuerpo) { opts.body = JSON.stringify(cuerpo); opts.headers['Content-Type'] = 'application/json'; }
  const r = await net.fetch(MC_PERFIL + ruta, opts);
  if (!r.ok) throw new Error(r.status === 429 ? 'Demasiados cambios seguidos. Espera un minuto.' : `Minecraft respondió ${r.status}`);
  return r.json().catch(() => ({}));
}
async function perfilSkin(c) {
  const p = await apiPerfil(c);
  const skin = (p.skins || []).find((x) => x.state === 'ACTIVE');
  const capas = await Promise.all((p.capes || []).map(async (x) => ({ id: x.id, nombre: x.alias || 'Capa', activa: x.state === 'ACTIVE', img: await aDataUrl(x.url).catch(() => null) })));
  return { premium: true, skin: skin ? await aDataUrl(skin.url) : null, modelo: skin?.variant === 'SLIM' ? 'slim' : 'default', capas };
}
async function datosSkin() {
  const c = store.active();
  if (!c) return null;
  if (c.tipo === 'microsoft') {
    try { return await perfilSkin(await cuentaPremium()); } catch (e) { core?.log(`Skin: ${e.message}`); }
  }
  const skin = await aDataUrl(`https://mc-heads.net/skin/${encodeURIComponent(c.tipo === 'microsoft' ? c.uuid : c.nombre)}`).catch(() => null);
  return { premium: c.tipo === 'microsoft', skin, modelo: 'auto', capas: [] };
}
async function subirSkin(modelo) {
  const c = await cuentaPremium();
  const r = await dialog.showOpenDialog(win, { title: 'Elige tu skin', filters: [{ name: 'Skin PNG', extensions: ['png'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const img = nativeImage.createFromPath(r.filePaths[0]);
  const { width, height } = img.getSize();
  if (width !== 64 || (height !== 64 && height !== 32)) throw new Error('La skin debe ser un PNG de 64×64 (o 64×32).');
  const fd = new FormData();
  fd.append('variant', modelo === 'slim' ? 'slim' : 'classic');
  fd.append('file', new Blob([fs.readFileSync(r.filePaths[0])], { type: 'image/png' }), 'skin.png');
  await apiPerfil(c, 'POST', '/skins', fd);
  return perfilSkin(c);
}
async function ponerCapa(id) {
  const c = await cuentaPremium();
  if (id) await apiPerfil(c, 'PUT', '/capes/active', { capeId: id }); else await apiPerfil(c, 'DELETE', '/capes/active');
  return perfilSkin(c);
}

// ---------- Consola del juego ----------
let consola = null;
function abrirConsola() {
  if (consola && !consola.isDestroyed()) { consola.show(); consola.focus(); return; }
  consola = new BrowserWindow({
    width: 980, height: 600, minWidth: 560, minHeight: 320, frame: false, backgroundColor: '#070b14', show: false,
    title: 'Consola · Quantum Network', icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: WEB_PREFS,
  });
  consola.loadFile(path.join(RENDERER_DIR, 'consola.html'));
  consola.once('ready-to-show', () => consola.show());
  consola.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  consola.webContents.on('will-navigate', (e) => e.preventDefault());
  consola.on('closed', () => { consola = null; });
}
function enviarLog(l) {
  const clean = redactSecrets(l, getKnownSecrets());
  send('log', clean);
  if (consola && !consola.isDestroyed()) consola.webContents.send('log', clean);
}

// ---------- IPC seguro ----------
function verificarOrigenIpc(event) {
  if (!event || !event.senderFrame) return true;
  return isTrustedRendererUrl(event.senderFrame.url || '', RENDERER_DIR);
}

function manejar(canal, fn) {
  ipcMain.handle(canal, async (e, ...args) => {
    if (!verificarOrigenIpc(e)) return { ok: false, error: 'Origen IPC no autorizado.' };
    try {
      return { ok: true, datos: await fn(...args) };
    } catch (err) {
      const msg = redactSecrets(err?.message || 'Error inesperado', getKnownSecrets());
      core?.log(`Error (${canal}): ${msg}`);
      return { ok: false, error: msg, reLogin: !!err?.reLogin, code: err?.code || null };
    }
  });
}

function registrarIpc() {
  manejar('init', async () => {
    const conAcceso = await accesoExigido();
    if (conAcceso && acceso.unido) await cuentaDelAcceso();
    return {
      evento: {
      nombre: cfg.nombre,
      evento: cfg.evento,
      organiza: cfg.organiza,
      discord: cfg.discord,
      servidor: cfg.servidor.nombreVisible,
      ip: `${cfg.servidor.host}:${cfg.servidor.puerto}`,
      minecraft: cfg.minecraft,
      fabricLoader: cfg.fabricLoader,
      textos: cfg.textos || {},
      logo: cfg.logo || null,
      modos: cfg.modos || [],
      modulos: (cfg.modulos || []).map((m) => ({
        id: m.id, nombre: m.nombre, desc: m.desc, defecto: m.defecto !== false,
        icono: m.icono || '', grupo: m.grupo || 'extras', efecto: m.efecto || '', requiere: m.requiere || null,
      })),
    },
    version: VERSION,
    canal: VERSION.includes('-alpha') ? 'alpha' : 'stable',
    portable: PORTABLE,
    bandejaActiva: !!tray,
    seguridad: {
      almacenamientoSeguro: cipher.isAvailable(),
      firmaRequerida: !!cfg.seguridad?.exigirFirma,
      firmaConfigurada: !!cfg.seguridad?.clavePublicaManifest,
    },
    hw,
    ram: hardware.limitesRam(hw.ramMB, cfg.ram),
    perfilAuto: hardware.perfilAuto(hw),
    ajustes: leerAjustes(),
    cuentas: store.list(),
    acceso: await estadoAcceso(),
    instalado: (await core.estadoInstalacion())?.packVersion || null,
    rollback: await core.infoRollback(),
    stats: leerStats(),
    rutas: { datos: dataDir, config: baseDataDir, juego: core.dirs.game, personalizada: dataDir !== baseDataDir },
    plataforma: process.platform,
      enlaces: cfg.enlaces || {},
      legal: cfg.legal || null,
    };
  });

  manejar('acceso:canjear', async (codigo) => {
    await acceso.canjear(String(codigo || '').slice(0, 2000));
    await cuentaDelAcceso();
    core.log(`Acceso a la Alpha listo para ${acceso.nick}.`);
    return { acceso: await estadoAcceso(), cuentas: store.list() };
  });
  manejar('acceso:salir', async () => {
    if (jugando) throw new Error('Cierra el juego antes de quitar el acceso.');
    await acceso.salir();
    return { acceso: await estadoAcceso(), cuentas: store.list() };
  });
  manejar('contenido', () => core.leerRemoto('contenido', cfg.urls?.contenido));
  manejar('stats', () => leerStats());
  manejar('capturas:listar', () => listarCapturas());
  manejar('capturas:ver', (nombre) => nativeImage.createFromPath(capturaSegura(nombre)).resize({ width: 1600, quality: 'good' }).toDataURL());
  manejar('capturas:abrir', async (nombre) => { await shell.openPath(capturaSegura(nombre)); });
  manejar('mods:listar', () => listarMods());
  manejar('mods:anadir', () => anadirMods());
  manejar('mods:alternar', (payload) => {
    if (!payload || typeof payload !== 'object') throw new Error('Solicitud de mod inválida.');
    const archivo = path.basename(String(payload.archivo || ''));
    if (!archivo || !/\.jar$/i.test(archivo)) throw new Error('Nombre de mod inválido.');
    const activo = !!payload.activo;
    if (payload.origen === 'jugador') {
      const e = estadoJugador(); e[archivo] = { ...(e[archivo] || {}), activo }; guardarEstadoJugador(e);
    } else {
      const off = new Set(leerAjustes().modsOff || []);
      if (activo) off.delete(archivo); else off.add(archivo);
      guardarAjustes({ modsOff: [...off] });
    }
    return listarMods();
  });
  manejar('mods:quitar', (archivo) => {
    const base = path.basename(String(archivo || ''));
    if (!base || !/\.jar$/i.test(base)) throw new Error('Nombre de mod inválido.');
    fs.rmSync(path.join(dirJugador(), base), { force: true });
    const e = estadoJugador(); delete e[base]; guardarEstadoJugador(e);
    return listarMods();
  });
  manejar('skin:datos', () => datosSkin());
  manejar('skin:subir', (modelo) => subirSkin(modelo === 'slim' ? 'slim' : 'classic'));
  manejar('skin:capa', (id) => ponerCapa(typeof id === 'string' && id ? id.slice(0, 128) : null));
  manejar('consola:abrir', () => abrirConsola());
  manejar('consola:historial', () => [...core.logLines.slice(-1500), ...(core.gameLog || []).slice(-3000)]);
  manejar('creditos', () => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'creditos.json'), 'utf8')); } catch { return null; } });
  manejar('noticias', () => core.leerNoticias());
  manejar('servidor:estado', async () => {
    const res = await ping(cfg.servidor.host, cfg.servidor.puerto);
    ultimoEstadoServidor = res;
    actualizarMenuTray();
    return res;
  });
  manejar('actualizacion', () => core.comprobarActualizacion().then((r) => ({
    instalada: r.instalada,
    disponible: r.disponible,
    hayNueva: r.hayNueva,
    launcherNuevo: r.launcherNuevo,
    launcherVersion: r.manifiesto?.launcher?.version || null,
    launcherDescarga: r.manifiesto?.launcher?.descarga || null,
    nota: r.manifiesto?.modpack?.nota || '',
    firmaEstado: r.firmaEstado,
    rollback: r.rollback,
  })));
  manejar('launcher:comprobarActualizacion', async () => {
    autoUpdater?.checkForUpdates().catch(() => {});
    return core.comprobarActualizacion().then((r) => ({
      instalada: r.instalada, disponible: r.disponible, hayNueva: r.hayNueva,
      launcherNuevo: r.launcherNuevo, launcherVersion: r.manifiesto?.launcher?.version || null,
      launcherDescarga: r.manifiesto?.launcher?.descarga || null,
    }));
  });

  manejar('diagnostico:estado', async () => {
    const aj = leerAjustes();
    const d = await core.diagnostico({ customJavaPath: aj.javaPath || '' });
    return { ...d, almacenamientoSeguro: cipher.isAvailable(), portable: PORTABLE, hw, bandejaActiva: !!tray };
  });

  manejar('java:detectar', async () => {
    const aj = leerAjustes();
    return inspectJava({ runtimeDir: core.dirs.runtime, customPath: aj.javaPath || '', major: cfg.java || 21, allowSystem: cfg.usarJavaDelSistema !== false });
  });

  manejar('java:seleccionar', async () => {
    const filters = process.platform === 'win32' ? [{ name: 'Ejecutable Java', extensions: ['exe'] }] : [];
    const r = await dialog.showOpenDialog(win, { title: 'Selecciona el ejecutable de Java 21', filters, properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const chosen = r.filePaths[0];
    const info = await inspectJava({ runtimeDir: core.dirs.runtime, customPath: chosen, major: cfg.java || 21, allowSystem: false });
    if (!info.listo) throw new Error(info.error || 'El archivo seleccionado no es un Java 21 de 64 bits válido.');
    guardarAjustes({ javaPath: chosen });
    return info;
  });

  manejar('instalacion:cambiarRuta', async () => {
    if (jugando) throw new Error('Cierra el juego antes de cambiar la carpeta de instalación.');
    const r = await dialog.showOpenDialog(win, { title: 'Elige la carpeta de instalación de Quantum Launcher', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const nueva = path.resolve(r.filePaths[0]);
    const testFile = path.join(nueva, `.quantum-write-test-${Date.now()}`);
    fs.writeFileSync(testFile, 'ok');
    fs.rmSync(testFile, { force: true });
    dataDir = nueva;
    guardarBootstrap({ installDir: nueva });
    initCore();
    core.log(`Ruta de instalación actualizada: ${dataDir}`);
    return { datos: dataDir, config: baseDataDir, juego: core.dirs.game, personalizada: dataDir !== baseDataDir };
  });

  manejar('instalacion:restablecerRuta', async () => {
    if (jugando) throw new Error('Cierra el juego antes de cambiar la carpeta de instalación.');
    dataDir = baseDataDir;
    guardarBootstrap({});
    initCore();
    core.log(`Ruta de instalación restablecida: ${dataDir}`);
    return { datos: dataDir, config: baseDataDir, juego: core.dirs.game, personalizada: false };
  });

  manejar('descarga:cancelar', async () => {
    const ok = core ? core.cancelarPreparacion() : false;
    actualizarBarraProgreso(null);
    return { cancelado: ok };
  });

  manejar('juego:detener', async () => {
    if (!core?.child) return { detenido: false };
    core.detener();
    return { detenido: true };
  });

  manejar('modpack:rollback', async () => {
    if (jugando) throw new Error('Cierra el juego antes de revertir el modpack.');
    jugando = true;
    try { return await core.rollbackModpack({ ajustes: leerAjustes(), hw }); }
    finally { jugando = false; actualizarBarraProgreso(null); }
  });

  manejar('cuentas:offline', async (nombre) => {
    const conAcceso = await accesoExigido();
    const nick = conAcceso && acceso.unido ? acceso.nick : String(nombre || '').trim();
    const c = accounts.crearOffline(nick);
    await store.upsert(c);
    return store.list();
  });
  manejar('cuentas:microsoft', async () => {
    const c = await loginMicrosoft();
    const conAcceso = await accesoExigido();
    if (conAcceso && acceso.unido && c.nombre !== acceso.nick) {
      const mismasLetras = c.nombre.toLowerCase() === acceso.nick.toLowerCase();
      throw new Error(
        mismasLetras
          ? `Tu cuenta de Microsoft tiene el nick "${c.nombre}", pero tu acceso Alpha es para "${acceso.nick}" (mayúsculas distintas). Pulsa «Usar ${acceso.nick} (no premium)» o pide al staff corregir tu nick.`
          : `Esa cuenta de Microsoft pertenece al nick "${c.nombre}", pero tu acceso Alpha es para "${acceso.nick}". Usa la cuenta correcta o pulsa «Usar ${acceso.nick} (no premium)».`
      );
    }
    await store.upsert(c);
    return store.list();
  });
  manejar('cuentas:cancelarMicrosoft', async () => { if (loginActivo) loginActivo.cancelado = true; return true; });
  manejar('cuentas:seleccionar', async (id) => { await store.select(String(id || '')); return store.list(); });
  manejar('cuentas:eliminar', async (id) => { await store.remove(String(id || '')); return store.list(); });

  manejar('ajustes:guardar', (a) => guardarAjustes(a));
  manejar('perfil:aplicar', async (id) => {
    const valido = ['auto', 'bajo', 'medio', 'alto', 'ultra'].includes(id) ? id : 'auto';
    const p = valido === 'auto' ? hardware.perfilAuto(hw) : valido;
    await core.aplicarPerfil(p);
    return p;
  });
  manejar('teclas:restablecer', () => core.restablecerTeclas());
  manejar('carpeta:abrir', async (id = 'juego') => {
    if (id === 'jugador') { fs.mkdirSync(dirJugador(), { recursive: true }); await shell.openPath(dirJugador()); return; }
    const d = carpeta(id);
    fs.mkdirSync(d, { recursive: true });
    await shell.openPath(d);
  });
  manejar('enlace:abrir', async (url) => {
    if (!isAllowedExternalUrl(url)) throw new Error('Enlace externo bloqueado (solo se permiten URLs https://).');
    abrirExterno(url);
  });
  manejar('registro', async () => redactSecrets(core.logLines.join('\n'), getKnownSecrets()));
  manejar('registro:guardar', async (texto) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('desktop'), 'quantum-registro.txt') });
    if (!r.canceled && r.filePath) {
      fs.writeFileSync(r.filePath, redactSecrets(String(texto || '').slice(0, 5_000_000), getKnownSecrets()));
    }
  });
  manejar('launcher:instalarActualizacion', async () => { saliendoDeVerdad = true; autoUpdater?.quitAndInstall(true, true); });
  manejar('app:salir', async () => { saliendoDeVerdad = true; app.quit(); });

  manejar('jugar', async (opts = {}) => {
    const { reparar = false, sinTexturas = false } = opts && typeof opts === 'object' ? opts : {};
    if (jugando) throw new Error('El juego ya está abierto.');
    const conAcceso = await accesoExigido();
    if (conAcceso && !acceso.unido) throw Object.assign(new Error('Pon tu código de tester para jugar.'), { code: 'ACCESO' });
    let cuenta = conAcceso ? await cuentaDelAcceso() : store.active();
    if (!cuenta) throw new Error('Elige o añade una cuenta antes de jugar.');
    jugando = true;
    actualizarMenuTray();
    actualizarPresencia('preparando');
    try {
      const ajustes = leerAjustes();
      if (conAcceso) {
        send('progreso', { etapa: 'cuenta', texto: 'Comprobando tu acceso…' });
        await acceso.jugar();
      }
      if (cuenta.tipo === 'microsoft') {
        send('progreso', { etapa: 'cuenta', texto: 'Comprobando tu sesión de Microsoft…' });
        cuenta = await accounts.renovarSiHaceFalta(cuenta, { clientId: cfg.microsoft.clientId, endpoints: cfg.endpoints?.auth });
        await store.upsert(cuenta);
      }
      if (ajustes.consola) abrirConsola();
      const prep = await core.preparar({ reparar: !!reparar, ajustes, hw, sinTexturas: !!sinTexturas });
      if (prep.reporte?.descargados > 0) {
        notificar('Quantum Network listo', `Modpack ${prep.packVersion} actualizado. Abriendo Minecraft…`);
      }
      send('progreso', { etapa: 'juego', texto: 'Abriendo Minecraft…' });
      actualizarBarraProgreso(null);
      let inicio = 0;
      const r = await core.lanzar(prep, cuenta, ajustes, {
        onStarted: () => {
          inicio = Date.now();
          send('juego', { estado: 'abierto' });
          actualizarMenuTray();
          actualizarPresencia('jugando', inicio);
          setTimeout(() => { if (jugando && win) { if (ajustes.cerrarAlJugar) win.hide(); else win.minimize(); } }, 4000);
        },
      });
      if (inicio) sumarSesion(Date.now() - inicio);
      mostrarVentana();
      send('juego', { estado: 'cerrado', ...r, stats: leerStats() });
      return { packVersion: prep.packVersion, reporte: prep.reporte, rollback: prep.rollback };
    } finally {
      jugando = false;
      acceso.soltar();
      actualizarBarraProgreso(null);
      actualizarMenuTray();
      actualizarPresencia('idle');
    }
  });

  ipcMain.on('ventana', (e, accion) => {
    if (!verificarOrigenIpc(e)) return;
    if (consola && !consola.isDestroyed() && e.sender === consola.webContents) {
      if (accion === 'minimizar') consola.minimize();
      if (accion === 'maximizar') { if (consola.isMaximized()) consola.unmaximize(); else consola.maximize(); }
      if (accion === 'cerrar') consola.close();
      return;
    }
    if (!win) return;
    if (accion === 'minimizar') win.minimize();
    if (accion === 'maximizar') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
    if (accion === 'cerrar') cerrarOOcultarVentana();
  });
}

app.whenReady().then(async () => {
  http.setFetch((url, opts) => net.fetch(url, opts));
  http.setUserAgent(`QuantumLauncher/${VERSION} (+${cfg.discord})`);
  hw = await detectarHardware();
  store = await new accounts.AccountStore(path.join(baseDataDir, 'cuentas.json'), cipher, {
    onWarn: (msg) => core?.log(msg),
  }).load();
  acceso = await new Acceso({ api: cfg.acceso?.api, file: path.join(baseDataDir, 'acceso.json'), cipher, log: (l) => core?.log(l) }).load();
  // Al despertar el PC el pase puede haber caducado con el juego abierto.
  powerMonitor?.on('resume', () => { if (acceso.activo) acceso.renovar().catch((e) => core?.log(`Acceso: ${e.message}`)); });
  initCore();
  core.log(`Quantum Launcher ${VERSION}${PORTABLE ? ' (portable)' : ''} en ${hw.sistema}, ${hw.cpu}, ${hw.nucleos} hilos, ${Math.round(hw.ramMB / 1024)} GB RAM, GPU ${hw.gpu}`);
  core.log(`Seguridad: almacenamiento cifrado del SO ${cipher.isAvailable() ? 'ACTIVO' : 'NO DISPONIBLE (modo fail-closed)'}`);
  registrarIpc();
  crearTray();
  crearVentana();
  actualizarPresencia('idle');
  iniciarAutoUpdate();
});

app.on('before-quit', () => {
  saliendoDeVerdad = true;
  rpc.disconnect();
  if (tray && !tray.isDestroyed?.()) { try { tray.destroy(); } catch { /* */ } tray = null; }
});
app.on('second-instance', () => mostrarVentana());
app.on('window-all-closed', () => { if (!jugando && !tray) app.quit(); });
