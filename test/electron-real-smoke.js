'use strict';
// Lanza el binario REAL de Electron con QUANTUM_REAL_SMOKE=1 para verificar:
// - Preload y contextBridge window.quantum cargan
// - NO existen selectores de tema ni color (#op-tema, #op-acento, .chips.colores, data-tema, data-acento)
// - Existen Dashboard, botón Jugar, botón Cancelar y ficha de versión/estado
// - Cero errores de consola en el renderer
const { spawn } = require('child_process');
const path = require('path');
const electronPath = require('electron');

const root = path.join(__dirname, '..');
const child = spawn(electronPath, ['.'], {
  cwd: root,
  env: { ...process.env, QUANTUM_REAL_SMOKE: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let out = '';
let err = '';
child.stdout.on('data', (d) => { out += d.toString(); });
child.stderr.on('data', (d) => { err += d.toString(); });

const timer = setTimeout(() => {
  console.error('TIMEOUT: Electron real smoke test tardó más de 30 s.');
  child.kill('SIGKILL');
  process.exit(1);
}, 30000);

child.on('close', (code) => {
  clearTimeout(timer);
  console.log(out.trim());
  if (err.trim()) console.error(err.trim());
  if (code !== 0) {
    console.error(`\n[REAL-SMOKE] FALLÓ con código ${code}`);
    process.exit(1);
  }
  console.log('\n[REAL-SMOKE] Electron real superado sin errores');
  process.exit(0);
});
