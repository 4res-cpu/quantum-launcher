'use strict';
// Arranca src/main/main.js con un "electron" simulado y verifica todos los canales IPC
// de Quantum Launcher 2.9.0 (seguridad, bandeja, notificaciones, sin tema/acento, diagnóstico, cancelación, jugar).
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');
const { Mock } = require('./mock-server');
const { webAcceso } = require('./web-acceso');

const handlers = new Map(); const eventos = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quantum-smoke-'));
class Win {
  constructor() { this.webContents = { send: (c, d) => eventos.push([c, d]), setWindowOpenHandler() {}, on() {}, isDestroyed: () => false }; }
  loadFile() {} once(e, f) { if (e === 'ready-to-show') f(); } on() {} isDestroyed() { return false; }
  show() {} minimize() {} restore() {} hide() {} focus() {} close() {} setProgressBar() {}
  isVisible() { return true; } isMinimized() { return false; } isFocused() { return true; }
}
class Tray {
  constructor() { this.destroyed = false; this.menu = null; this.tooltip = ''; }
  on() {} setContextMenu(m) { this.menu = m; } setToolTip(t) { this.tooltip = t; }
  destroy() { this.destroyed = true; } isDestroyed() { return this.destroyed; }
}
const electron = {
  app: {
    getVersion: () => '2.9.0', isPackaged: false, getPath: (n) => path.join(tmp, n), setPath() {}, requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(), on() {}, quit() {}, getGPUInfo: async () => ({ auxAttributes: { glRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 (0x00001F82) Direct3D11 vs_5_0 ps_5_0, D3D11)' } }),
  },
  BrowserWindow: Win,
  Tray,
  Menu: { buildFromTemplate: (t) => t },
  nativeImage: { createFromPath: () => ({ isEmpty: () => false, resize: () => ({}) }) },
  Notification: Object.assign(function Notification() { this.show = () => {}; this.on = () => {}; }, { isSupported: () => false }),
  ipcMain: { handle: (c, f) => handlers.set(c, f), on: (c, f) => handlers.set(`on:${c}`, f) },
  shell: { openExternal() {}, openPath: async () => '' },
  net: { fetch: (...a) => fetch(...a) },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`X${s}`), decryptString: (b) => b.toString().slice(1) },
  dialog: {},
};
const orig = Module._load;
Module._load = function (req, ...rest) { return req === 'electron' ? electron : orig.call(this, req, ...rest); };

(async () => {
  const mock = await new Mock(path.join(tmp, 'mock'), path.join(__dirname, 'fixtures', 'Eventos_Quantum_3.4.7.mrpack')).start();
  const base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'evento.config.json'), 'utf8'));
  const web = await webAcceso({ 'QN-ABCD-EFGH-JKMN': 'Prueba_Quantum' });
  const cfgFile = path.join(tmp, 'evento.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    ...base, usarJavaDelSistema: false,
    acceso: { activo: true, api: web.api },
    seguridad: { clavePublicaManifest: '', exigirFirma: false },
    urls: { manifiesto: mock.url('/remote/manifest.json'), noticias: mock.url('/remote/noticias.json') },
    servidor: { ...base.servidor, host: '127.0.0.1', puerto: await mock.startMinecraftServer({ online: 7, max: 50 }) },
    microsoft: { ...base.microsoft, clientId: 'test-client-id', usarCodigo: true },
    endpoints: {
      auth: { token: mock.url('/ms/token'), devicecode: mock.url('/ms/devicecode'), xbl: mock.url('/xbox/user'), xsts: mock.url('/xbox/xsts'), mcLogin: mock.url('/mcs/login'), mcProfile: mock.url('/mcs/profile') },
      versionManifest: mock.url('/mojang/version_manifest_v2.json'), fabricMeta: mock.url('/fabric'), assets: mock.url('/assets'), adoptium: mock.url('/adoptium'),
    },
  }));
  process.env.QUANTUM_CONFIG = cfgFile;
  process.env.APPDATA = tmp;
  require('../src/main/main.js');
  await new Promise((r) => setTimeout(r, 350));
  const call = async (c, ...a) => { const r = await handlers.get(c)({}, ...a); if (!r.ok) throw new Error(`${c}: ${r.error}`); return r.datos; };

  const init = await call('init');
  assert.equal(init.version, '2.9.0');
  assert.equal(init.canal, 'stable');
  assert.equal(init.bandejaActiva, true);
  assert.equal(init.seguridad.almacenamientoSeguro, true);
  assert.equal(init.ajustes.minimizarABandeja, true);
  assert.equal(init.ajustes.notificaciones, true);
  assert.equal(init.ajustes.discordRpc, true);
  assert.equal('tema' in init.ajustes, false, 'tema no debe existir');
  assert.equal('acento' in init.ajustes, false, 'acento no debe existir');
  assert.equal('intro' in init.ajustes, false, 'intro no debe existir');
  assert.equal('ilusAnimada' in init.ajustes, false, 'ilusAnimada no debe existir');
  assert.equal(init.hw.gpu, 'NVIDIA GeForce GTX 1650');
  console.log('  init:', init.version, '| canal:', init.canal, '| bandeja:', init.bandejaActiva, '| safeStorage:', init.seguridad.almacenamientoSeguro);

  const r1 = await handlers.get('cuentas:offline')({}, 'ab');
  assert.equal(r1.ok, false);
  const r2 = await handlers.get('cuentas:microsoft')({});
  assert.equal(r2.ok, true, r2.error);
  const cod = eventos.find(([c, d]) => c === 'cuentas:codigo' && d);
  assert.ok(cod && cod[1].codigo === 'ABCD-EFGH');
  assert.ok(eventos.some(([c, d]) => c === 'cuentas:codigo' && d === null));
  console.log('  premium microsoft.com/link ok:', cod[1].codigo);

  await call('cuentas:offline', 'Prueba_Quantum');
  const aj = await call('ajustes:guardar', { ramMB: 99999, ancho: 1600, alto: 900, tema: 'papel', acento: 'oro', intro: true, ilusAnimada: true, minimizarABandeja: false });
  assert.equal(aj.ramMB, init.ram.max);
  assert.equal(aj.minimizarABandeja, false);
  assert.equal('tema' in aj, false);
  assert.equal('acento' in aj, false);
  assert.equal('intro' in aj, false);
  assert.equal('ilusAnimada' in aj, false);

  const st = await call('servidor:estado');
  assert.equal(st.jugadores, 7);

  const diag = await call('diagnostico:estado');
  assert.equal(diag.version, '2.9.0');
  assert.equal(diag.almacenamientoSeguro, true);

  const cancel = await call('descarga:cancelar');
  assert.equal(cancel.cancelado, false);

  assert.ok(handlers.has('launcher:comprobarActualizacion'), 'falta IPC launcher:comprobarActualizacion');
  const det = await call('juego:detener');
  assert.equal(typeof det, 'object');

  // Bloqueo de URLs no HTTPS en IPC
  const badUrl = await handlers.get('enlace:abrir')({}, 'javascript:alert(1)');
  assert.equal(badUrl.ok, false);

  // Sin código no se juega; con código, el nick queda puesto y el pase se pide y se suelta solo.
  assert.deepEqual(init.acceso, { exigido: true, unido: false, nick: null });
  const sin = await handlers.get('jugar')({}, {});
  assert.equal(sin.ok, false); assert.equal(sin.code, 'ACCESO');
  const mal = await handlers.get('acceso:canjear')({}, 'QN-AAAA-AAAA-AAAA');
  assert.equal(mal.ok, false);
  await call('cuentas:offline', 'Otro_Nick');
  const unido = await call('acceso:canjear', 'Hola, tu código es: qn-abcd-efgh-jkmn. ¡Suerte!');
  assert.equal(unido.acceso.nick, 'Prueba_Quantum');
  assert.equal(unido.cuentas.find((c) => c.activa).nombre, 'Prueba_Quantum');
  await call('cuentas:seleccionar', 'offline:otro_nick');
  assert.equal(fs.readFileSync(path.join(tmp, 'appData', 'QuantumLauncher', 'acceso.json'), 'utf8').includes(web.token), false, 'la sesión se guarda cifrada');

  const j = await call('jugar', {});
  assert.equal((await call('init')).cuentas.find((c) => c.activa).nombre, 'Prueba_Quantum', 'se juega con el nick del acceso aunque hubiera otro elegido');
  assert.deepEqual(web.hechos.filter((x) => x !== 'canjear'), ['pase', 'soltar']);
  web.revocar();
  const fuera = await handlers.get('jugar')({}, {});
  assert.equal(fuera.ok, false); assert.equal(fuera.code, 'ACCESO');
  assert.equal((await call('init')).acceso.unido, false, 'si el staff lo quita, el launcher vuelve a pedir código');
  console.log('  acceso: sin código no juega, con código sí, y al quitarlo deja de jugar');
  console.log('  jugar →', j.packVersion, j.reporte.descargados, 'mods descargados');
  const juego = eventos.filter(([c]) => c === 'juego').map(([, d]) => d.estado);
  assert.deepEqual(juego, ['abierto', 'cerrado']);
  const inf = JSON.parse(fs.readFileSync(path.join(tmp, 'appData', 'QuantumLauncher', 'instancias', base.instancia, 'informe-prueba.json'), 'utf8'));
  assert.ok(inf.args.includes('--width') && inf.args.includes('1600'));
  assert.ok(!fs.existsSync(path.join(tmp, '.minecraft')));

  const md = await call('mods:listar');
  assert.ok(Array.isArray(md.pack) && md.pack.length > 0);
  const md2 = await call('mods:alternar', { archivo: md.pack[0].archivo, activo: false, origen: 'pack' });
  assert.equal(md2.pack.find((x) => x.archivo === md.pack[0].archivo).activo, false);

  console.log('\n[ELECTRON-SMOKE] Prueba del proceso principal superada');
  mock.stop(); web.cerrar();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
