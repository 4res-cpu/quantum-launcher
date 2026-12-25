'use strict';
// Cliente ligero y sin dependencias para Discord Rich Presence (IPC local).
// Si Discord no está instalado/abierto o no hay discordClientId configurado, falla en silencio.
const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;

function encodeFrame(op, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const buf = Buffer.alloc(8 + body.length);
  buf.writeInt32LE(op, 0);
  buf.writeInt32LE(body.length, 4);
  body.copy(buf, 8);
  return buf;
}

function getPipePath(index) {
  if (process.platform === 'win32') return `\\\\?\\pipe\\discord-ipc-${index}`;
  const base = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || os.tmpdir() || '/tmp';
  return path.join(base, `discord-ipc-${index}`);
}

class DiscordRPC {
  constructor() {
    this.socket = null;
    this.clientId = '';
    this.ready = false;
    this.connecting = false;
    this.pendingActivity = null;
    this.buffer = Buffer.alloc(0);
  }

  connect(clientId) {
    if (!clientId || typeof clientId !== 'string' || clientId.length < 10) return;
    if (this.ready && this.clientId === clientId) return;
    if (this.connecting) return;
    this.clientId = clientId.trim();
    this.connecting = true;
    this.tryPipe(0);
  }

  tryPipe(index) {
    if (index > 9) {
      this.connecting = false;
      this.ready = false;
      return;
    }
    const pipe = getPipePath(index);
    const sock = net.createConnection(pipe);
    let settled = false;

    const failNext = () => {
      if (settled) return;
      settled = true;
      sock.destroy();
      this.tryPipe(index + 1);
    };

    sock.once('error', failNext);
    sock.setTimeout(1500, failNext);

    sock.once('connect', () => {
      settled = true;
      sock.setTimeout(0);
      sock.removeListener('error', failNext);
      this.socket = sock;
      this.buffer = Buffer.alloc(0);
      sock.on('data', (chunk) => this.onData(chunk));
      sock.on('error', () => this.cleanup());
      sock.on('close', () => this.cleanup());
      sock.write(encodeFrame(OP_HANDSHAKE, { v: 1, client_id: this.clientId }));
    });
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 8) {
      const op = this.buffer.readInt32LE(0);
      const len = this.buffer.readInt32LE(4);
      if (this.buffer.length < 8 + len) return;
      const raw = this.buffer.subarray(8, 8 + len).toString('utf8');
      this.buffer = this.buffer.subarray(8 + len);
      if (op === OP_CLOSE) { this.cleanup(); return; }
      if (op === OP_FRAME) {
        try {
          const msg = JSON.parse(raw);
          if (msg.evt === 'READY') {
            this.ready = true;
            this.connecting = false;
            if (this.pendingActivity) this.setActivity(this.pendingActivity);
          }
        } catch { /* ignorar trama inválida */ }
      }
    }
  }

  setActivity({ details = '', state = '', startTimestamp = null, largeImageKey = '', largeImageText = '' } = {}) {
    const payload = { details, state, startTimestamp, largeImageKey, largeImageText };
    this.pendingActivity = payload;
    if (!this.ready || !this.socket || this.socket.destroyed) return false;
    const activity = {
      details: String(details || '').slice(0, 128),
      state: String(state || '').slice(0, 128),
    };
    if (startTimestamp) activity.timestamps = { start: Math.floor(startTimestamp / 1000) };
    if (largeImageKey) {
      activity.assets = {
        large_image: String(largeImageKey),
        large_text: String(largeImageText || 'Quantum Network').slice(0, 128),
      };
    }
    try {
      this.socket.write(encodeFrame(OP_FRAME, {
        cmd: 'SET_ACTIVITY',
        args: { pid: process.pid, activity },
        nonce: crypto.randomUUID(),
      }));
      return true;
    } catch {
      this.cleanup();
      return false;
    }
  }

  clear() {
    this.pendingActivity = null;
    if (!this.ready || !this.socket || this.socket.destroyed) return;
    try {
      this.socket.write(encodeFrame(OP_FRAME, {
        cmd: 'SET_ACTIVITY',
        args: { pid: process.pid, activity: null },
        nonce: crypto.randomUUID(),
      }));
    } catch { this.cleanup(); }
  }

  cleanup() {
    this.ready = false;
    this.connecting = false;
    if (this.socket && !this.socket.destroyed) this.socket.destroy();
    this.socket = null;
  }

  disconnect() {
    this.pendingActivity = null;
    this.cleanup();
  }
}

module.exports = { DiscordRPC, encodeFrame, getPipePath };
