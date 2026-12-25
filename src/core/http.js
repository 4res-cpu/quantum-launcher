'use strict';
// Descargas con reintentos, reanudación HTTP Range, cancelación segura, verificación de espacio
// libre en disco y verificación criptográfica (SHA-256 / SHA-512 / SHA-1).
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

let fetchImpl = (...a) => globalThis.fetch(...a);
let userAgent = 'QuantumLauncher/2.6';

function setFetch(fn) { fetchImpl = fn; }
function setUserAgent(ua) { userAgent = ua; }

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) {
    const err = new Error('Operación cancelada por el usuario.');
    err.code = 'ABORT_ERR';
    return reject(err);
  }
  const t = setTimeout(() => {
    if (signal) signal.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  const onAbort = () => {
    clearTimeout(t);
    const err = new Error('Operación cancelada por el usuario.');
    err.code = 'ABORT_ERR';
    reject(err);
  };
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
});

class HttpError extends Error {
  constructor(message, status, body) { super(message); this.status = status; this.body = body; }
}

function makeAbortError() {
  const err = new Error('Descarga cancelada por el usuario.');
  err.code = 'ABORT_ERR';
  return err;
}

function isAbortError(err) {
  return !!err && (err.code === 'ABORT_ERR' || err.name === 'AbortError');
}

function hostOf(url) { try { return new URL(url).host; } catch { return url; } }

/**
 * Comprueba espacio libre en disco antes de descargas grandes.
 * Usa `fsp.statfs` (Node 18.15+ / 20+ / Electron). Si `overrideFreeBytes` se indica, se usa para pruebas.
 */
async function checkDiskSpace(targetDir, requiredBytes, { marginBytes = 256 * 1024 * 1024, statfsImpl = null } = {}) {
  if (!(requiredBytes > 0)) return { ok: true, available: null, required: 0 };
  let probeDir = path.resolve(targetDir);
  while (true) {
    try { await fsp.access(probeDir); break; } catch {
      const parent = path.dirname(probeDir);
      if (parent === probeDir) break;
      probeDir = parent;
    }
  }
  const fn = statfsImpl || fsp.statfs;
  if (typeof fn !== 'function') return { ok: true, available: null, required: requiredBytes + marginBytes };
  let st;
  try { st = await fn(probeDir); } catch { return { ok: true, available: null, required: requiredBytes + marginBytes }; }
  const available = Number(st.bavail ?? st.bfree ?? 0) * Number(st.bsize || 0);
  const required = requiredBytes + marginBytes;
  if (available < required) {
    const needMB = Math.ceil(required / 1048576);
    const haveMB = Math.max(0, Math.floor(available / 1048576));
    const err = new Error(`Espacio insuficiente en disco en ${probeDir}. Se necesitan aprox. ${needMB} MB libres y solo hay ${haveMB} MB.`);
    err.code = 'ENOSPC';
    err.requiredBytes = required;
    err.availableBytes = available;
    throw err;
  }
  return { ok: true, available, required };
}

async function request(url, { method = 'GET', headers = {}, body, timeoutMs = 30000, signal = null } = {}) {
  if (signal?.aborted) throw makeAbortError();
  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      method, body, signal: ctrl.signal,
      headers: { 'User-Agent': userAgent, ...headers },
    });
  } catch (e) {
    if (signal?.aborted) throw makeAbortError();
    if (e.name === 'AbortError') throw new Error(`Tiempo de espera agotado: ${url}`);
    throw new Error(`Sin conexión con ${hostOf(url)} (${e.cause?.code || e.message})`);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}

async function fetchJson(url, opts = {}) {
  const { retries = 2, signal = null, ...rest } = opts;
  let last;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await request(url, { ...rest, signal });
      const text = await res.text();
      if (!res.ok) throw new HttpError(`HTTP ${res.status} en ${url}`, res.status, text);
      try { return JSON.parse(text); } catch { throw new Error(`Respuesta no válida (no es JSON) de ${url}`); }
    } catch (e) {
      last = e;
      if (isAbortError(e)) throw e;
      if (e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 429) throw e;
      if (i < retries) await sleep(500 * Math.pow(2, i) + Math.floor(Math.random() * 150), signal);
    }
  }
  throw last;
}

async function postJson(url, data, headers = {}) {
  const res = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
    body: JSON.stringify(data),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* cuerpo no JSON */ }
  if (!res.ok) throw new HttpError(`HTTP ${res.status} en ${url}`, res.status, json ?? text);
  return json;
}

async function postForm(url, form) {
  const res = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* */ }
  if (!res.ok) throw new HttpError(`HTTP ${res.status} en ${url}`, res.status, json ?? text);
  return json;
}

async function fileHash(file, algo = 'sha256') {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash(algo);
    fs.createReadStream(file).on('error', reject).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex')));
  });
}

async function fileHashes(file, algos = ['sha1', 'sha256']) {
  return new Promise((resolve, reject) => {
    const hs = Object.fromEntries(algos.map((a) => [a, crypto.createHash(a)]));
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (d) => { for (const h of Object.values(hs)) h.update(d); })
      .on('end', () => resolve(Object.fromEntries(Object.entries(hs).map(([a, h]) => [a, h.digest('hex')]))));
  });
}

async function feedExistingPartIntoHashes(file, algos) {
  return new Promise((resolve, reject) => {
    const hs = Object.fromEntries(algos.map((a) => [a, crypto.createHash(a)]));
    let bytes = 0;
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (d) => {
        bytes += d.length;
        for (const h of Object.values(hs)) h.update(d);
      })
      .on('end', () => resolve({ hashes: hs, bytes }));
  });
}

async function exists(p) { try { await fsp.access(p); return true; } catch { return false; } }

/** ¿El archivo existe y coincide con TODOS los hashes/tamaño esperados? */
async function isValid(file, expect = {}) {
  let st;
  try { st = await fsp.stat(file); } catch { return false; }
  if (!st.isFile()) return false;
  if (expect.size != null && st.size !== expect.size) return false;
  const algos = ['sha256', 'sha512', 'sha1'].filter((a) => !!expect[a]);
  if (algos.length) {
    const got = await fileHashes(file, algos);
    for (const a of algos) {
      if (got[a] !== String(expect[a]).toLowerCase()) return false;
    }
    return true;
  }
  return expect.size != null || st.size > 0;
}

/**
 * Descarga a `dest` verificando hashes (SHA-256 / SHA-512 / SHA-1).
 * Soporta:
 *  - Reanudación HTTP `Range` usando archivo `.part` estable (si el servidor devuelve 206).
 *  - Cancelación segura con `opts.signal` (AbortSignal).
 *  - Reintentos con backoff exponencial y rotación entre URLs alternativas.
 *  - Escritura atómica: nunca deja un archivo sin verificar en `dest`.
 */
async function download(urls, dest, expect = {}, onBytes = () => {}, retriesOrOpts = 3) {
  const opts = typeof retriesOrOpts === 'number' ? { retries: retriesOrOpts } : (retriesOrOpts || {});
  const retries = opts.retries ?? 3;
  const signal = opts.signal || null;
  const resume = opts.resume !== false;
  const keepPartOnAbort = opts.keepPartOnAbort !== false;
  const idleTimeoutMs = opts.idleTimeoutMs ?? 30000;

  const list = (Array.isArray(urls) ? urls : [urls]).filter(Boolean);
  if (!list.length) throw new Error(`No hay URL de descarga para ${path.basename(dest)}`);
  if (signal?.aborted) throw makeAbortError();

  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  const algos = ['sha256', 'sha512', 'sha1'].filter((a) => !!expect[a]);
  let lastErr;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw makeAbortError();
    const url = list[attempt % list.length];
    let existingOffset = 0;
    if (resume) {
      try {
        const st = await fsp.stat(tmp);
        if (st.isFile() && st.size > 0) {
          if (expect.size != null && st.size > expect.size) {
            await fsp.rm(tmp, { force: true }).catch(() => {});
          } else {
            existingOffset = st.size;
          }
        }
      } catch { existingOffset = 0; }
    }

    let deltaReported = 0;
    let totalReceived = 0;
    const ctrl = new AbortController();
    const onParentAbort = () => ctrl.abort();
    if (signal) signal.addEventListener('abort', onParentAbort, { once: true });
    let idle = setTimeout(() => ctrl.abort(), idleTimeoutMs);
    const kick = () => { clearTimeout(idle); idle = setTimeout(() => ctrl.abort(), idleTimeoutMs); };
    let out = null;
    let keepPartThisFailure = false;

    try {
      const headers = { 'User-Agent': userAgent };
      if (existingOffset > 0) headers.Range = `bytes=${existingOffset}-`;
      let res;
      try {
        res = await fetchImpl(url, { signal: ctrl.signal, headers });
      } catch (e) {
        if (signal?.aborted) throw makeAbortError();
        throw new Error(`Sin conexión con ${hostOf(url)} (${e.cause?.code || e.message})`);
      }

      if (res.status === 416 && existingOffset > 0) {
        // Rango inválido (p. ej. archivo remoto cambió): reiniciar desde 0.
        await fsp.rm(tmp, { force: true }).catch(() => {});
        existingOffset = 0;
        if (attempt < retries) continue;
        throw new HttpError(`HTTP 416 al descargar ${url}`, 416);
      }
      if (!res.ok || !res.body) throw new HttpError(`HTTP ${res.status} al descargar ${url}`, res.status);

      const isPartial = res.status === 206 && existingOffset > 0;
      let hashes;
      if (isPartial) {
        const prev = await feedExistingPartIntoHashes(tmp, algos);
        hashes = prev.hashes;
        totalReceived = prev.bytes;
        if (totalReceived > 0) { onBytes(totalReceived); deltaReported += totalReceived; }
        out = fs.createWriteStream(tmp, { flags: 'a' });
      } else {
        existingOffset = 0;
        hashes = Object.fromEntries(algos.map((a) => [a, crypto.createHash(a)]));
        out = fs.createWriteStream(tmp, { flags: 'w' });
      }

      const done = new Promise((resolve, reject) => { out.on('finish', resolve); out.on('error', reject); });
      for await (const chunk of res.body) {
        kick();
        const buf = Buffer.from(chunk);
        totalReceived += buf.length;
        for (const h of Object.values(hashes)) h.update(buf);
        if (!out.write(buf)) await new Promise((r) => out.once('drain', r));
        onBytes(buf.length);
        deltaReported += buf.length;
      }
      out.end();
      await done;

      if (expect.size != null && totalReceived !== expect.size) {
        throw new Error(`Tamaño incorrecto en ${path.basename(dest)} (${totalReceived} de ${expect.size} bytes)`);
      }
      for (const [algo, h] of Object.entries(hashes)) {
        const got = h.digest('hex');
        if (got !== String(expect[algo]).toLowerCase()) {
          throw new Error(`El archivo ${path.basename(dest)} llegó dañado (${algo} no coincide)`);
        }
      }
      await fsp.rename(tmp, dest);
      return dest;
    } catch (e) {
      if (signal?.aborted || isAbortError(e)) {
        lastErr = makeAbortError();
        keepPartThisFailure = keepPartOnAbort && resume && totalReceived > 0;
      } else if (ctrl.signal.aborted) {
        lastErr = new Error(`La descarga de ${path.basename(dest)} se quedó parada (conexión lenta o cortada)`);
        keepPartThisFailure = resume && totalReceived > 0 && !(e instanceof HttpError);
      } else {
        lastErr = e;
        // Solo conservar .part si fue corte de red, NO si falló el hash o tamaño.
        const hashOrSizeFail = /dañado|Tamaño incorrecto|no coincide/i.test(String(e?.message || ''));
        keepPartThisFailure = resume && !hashOrSizeFail && totalReceived > 0 && !(e instanceof HttpError && e.status >= 400 && e.status < 500);
      }

      if (deltaReported > 0) onBytes(-deltaReported);
      if (out && !out.closed) await new Promise((r) => { out.once('close', r); out.destroy(); });
      if (!keepPartThisFailure) await fsp.rm(tmp, { force: true }).catch(() => {});

      if (signal?.aborted || isAbortError(e)) break;
      if (e instanceof HttpError && e.status === 404 && list.length === 1) break;
      if (attempt < retries) {
        const delay = 450 * Math.pow(2, attempt) + Math.floor(Math.random() * 180);
        await sleep(delay, signal).catch((ae) => { lastErr = ae; });
        if (isAbortError(lastErr)) break;
      }
    } finally {
      clearTimeout(idle);
      if (signal) signal.removeEventListener('abort', onParentAbort);
    }
  }
  throw lastErr;
}

/** Ejecuta tareas async con un límite de concurrencia y cancelación opcional. Lanza el primer error. */
async function pool(items, limit, worker, { signal = null } = {}) {
  let i = 0; let failed = null;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && i < items.length) {
      if (signal?.aborted) { failed = failed || makeAbortError(); break; }
      const idx = i++;
      try { await worker(items[idx], idx); } catch (e) { failed = failed || e; }
    }
  });
  await Promise.all(runners);
  if (failed) throw failed;
}

module.exports = {
  setFetch, setUserAgent, request, fetchJson, postJson, postForm,
  download, pool, fileHash, fileHashes, isValid, exists, checkDiskSpace,
  HttpError, sleep, isAbortError, makeAbortError,
};
