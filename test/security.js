'use strict';
// Pruebas de seguridad: almacenamiento seguro fail-closed, migración de texto plano,
// redacción de secretos, Ed25519, SHA-256, path traversal, URLs externas y whitelist de ajustes.
const assert = require('assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const httpMod = require('http');
const os = require('os');
const path = require('path');

const security = require('../src/core/security');
const accounts = require('../src/core/accounts');
const zip = require('../src/core/zip');
const http = require('../src/core/http');
const { QuantumCore } = require('../src/core/launcher');

const results = [];
async function test(name, fn) {
  const t = Date.now();
  try { await fn(); results.push([true, name]); console.log(`  ✔ ${name} (${Date.now() - t} ms)`); }
  catch (e) { results.push([false, name, e]); console.log(`  ✘ ${name}\n    ${e.stack}`); }
}

(async () => {
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'quantum-sec-'));
  console.log('\n[SECURITY] Pruebas de seguridad');

  await test('safeStorage no disponible falla cerrado (NO guarda tokens en texto plano)', async () => {
    const cipher = security.createSafeStorageCipher({ isEncryptionAvailable: () => false });
    assert.equal(cipher.isAvailable(), false);
    assert.throws(() => cipher.encrypt('secret-token-123'), (e) => e.code === 'SECURE_STORAGE_UNAVAILABLE');
    const storeFile = path.join(work, 'cuentas-fail.json');
    const store = await new accounts.AccountStore(storeFile, cipher).load();
    await assert.rejects(
      () => store.upsert({ id: 'ms:1', tipo: 'microsoft', nombre: 'Steve', uuid: '1', accessToken: 'tok-abc', refreshToken: 'ref-xyz' }),
      (e) => e.code === 'SECURE_STORAGE_UNAVAILABLE'
    );
    assert.equal(fs.existsSync(storeFile), false, 'No debe escribir cuentas.json con secretos sin cifrar');
  });

  await test('safeStorage disponible cifra y descifra correctamente', async () => {
    const fakeSafe = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s.split('').reverse().join(''), 'utf8'),
      decryptString: (b) => b.toString('utf8').split('').reverse().join(''),
    };
    const cipher = security.createSafeStorageCipher(fakeSafe);
    const enc = cipher.encrypt('my-refresh-token');
    assert.ok(enc.startsWith('e:'));
    assert.ok(!enc.includes('my-refresh-token'));
    assert.equal(cipher.decrypt(enc), 'my-refresh-token');
    assert.throws(() => cipher.decrypt('p:plain'), (e) => e.code === 'LEGACY_PLAINTEXT_TOKEN');
  });

  await test('Migración de tokens heredados p: (re-cifra si disponible, purga si no)', async () => {
    const file1 = path.join(work, 'legacy-migrate.json');
    await fsp.writeFile(file1, JSON.stringify({ activa: 'ms:1', cuentas: [{ id: 'ms:1', tipo: 'microsoft', nombre: 'Alex', uuid: '1', accessToken: 'p:old-access', refreshToken: 'p:old-refresh' }] }));
    const goodCipher = security.createSafeStorageCipher({
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`ENC:${s}`),
      decryptString: (b) => b.toString().slice(4),
    });
    const s1 = await new accounts.AccountStore(file1, goodCipher).load();
    const raw1 = await fsp.readFile(file1, 'utf8');
    assert.ok(!raw1.includes('p:old-access') && !raw1.includes('old-refresh'));
    assert.equal(s1.active().accessToken, 'old-access');

    const file2 = path.join(work, 'legacy-purge.json');
    await fsp.writeFile(file2, JSON.stringify({ activa: 'ms:2', cuentas: [{ id: 'ms:2', tipo: 'microsoft', nombre: 'Bob', uuid: '2', accessToken: 'p:plain-access', refreshToken: 'p:plain-refresh' }] }));
    const unavailableCipher = security.createSafeStorageCipher({ isEncryptionAvailable: () => false });
    const s2 = await new accounts.AccountStore(file2, unavailableCipher).load();
    const raw2 = await fsp.readFile(file2, 'utf8');
    assert.ok(!raw2.includes('plain-access') && !raw2.includes('plain-refresh'));
    assert.equal(s2.active().accessToken, undefined);
    assert.equal(s2.list()[0].requiereReLogin, true);
  });

  await test('redactSecrets elimina tokens conocidos y patrones OAuth/Bearer/XBL', async () => {
    const input = 'Error Bearer supersecretJWT12345 --accessToken miTokenMC XBL3.0 x=uhs1;xstsTok access_token="abc123456"';
    const out = security.redactSecrets(input, ['miTokenMC']);
    assert.ok(!out.includes('supersecretJWT12345'));
    assert.ok(!out.includes('miTokenMC'));
    assert.ok(!out.includes('xstsTok'));
    assert.ok(!out.includes('abc123456'));
  });

  await test('Firma y verificación Ed25519 (válida, manipulada, clave errónea, obligatoria)', async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const other = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const manifest = { modpack: { version: '1.0.0', url: 'https://example.com/a.mrpack', sha256: 'abc' }, launcher: { version: '2.6.0-alpha.1' } };
    const signed = security.signManifest(manifest, privateKey, 'key-1');
    const vOk = security.verifyManifest(signed, publicKey, { requireSignature: true });
    assert.equal(vOk.verified, true);
    assert.equal(vOk.keyId, 'key-1');

    const tampered = { ...signed, modpack: { ...signed.modpack, url: 'https://evil.example/a.mrpack' } };
    assert.throws(() => security.verifyManifest(tampered, publicKey, { requireSignature: true }), (e) => e.code === 'MANIFEST_INVALID_SIGNATURE');
    assert.throws(() => security.verifyManifest(signed, other.publicKey, { requireSignature: true }), (e) => e.code === 'MANIFEST_INVALID_SIGNATURE');
    assert.throws(() => security.verifyManifest(manifest, publicKey, { requireSignature: true }), (e) => e.code === 'MANIFEST_UNSIGNED');
    assert.equal(security.verifyManifest(manifest, '', { requireSignature: false }).unsigned, true);
  });

  await test('QuantumCore rechaza manifiesto sin hashes o con firma inválida', async () => {
    const srv = httpMod.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ modpack: { version: '1.0.0', url: 'https://example.com/p.mrpack' } }));
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${srv.address().port}/manifest.json`;
      const coreStrict = new QuantumCore({
        instancia: 't', minecraft: '1.21.1', fabricLoader: '0.20.1',
        urls: { manifiesto: url },
        seguridad: { clavePublicaManifest: 'dummy', exigirFirma: true },
      }, path.join(work, 'core1'));
      await assert.rejects(() => coreStrict.leerManifiesto(), (e) => e.code === 'MANIFEST_UNSIGNED');

      const coreNoHash = new QuantumCore({
        instancia: 't', minecraft: '1.21.1', fabricLoader: '0.20.1',
        urls: { manifiesto: url },
        seguridad: { exigirFirma: false },
      }, path.join(work, 'core2'));
      const m = await coreNoHash.leerManifiesto();
      await assert.rejects(() => coreNoHash.descargarPack(m), /no incluye ningún hash/);
    } finally {
      srv.close();
    }
  });

  await test('Descarga rechaza archivo cuyo SHA-256 no coincide y no deja dest creado', async () => {
    const srv = httpMod.createServer((_req, res) => {
      res.writeHead(200);
      res.end(Buffer.from('contenido-alterado'));
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const dest = path.join(work, 'bad-file.bin');
      const expectedSha = crypto.createHash('sha256').update('contenido-original').digest('hex');
      await assert.rejects(
        () => http.download(`http://127.0.0.1:${srv.address().port}/file`, dest, { sha256: expectedSha }, () => {}, { retries: 0 }),
        /dañado|sha256/i
      );
      assert.equal(fs.existsSync(dest), false);
    } finally {
      srv.close();
    }
  });

  await test('safeJoin bloquea path traversal y rutas absolutas', async () => {
    assert.throws(() => zip.safeJoin('/base', '../etc/passwd'));
    assert.throws(() => zip.safeJoin('/base', '/abs/path'));
    assert.throws(() => zip.safeJoin('/base', 'C:\\Windows\\system32\\cmd.exe'));
  });

  await test('isAllowedExternalUrl solo permite https://', async () => {
    assert.equal(security.isAllowedExternalUrl('https://quantum-web-kohl.vercel.app'), true);
    assert.equal(security.isAllowedExternalUrl('http://example.com'), false);
    assert.equal(security.isAllowedExternalUrl('javascript:alert(1)'), false);
    assert.equal(security.isAllowedExternalUrl('file:///etc/passwd'), false);
  });

  await test('sanitizeSettingsPatch elimina tema/acento/intro/ilusAnimada y bloquea propiedades arbitrarias', async () => {
    const out = security.sanitizeSettingsPatch(
      { ramMB: 4096, tema: 'papel', acento: 'oro', intro: true, ilusAnimada: true },
      { tema: 'papel', acento: 'violeta', intro: false, ilusAnimada: true, __proto__: { hacked: true }, evil: 'x', ramMB: 999999, idioma: 'xx', volumen: 999, minimizarABandeja: false },
      { min: 4096, max: 8192, recomendado: 5120 },
      { modulos: [{ id: 'sodium' }] }
    );
    assert.equal('tema' in out, false);
    assert.equal('acento' in out, false);
    assert.equal('intro' in out, false);
    assert.equal('ilusAnimada' in out, false);
    assert.equal('evil' in out, false);
    assert.equal(out.ramMB, 8192);
    assert.equal(out.idioma, 'es');
    assert.equal(out.volumen, 100);
    assert.equal(out.minimizarABandeja, false);
  });

  await test('isTrustedRendererUrl solo acepta HTML dentro de src/renderer', async () => {
    const rdir = path.resolve(__dirname, '..', 'src', 'renderer');
    const good = 'file:///' + path.join(rdir, 'index.html').replace(/\\/g, '/').replace(/^\/+/, '');
    assert.equal(security.isTrustedRendererUrl(good, rdir), true);
    assert.equal(security.isTrustedRendererUrl('https://evil.example/index.html', rdir), false);
    assert.equal(security.isTrustedRendererUrl('file:///C:/Windows/win.ini', rdir), false);
  });

  await fsp.rm(work, { recursive: true, force: true });
  const ok = results.filter((r) => r[0]).length;
  console.log(`\n[SECURITY] ${ok}/${results.length} pruebas superadas`);
  process.exitCode = ok === results.length ? 0 : 1;
})();
