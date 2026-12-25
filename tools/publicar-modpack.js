#!/usr/bin/env node
'use strict';
// Prepara quantum-datos/manifest.json para publicar una versión nueva del modpack
// con SHA-256, SHA-1, SHA-512, versión del launcher y firma Ed25519 opcional.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readPack } = require('../src/core/modpack');
const { signManifest } = require('../src/core/security');

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
}

async function main() {
  const file = process.argv[2];
  if (!file || file.startsWith('--')) {
    console.log('Uso: node tools/publicar-modpack.js <archivo.mrpack> --version X.Y.Z --url <URL pública> [--launcher-version V] [--canal alpha|stable] [--private-key-file <pem> | --private-key-env VAR]');
    process.exit(1);
  }
  const buf = fs.readFileSync(file);
  const { index, overrides } = await readPack(file);
  const version = arg('version', index.versionId);
  const url = arg('url');
  if (!url) { console.error('Falta --url (la dirección donde subiste el .mrpack)'); process.exit(1); }
  const manifestFile = arg('manifest', path.join(__dirname, '..', 'quantum-datos', 'manifest.json'));
  const launcherVersion = arg('launcher-version');
  const canal = arg('canal');

  const avisos = [];
  for (const f of index.files) {
    if (!f.hashes?.sha1 && !f.hashes?.sha256 && !f.hashes?.sha512) avisos.push(`Sin hash de verificación: ${f.path}`);
    if (!f.downloads?.length) avisos.push(`Sin URL de descarga: ${f.path}`);
  }
  if (overrides.has('options.txt')) avisos.push('El paquete trae options.txt: el launcher solo usa su lista resourcePacks; el resto se respeta.');
  if (overrides.has('servers.dat')) avisos.push('El paquete trae servers.dat: el launcher lo ignora y usa evento.config.json.');

  let manifest = {};
  try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch { /* nuevo */ }
  delete manifest.firma;
  delete manifest.signature;

  manifest.modpack = {
    version,
    nombre: index.name,
    minecraft: index.dependencies.minecraft,
    fabricLoader: index.dependencies['fabric-loader'],
    url,
    size: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    sha1: crypto.createHash('sha1').update(buf).digest('hex'),
    sha512: crypto.createHash('sha512').update(buf).digest('hex'),
    publicado: new Date().toISOString(),
    nota: arg('nota', manifest.modpack?.nota || ''),
  };

  if (launcherVersion) {
    manifest.launcher = {
      ...(manifest.launcher || {}),
      version: launcherVersion,
      ...(canal ? { canal } : {}),
    };
  }

  const privFile = arg('private-key-file');
  const privEnv = arg('private-key-env', 'QUANTUM_MANIFEST_PRIVATE_KEY');
  const privPem = privFile ? fs.readFileSync(privFile, 'utf8') : (process.env[privEnv] || '').replace(/\\n/g, '\n');
  if (privPem.trim()) {
    manifest = signManifest(manifest, privPem, arg('key-id', 'quantum-2026'));
    console.log('  Firma Ed25519 aplicada.');
  }

  fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Manifiesto actualizado: ${manifestFile}`);
  console.log(`  Modpack ${index.name} → versión ${version} (${(buf.length / 1048576).toFixed(1)} MB, ${index.files.length} archivos, ${overrides.size} overrides)`);
  console.log(`  SHA-256: ${manifest.modpack.sha256}`);
  for (const a of avisos) console.log(`  Aviso: ${a}`);
}

main().catch((e) => { console.error(`Error: ${e.message}`); process.exit(1); });
