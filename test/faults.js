'use strict';
// Pruebas de integración y recuperación ante fallos:
// - Descarga interrumpida + reanudación HTTP Range (206) + verificación SHA-256
// - Cancelación segura mediante AbortController
// - Falta de espacio en disco (ENOSPC)
// - Error de red y reintento con recuperación
// - Rollback manual del modpack a la versión anterior
const assert = require('assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const httpMod = require('http');
const os = require('os');
const path = require('path');

const http = require('../src/core/http');
const { QuantumCore } = require('../src/core/launcher');
const { makeZip } = require('./util-zip');

const sha = (algo, buf) => crypto.createHash(algo).update(buf).digest('hex');

const results = [];
async function test(name, fn) {
  const t = Date.now();
  try { await fn(); results.push([true, name]); console.log(`  ✔ ${name} (${Date.now() - t} ms)`); }
  catch (e) { results.push([false, name, e]); console.log(`  ✘ ${name}\n    ${e.stack}`); }
}

(async () => {
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'quantum-faults-'));
  console.log('\n[FAULTS] Pruebas de recuperación ante fallos');

  await test('Descarga interrumpida se reanuda con HTTP Range (206) y verifica SHA-256', async () => {
    const payload = crypto.randomBytes(256 * 1024); // 256 KB
    const expectSha = sha('sha256', payload);
    let sawRange = false;
    let calls = 0;

    const srv = httpMod.createServer((req, res) => {
      calls++;
      const range = req.headers.range;
      if (range) {
        sawRange = true;
        const m = /bytes=(\d+)-/.exec(range);
        const start = Number(m[1]);
        const slice = payload.subarray(start);
        res.writeHead(206, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': slice.length,
          'Content-Range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
        });
        res.end(slice);
        return;
      }
      // Primera petición: enviar solo 96 KB y cortar la conexión.
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': payload.length });
      res.write(payload.subarray(0, 96 * 1024));
      setTimeout(() => req.socket.destroy(), 30);
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const dest = path.join(work, 'resume.bin');
      await http.download(
        `http://127.0.0.1:${srv.address().port}/data`,
        dest,
        { sha256: expectSha, size: payload.length },
        () => {},
        { retries: 2 }
      );
      assert.equal(sawRange, true, 'El cliente debió enviar cabecera Range');
      assert.ok(calls >= 2);
      assert.equal(await http.fileHash(dest, 'sha256'), expectSha);
      assert.equal(fs.existsSync(`${dest}.part`), false);
    } finally {
      if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    }
  });

  await test('Cancelación segura de descarga con AbortController', async () => {
    const srv = httpMod.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      const iv = setInterval(() => {
        if (res.writableEnded) return clearInterval(iv);
        res.write(Buffer.alloc(16 * 1024, 1));
      }, 40);
      req.on('close', () => clearInterval(iv));
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 110);
      const dest = path.join(work, 'cancel.bin');
      await assert.rejects(
        () => http.download(`http://127.0.0.1:${srv.address().port}/slow`, dest, {}, () => {}, { signal: ctrl.signal, keepPartOnAbort: false }),
        (e) => http.isAbortError(e)
      );
      assert.equal(fs.existsSync(dest), false);
      assert.equal(fs.existsSync(`${dest}.part`), false);
    } finally {
      if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    }
  });

  await test('checkDiskSpace detecta falta de espacio con error ENOSPC legible', async () => {
    const fakeStatfs = async () => ({ bavail: 100, bsize: 1024 * 1024 }); // 100 MB libres
    await assert.rejects(
      () => http.checkDiskSpace(work, 500 * 1024 * 1024, { statfsImpl: fakeStatfs }),
      (e) => e.code === 'ENOSPC' && /Espacio insuficiente/i.test(e.message)
    );
    const ok = await http.checkDiskSpace(work, 10 * 1024 * 1024, { marginBytes: 1024 * 1024, statfsImpl: fakeStatfs });
    assert.equal(ok.ok, true);
  });

  await test('Error de red transitorio se recupera con reintentos', async () => {
    let attempts = 0;
    const srv = httpMod.createServer((_req, res) => {
      attempts++;
      if (attempts < 2) { res.writeHead(503); return res.end('temporal'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const d = await http.fetchJson(`http://127.0.0.1:${srv.address().port}/api`, { retries: 2 });
      assert.equal(d.ok, true);
      assert.equal(attempts, 2);
    } finally {
      if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    }
  });

  await test('Snapshot y rollback manual del modpack restauran versión previa', async () => {
    const dataDir = path.join(work, 'rb-data');
    const modpacksDir = path.join(dataDir, 'modpacks');
    await fsp.mkdir(modpacksDir, { recursive: true });

    const modV1 = makeZip([{ name: 'fabric.mod.json', data: '{"id":"demo","version":"1.0"}' }]);
    const modV2 = makeZip([{ name: 'fabric.mod.json', data: '{"id":"demo","version":"2.0"}' }]);
    let current = 'v1';
    const srv = httpMod.createServer((req, res) => {
      if (req.url === '/demo-v1.jar') { res.writeHead(200); return res.end(modV1); }
      if (req.url === '/demo-v2.jar') { res.writeHead(200); return res.end(modV2); }
      res.writeHead(404); res.end();
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    try {
      const mkPack = (ver, jarBuf, jarUrl) => makeZip([
        {
          name: 'modrinth.index.json',
          data: JSON.stringify({
            game: 'minecraft', versionId: ver, name: 'Demo',
            dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.20.1' },
            files: [{ path: 'mods/demo.jar', hashes: { sha1: sha('sha1', jarBuf), sha256: sha('sha256', jarBuf) }, downloads: [jarUrl], fileSize: jarBuf.length }],
          }),
        },
      ]);
      const p1 = mkPack('1.0.0', modV1, `${base}/demo-v1.jar`);
      const p2 = mkPack('2.0.0', modV2, `${base}/demo-v2.jar`);
      const p1Path = path.join(modpacksDir, 'rb-pack-1.0.0.mrpack');
      const p2Path = path.join(modpacksDir, 'rb-pack-2.0.0.mrpack');
      await fsp.writeFile(p1Path, p1);
      await fsp.writeFile(p2Path, p2);

      const core = new QuantumCore({ instancia: 'rb-pack', minecraft: '1.21.1', fabricLoader: '0.20.1', servidor: { host: '127.0.0.1', puerto: 25565 } }, dataDir);
      const { syncPack } = require('../src/core/modpack');
      await syncPack({ gameDir: core.dirs.game, mrpackFile: p1Path, packVersion: '1.0.0' });
      await core.guardarSnapshotRollback('1.0.0');
      await syncPack({ gameDir: core.dirs.game, mrpackFile: p2Path, packVersion: '2.0.0' });

      assert.equal(await http.fileHash(path.join(core.dirs.game, 'mods', 'demo.jar'), 'sha256'), sha('sha256', modV2));
      const rbInfo = await core.infoRollback();
      assert.equal(rbInfo.disponible, true);
      assert.equal(rbInfo.version, '1.0.0');

      const rbRes = await core.rollbackModpack();
      assert.equal(rbRes.packVersion, '1.0.0');
      assert.equal(await http.fileHash(path.join(core.dirs.game, 'mods', 'demo.jar'), 'sha256'), sha('sha256', modV1));
      assert.equal((await core.estadoInstalacion()).packVersion, '1.0.0');
    } finally {
      if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    }
  });

  await fsp.rm(work, { recursive: true, force: true });
  const ok = results.filter((r) => r[0]).length;
  console.log(`\n[FAULTS] ${ok}/${results.length} pruebas superadas`);
  process.exitCode = ok === results.length ? 0 : 1;
})();
