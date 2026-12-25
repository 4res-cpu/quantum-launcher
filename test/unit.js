'use strict';
// Pruebas unitarias del núcleo de Quantum Launcher.
const assert = require('assert/strict');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');

const { cmpVersion, argsJavaJugador, texturasDelPack, ProgressMeter } = require('../src/core/launcher');
const accounts = require('../src/core/accounts');
const hardware = require('../src/core/hardware');
const { ensureServer, readServers } = require('../src/core/servers-dat');
const { analizarMod, analizarTexturas } = require('../src/core/anticheat');
const { canonicalizeJson } = require('../src/core/security');
const { encodeFrame } = require('../src/core/discord-rpc');
const { makeZip } = require('./util-zip');

const results = [];
async function test(name, fn) {
  const t = Date.now();
  try { await fn(); results.push([true, name]); console.log(`  ✔ ${name} (${Date.now() - t} ms)`); }
  catch (e) { results.push([false, name, e]); console.log(`  ✘ ${name}\n    ${e.stack}`); }
}

(async () => {
  console.log('\n[UNIT] Pruebas unitarias');

  await test('SemVer 2.0 cmpVersion maneja releases y prereleases alpha', async () => {
    assert.equal(cmpVersion('2.5.10', '2.5.10'), 0);
    assert.equal(cmpVersion('2.6.0-alpha.1', '2.5.10'), 1);
    assert.equal(cmpVersion('2.6.0-alpha.1', '2.6.0-alpha.2'), -1);
    assert.equal(cmpVersion('2.6.0-alpha.2', '2.6.0-alpha.10'), -1);
    assert.equal(cmpVersion('2.6.0-alpha.10', '2.6.0'), -1);
    assert.equal(cmpVersion('2.6.0', '2.6.0-beta.1'), 1);
    assert.equal(cmpVersion('v2.6.0', '2.6.0'), 0);
  });

  await test('UUID offline v3 coincide con el estándar de Minecraft Java', async () => {
    assert.equal(accounts.offlineUUID('Notch'), 'b50ad385-829d-3141-a216-7e7d7539ba7f');
    assert.match(accounts.offlineUUID('Quantum_Test'), /^[0-9a-f]{8}-[0-9a-f]{4}-3[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  await test('Validación de nombres no premium (3-16 caracteres alfanuméricos/_)', async () => {
    for (const ok of ['abc', 'Jugador_123', 'A'.repeat(16)]) assert.equal(accounts.validarNombre(ok), null);
    for (const bad of ['ab', 'A'.repeat(17), 'con espacio', 'Ñandú', 'guion-medio', '']) assert.ok(accounts.validarNombre(bad));
  });

  await test('Límites de RAM, perfil automático y options.txt con DataVersion 1.21.1 (3955)', async () => {
    assert.deepEqual(hardware.limitesRam(8192), { min: 3072, max: 6144, recomendado: 4096, poca: false });
    assert.equal(hardware.limitesRam(4096).poca, true);
    assert.equal(hardware.perfilAuto({ ramMB: 4000, nucleos: 4, gpu: 'Intel(R) UHD Graphics 620', gpuIntegrada: true }), 'bajo');
    assert.equal(hardware.perfilAuto({ ramMB: 16000, nucleos: 12, gpu: 'NVIDIA GeForce RTX 3060', gpuIntegrada: false }), 'ultra');
    const opt = hardware.optionsTxt('medio', { lang: 'es_es' });
    assert.match(opt, /^version:3955$/m, 'DataVersion debe ser 3955 para Minecraft 1.21.1');
    assert.match(opt, /^lang:es_es$/m);
  });

  await test('servers.dat mantiene el servidor principal y respeta soloServidor', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'quantum-unit-'));
    try {
      const f = path.join(dir, 'servers.dat');
      await ensureServer(f, { nombre: 'Quantum', ip: '78.154.103.3:9533' }, ['old.server'], false);
      const s1 = await readServers(f);
      assert.deepEqual(s1.map((x) => x.ip), ['78.154.103.3:9533']);
      assert.equal(s1[0].tag.value.get('acceptTextures').value, 1);
      await ensureServer(f, { nombre: 'Quantum', ip: '78.154.103.3:9533' }, [], true);
      assert.equal((await readServers(f)).length, 1);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  await test('Filtro de argumentos JVM extra bloquea flags inseguros y -Xmx/-Xms', async () => {
    assert.deepEqual(argsJavaJugador('-Xmx9G -Xms4G -XX:+UseZGC rm -rf -Dfoo=bar -Xlog:gc'), ['-XX:+UseZGC', '-Dfoo=bar', '-Xlog:gc']);
  });

  await test('texturasDelPack extrae solo file/ obligatorios', async () => {
    const fake = new Map([['options.txt', { getData: () => Buffer.from('lang:es_es\nresourcePacks:["vanilla","fabric","file/Menu.zip"]\n') }]]);
    assert.deepEqual(texturasDelPack(fake), ['file/Menu.zip']);
    assert.deepEqual(texturasDelPack(new Map()), []);
  });

  await test('Anti-trampas bloquea hacks y permite mods legítimos de Fabric', async () => {
    assert.equal(analizarMod(Buffer.from('no-zip')).ok, false);
    const hack = makeZip([{ name: 'fabric.mod.json', data: JSON.stringify({ id: 'wurst', name: 'Wurst Client' }) }]);
    assert.equal(analizarMod(hack, 'wurst.jar').ok, false);
    const good = makeZip([{ name: 'fabric.mod.json', data: JSON.stringify({ id: 'sodium', name: 'Sodium', environment: 'client' }) }]);
    assert.equal(analizarMod(good, 'sodium.jar').ok, true);
    assert.equal(analizarTexturas(Buffer.from('x'), 'XRay_Ultimate.zip').ok, false);
  });

  await test('canonicalizeJson ordena claves recursivamente y omite firma', async () => {
    const a = canonicalizeJson({ z: 1, firma: { valor: 'abc' }, a: { d: 2, c: 3 } });
    const b = canonicalizeJson({ a: { c: 3, d: 2 }, z: 1 });
    assert.equal(a, b);
    assert.equal(a, '{"a":{"c":3,"d":2},"z":1}');
  });

  await test('ProgressMeter calcula porcentaje real', async () => {
    let last = null;
    const m = new ProgressMeter((p) => { last = p; });
    m.send({ etapa: 'modpack', actual: 50, total: 200, bytes: true });
    assert.equal(last.porcentaje, 25);
  });

  await test('DiscordRPC.encodeFrame genera cabecera IPC binaria válida', async () => {
    const payload = { v: 1, client_id: '1234567890' };
    const buf = encodeFrame(0, payload);
    assert.equal(buf.readInt32LE(0), 0);
    const len = buf.readInt32LE(4);
    assert.equal(len, buf.length - 8);
    assert.deepEqual(JSON.parse(buf.subarray(8).toString('utf8')), payload);
  });

  const ok = results.filter((r) => r[0]).length;
  console.log(`\n[UNIT] ${ok}/${results.length} pruebas superadas`);
  process.exit(ok === results.length ? 0 : 1);
})();
