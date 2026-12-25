#!/usr/bin/env node
'use strict';
// Genera claves Ed25519 (fuera del repositorio), firma manifiestos o verifica su firma.
// Uso:
//   node tools/firmar-manifiesto.js --keygen --out-dir C:\ruta\segura\fuera-del-repo
//   node tools/firmar-manifiesto.js --sign quantum-datos/manifest.json --private-key-env QUANTUM_MANIFEST_PRIVATE_KEY
//   node tools/firmar-manifiesto.js --verify quantum-datos/manifest.json --public-key-file C:\ruta\public.pem
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { signManifest, verifyManifest } = require('../src/core/security');

function arg(name, def = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
}
function hasFlag(name) { return process.argv.includes(`--${name}`); }

function main() {
  if (hasFlag('keygen')) {
    const outDir = arg('out-dir');
    if (!outDir) {
      console.error('Indica --out-dir <carpeta fuera del repositorio>');
      process.exit(1);
    }
    const resolved = path.resolve(outDir);
    const repoRoot = path.resolve(__dirname, '..');
    if (resolved === repoRoot || resolved.startsWith(repoRoot + path.sep)) {
      console.error('Por seguridad, no se permite guardar claves privadas dentro del repositorio.');
      process.exit(1);
    }
    fs.mkdirSync(resolved, { recursive: true });
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const privFile = path.join(resolved, 'quantum-manifest-private.pem');
    const pubFile = path.join(resolved, 'quantum-manifest-public.pem');
    fs.writeFileSync(privFile, privateKey, { mode: 0o600 });
    fs.writeFileSync(pubFile, publicKey, { mode: 0o644 });
    console.log(`Par Ed25519 generado fuera del repositorio:\n  Privada (SECRETA): ${privFile}\n  Pública (evento.config.json): ${pubFile}`);
    return;
  }

  const signFile = arg('sign');
  if (signFile) {
    const envName = arg('private-key-env', 'QUANTUM_MANIFEST_PRIVATE_KEY');
    const privPath = arg('private-key-file');
    const privPem = privPath ? fs.readFileSync(privPath, 'utf8') : (process.env[envName] || '').replace(/\\n/g, '\n');
    if (!privPem.trim()) {
      console.error(`Falta la clave privada Ed25519 (usa --private-key-file o la variable ${envName}).`);
      process.exit(1);
    }
    const keyId = arg('key-id', 'quantum-2026');
    const manifest = JSON.parse(fs.readFileSync(signFile, 'utf8'));
    const signed = signManifest(manifest, privPem, keyId);
    fs.writeFileSync(signFile, `${JSON.stringify(signed, null, 2)}\n`);
    console.log(`Manifiesto firmado correctamente con Ed25519 (${keyId}): ${signFile}`);
    return;
  }

  const verifyFile = arg('verify');
  if (verifyFile) {
    const pubPath = arg('public-key-file');
    const envName = arg('public-key-env', 'QUANTUM_MANIFEST_PUBLIC_KEY');
    const pubPem = pubPath ? fs.readFileSync(pubPath, 'utf8') : (process.env[envName] || '').replace(/\\n/g, '\n');
    const manifest = JSON.parse(fs.readFileSync(verifyFile, 'utf8'));
    const res = verifyManifest(manifest, pubPem, { requireSignature: true });
    console.log(`Firma Ed25519 válida (keyId: ${res.keyId}, fecha: ${res.fecha})`);
    return;
  }

  console.log('Uso:\n  --keygen --out-dir <carpeta externa>\n  --sign <manifest.json> [--private-key-file <pem> | --private-key-env VAR]\n  --verify <manifest.json> [--public-key-file <pem> | --public-key-env VAR]');
  process.exit(1);
}

main();
