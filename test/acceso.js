'use strict';
// Pruebas del acceso a la Alpha (código, sesión cifrada, pase y modpack privado).
const assert = require('assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Acceso, leerCodigo } = require('../src/core/acceso');
const { QuantumCore } = require('../src/core/launcher');
const { webAcceso } = require('./web-acceso');

const cipher = (si = true) => ({ isAvailable: () => si, encrypt: (s) => `x:${Buffer.from(s).toString('hex')}`, decrypt: (s) => Buffer.from(s.slice(2), 'hex').toString() });
const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));
let fallos = 0;
async function test(nombre, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quantum-acceso-'));
  const web = await webAcceso({ 'QN-ABCD-EFGH-JKMN': 'Ana_1' });
  const nuevo = (x = {}) => new Acceso({ api: web.api, file: path.join(dir, 'acceso.json'), cipher: cipher(), renovarMs: 40, reintentoMs: 15, ...x });
  try { await fn({ dir, web, nuevo }); console.log(`  ✔ ${nombre}`); }
  catch (e) { fallos += 1; console.log(`  ✘ ${nombre}\n    ${e.stack}`); }
  finally { web.cerrar(); fs.rmSync(dir, { recursive: true, force: true }); }
}

(async () => {
  console.log('\n[ACCESO] Acceso a la Alpha');
  await test('Lee el código suelto, en minúsculas, sin QN o dentro de un mensaje', async () => {
    for (const t of ['QN-ABCD-EFGH-JKMN', ' qn abcd efgh jkmn ', 'abcd-efgh-jkmn', 'ABCDEFGHJKMN', 'Hola, Ana. Código: **QN-ABCD-EFGH-JKMN**\nDura 7 días.']) assert.equal(leerCodigo(t), 'QN-ABCD-EFGH-JKMN', t);
    for (const t of ['', 'QN-ABCD-EFGH', 'hola que tal estas', 'QN-ABCD-EFGH-JKMNX']) assert.equal(leerCodigo(t), '', t);
  });
  await test('Canjea, guarda cifrado y recuerda el acceso al reabrir', async ({ dir, web, nuevo }) => {
    const a = await nuevo().load(); assert.equal(a.unido, false);
    assert.equal(await a.canjear('qn-abcd-efgh-jkmn'), 'Ana_1');
    assert.equal(fs.readFileSync(path.join(dir, 'acceso.json'), 'utf8').includes(web.token), false);
    const b = await nuevo().load(); assert.equal(b.unido, true); assert.equal(b.nick, 'Ana_1');
    await assert.rejects(nuevo().canjear('QN-ABCD-EFGH-JKMN'), { code: 'ACCESO' });
    await b.salir(); assert.equal(fs.existsSync(path.join(dir, 'acceso.json')), false);
  });
  await test('Sin almacén seguro no escribe la sesión en el disco', async ({ dir, nuevo }) => {
    const a = nuevo({ cipher: cipher(false) }); await a.canjear('QN-ABCD-EFGH-JKMN');
    assert.equal(a.unido, true); assert.equal(fs.existsSync(path.join(dir, 'acceso.json')), false);
  });
  await test('Renueva el pase mientras se juega y deja de hacerlo al cerrar', async ({ web, nuevo }) => {
    const a = nuevo(); await a.canjear('QN-ABCD-EFGH-JKMN'); await a.jugar(); await esperar(150); await a.soltar();
    const n = web.hechos.filter((x) => x === 'pase').length; assert.ok(n >= 3, `renovó ${n} veces`);
    assert.equal(web.hechos.at(-1), 'soltar'); await esperar(90);
    assert.equal(web.hechos.filter((x) => x === 'pase').length, n);
  });
  await test('Con la web caída deja jugar y reintenta hasta recuperar el pase', async ({ web, nuevo }) => {
    const a = nuevo(); await a.canjear('QN-ABCD-EFGH-JKMN'); web.caida = true; await a.jugar();
    assert.equal(a.unido, true, 'una caída no borra el acceso'); web.caida = false; await esperar(60);
    assert.ok(web.hechos.includes('pase')); await a.soltar();
  });
  await test('Si el staff quita el acceso, no deja jugar y olvida la sesión', async ({ dir, web, nuevo }) => {
    const a = nuevo(); await a.canjear('QN-ABCD-EFGH-JKMN'); web.revocar();
    await assert.rejects(a.jugar(), { code: 'ACCESO' });
    assert.equal(a.unido, false); assert.equal(a.activo, false); assert.equal(fs.existsSync(path.join(dir, 'acceso.json')), false);
  });
  await test('El modpack privado se baja con el enlace de la web y se comprueba su huella', async ({ dir, web, nuevo }) => {
    const a = nuevo(); await a.canjear('QN-ABCD-EFGH-JKMN');
    const zip = Buffer.from('modpack de prueba'); web.archivos.set('/temporal', zip);
    a.enlaceModpack = async (asset) => { assert.equal(asset, 77); return `${web.base}/temporal`; };
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'evento.config.json'), 'utf8'));
    const core = new QuantumCore(cfg, dir, { enlacePrivado: (x) => a.enlaceModpack(x) });
    const sha256 = crypto.createHash('sha256').update(zip).digest('hex');
    const f = await core.descargarPack({ modpack: { version: 'x-1', url: 'https://no-se-usa.invalid/', privado: 77, sha256 } });
    assert.deepEqual(fs.readFileSync(f), zip);
  });
  await test('La web solo puede dar enlaces https para el modpack', async ({ web, nuevo }) => {
    const a = nuevo(); await a.canjear('QN-ABCD-EFGH-JKMN'); web.enlace = 'http://otro.sitio/x';
    await assert.rejects(a.enlaceModpack(1), { code: 'ACCESO_RED' });
    web.enlace = 'https://sitio/x'; assert.equal(await a.enlaceModpack(1), 'https://sitio/x');
  });
  console.log(fallos ? `\n[ACCESO] ${fallos} fallos` : '\n[ACCESO] Todo superado');
  process.exit(fallos ? 1 : 0);
})();
