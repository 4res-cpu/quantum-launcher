'use strict';
// Acceso a la Alpha: canjea el código del tester, guarda la sesión cifrada y mantiene vivo el pase
// con el que el proxy deja entrar. El pase se pide al pulsar Jugar y se suelta al cerrar el juego.
const fsp = require('fs/promises');
const path = require('path');
const http = require('./http');

const RENOVAR_MS = 10 * 60 * 1000; // la web da 25 minutos: aguanta un fallo sin que nadie se quede fuera
const REINTENTO_MS = 60 * 1000;

/** El código puede venir suelto, en minúsculas o dentro del mensaje entero que mandó el bot. */
function leerCodigo(texto) {
  const t = String(texto || '').toUpperCase();
  const m = /QN[\s-]*([A-Z0-9]{4})[\s-]*([A-Z0-9]{4})[\s-]*([A-Z0-9]{4})(?![A-Z0-9])/.exec(t)
    || /^\s*([A-Z0-9]{4})[\s-]*([A-Z0-9]{4})[\s-]*([A-Z0-9]{4})\s*$/.exec(t);
  return m ? `QN-${m[1]}-${m[2]}-${m[3]}` : '';
}

const error = (mensaje, code) => Object.assign(new Error(mensaje), { code });
const EQUIPOS = { win32: 'PC con Windows', darwin: 'Mac', linux: 'PC con Linux' };

class Acceso {
  constructor({ api = '', file, cipher, log = () => {}, renovarMs = RENOVAR_MS, reintentoMs = REINTENTO_MS }) {
    this.api = api; this.file = file; this.cipher = cipher; this.log = log;
    this.renovarMs = renovarMs; this.reintentoMs = reintentoMs;
    this.nick = null; this.token = null; this.reloj = null; this.activo = false;
  }

  async load() {
    try {
      const d = JSON.parse(await fsp.readFile(this.file, 'utf8'));
      this.token = this.cipher.decrypt(d.token); this.nick = d.nick;
    } catch { this.token = null; this.nick = null; }
    return this;
  }

  get unido() { return !!(this.token && this.nick); }
  secretos() { return this.token ? [this.token] : []; }

  async guardar() {
    if (!this.token) { await fsp.rm(this.file, { force: true }); return; }
    // Sin almacén seguro no se escribe en claro: la sesión vale mientras el launcher siga abierto.
    if (!this.cipher.isAvailable()) { this.log('Acceso: este sistema no puede guardar la sesión cifrada; se pedirá otro código al reabrir el launcher.'); return; }
    await fsp.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify({ nick: this.nick, token: this.cipher.encrypt(this.token) }), { mode: 0o600 });
    await fsp.rename(tmp, this.file);
  }

  async pedir(accion, datos = {}) {
    try {
      return await http.postJson(this.api, { accion, ...datos }, this.token ? { Authorization: `Bearer ${this.token}` } : {});
    } catch (e) {
      const b = e instanceof http.HttpError && e.body && typeof e.body === 'object' ? e.body : null;
      if (!b || e.status >= 500) throw error('La web de Quantum Network no contesta. Inténtalo en un minuto.', 'ACCESO_RED');
      if (b.codigo === 'SIN_ACCESO' && this.token) { this.token = null; this.nick = null; await this.guardar(); }
      throw error(b.error || 'No se pudo comprobar tu acceso.', e.status === 429 ? 'ACCESO_ESPERA' : 'ACCESO');
    }
  }

  async canjear(texto) {
    const codigo = leerCodigo(texto);
    if (!codigo) throw error('Ese código no es válido. Tiene esta forma: QN-XXXX-XXXX-XXXX.', 'ACCESO');
    const r = await this.pedir('canjear', { codigo, equipo: EQUIPOS[process.platform] || 'PC' });
    this.token = r.token; this.nick = r.nick;
    await this.guardar();
    return this.nick;
  }

  /**
   * Pide el pase y lo renueva hasta que se llame a `soltar`. Si la web dice que no, falla.
   * Si la web no contesta, deja seguir y reintenta cada minuto: el proxy tiene la última palabra.
   */
  async jugar() {
    this.activo = true;
    try { await this.renovar(true); } catch (e) { this.activo = false; clearTimeout(this.reloj); throw e; }
  }

  async renovar(nuevo = false) {
    clearTimeout(this.reloj);
    let espera = this.renovarMs;
    try {
      const r = await this.pedir('pase', { nuevo });
      if (r.nick && r.nick !== this.nick) { this.nick = r.nick; await this.guardar(); }
    } catch (e) {
      if (e.code === 'ACCESO') { this.activo = false; throw e; }
      this.log(`Acceso: ${e.message}`);
      espera = this.reintentoMs;
    }
    if (!this.activo) return;
    this.reloj = setTimeout(() => { this.renovar().catch((e) => this.log(`Acceso: ${e.message}`)); }, espera);
    this.reloj.unref?.();
  }

  async soltar() {
    if (!this.activo) return;
    this.activo = false;
    clearTimeout(this.reloj);
    await this.pedir('soltar').catch(() => { /* caduca solo */ });
  }

  async salir() {
    this.activo = false;
    clearTimeout(this.reloj);
    await this.pedir('salir').catch(() => { /* aunque la web no conteste, se olvida en este PC */ });
    this.token = null; this.nick = null;
    await this.guardar();
  }

  /** Enlace temporal del modpack cuando está en un repositorio privado. */
  async enlaceModpack(asset) {
    const r = await this.pedir('modpack', { asset: String(asset) });
    if (!/^https:\/\//.test(r.url || '')) throw error('La web no dio la descarga del modpack.', 'ACCESO_RED');
    return r.url;
  }
}

module.exports = { Acceso, leerCodigo };
