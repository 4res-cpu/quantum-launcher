#!/usr/bin/env node
'use strict';
// Genera dist/SHA256SUMS.txt con los hashes SHA-256 reales de todos los artefactos de distribución.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const targetDir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist'));
if (!fs.existsSync(targetDir)) {
  console.error(`No existe el directorio: ${targetDir}`);
  process.exit(1);
}

const files = fs.readdirSync(targetDir)
  .filter((f) => /\.(exe|AppImage|dmg|zip|yml|blockmap)$/i.test(f) && f !== 'SHA256SUMS.txt')
  .sort();

if (!files.length) {
  console.error(`No se encontraron artefactos en: ${targetDir}`);
  process.exit(1);
}

const lines = [];
for (const f of files) {
  const full = path.join(targetDir, f);
  const st = fs.statSync(full);
  if (!st.isFile()) continue;
  const h = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
  lines.push(`${h}  ${f}`);
  console.log(`  ${h}  ${f} (${(st.size / 1048576).toFixed(2)} MB)`);
}

const out = path.join(targetDir, 'SHA256SUMS.txt');
fs.writeFileSync(out, `${lines.join('\n')}\n`, 'utf8');
console.log(`\nChecksums guardados en: ${out}`);
