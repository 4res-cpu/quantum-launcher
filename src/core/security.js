'use strict';
// Utilidades centrales de seguridad: firma/verificación Ed25519, redacción de secretos,
// validación de URLs externas, saneamiento de ajustes y almacenamiento seguro.
const crypto = require('crypto');
const path = require('path');

/**
 * Serializa un objeto JSON de forma determinista (claves ordenadas recursivamente)
 * excluyendo los campos `firma` y `signature` para firma/verificación Ed25519.
 */
function canonicalizeJson(value, { stripSignature = true } = {}) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item, { stripSignature: false })).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => !(stripSignature && (k === 'firma' || k === 'signature')))
    .sort();
  const pairs = keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(value[k], { stripSignature: false })}`);
  return `{${pairs.join(',')}}`;
}

/**
 * Firma un manifiesto con una clave privada Ed25519 en formato PEM.
 * Devuelve un nuevo objeto con el bloque `firma`.
 */
function signManifest(manifest, privateKeyPem, keyId = 'quantum-2026') {
  if (!manifest || typeof manifest !== 'object') throw new Error('Manifiesto inválido para firmar.');
  if (!privateKeyPem || typeof privateKeyPem !== 'string') throw new Error('Falta la clave privada Ed25519.');
  const payload = Buffer.from(canonicalizeJson(manifest), 'utf8');
  const sig = crypto.sign(null, payload, privateKeyPem);
  return {
    ...manifest,
    firma: {
      algoritmo: 'Ed25519',
      keyId: String(keyId || 'quantum-2026'),
      fecha: new Date().toISOString(),
      valor: sig.toString('base64'),
    },
  };
}

/**
 * Verifica la firma Ed25519 de un manifiesto.
 * - Si el manifiesto trae `firma.valor` (o `signature.value`), SIEMPRE se verifica (fail-closed).
 * - Si `requireSignature` es true y no hay firma, falla cerrado.
 * - Si `requireSignature` es false y no hay firma, devuelve `{ verified: false, unsigned: true }`.
 */
function verifyManifest(manifest, publicKeyPem = '', { requireSignature = false } = {}) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Manifiesto inválido: no es un objeto JSON.');
  }
  const sigObj = manifest.firma || manifest.signature || null;
  const sigB64 = sigObj ? (sigObj.valor || sigObj.value || '') : '';
  const algo = sigObj ? String(sigObj.algoritmo || sigObj.algorithm || 'Ed25519') : '';

  if (!sigB64) {
    if (requireSignature) {
      const err = new Error('Manifiesto rechazado: falta la firma criptográfica Ed25519 obligatoria.');
      err.code = 'MANIFEST_UNSIGNED';
      throw err;
    }
    return { verified: false, unsigned: true, keyId: null };
  }

  if (algo.toLowerCase() !== 'ed25519') {
    const err = new Error(`Manifiesto rechazado: algoritmo de firma no soportado (${algo}).`);
    err.code = 'MANIFEST_BAD_ALGO';
    throw err;
  }

  if (!publicKeyPem || typeof publicKeyPem !== 'string' || !publicKeyPem.trim()) {
    const err = new Error('Manifiesto rechazado: contiene una firma pero no hay clave pública Ed25519 configurada para verificarla.');
    err.code = 'MANIFEST_NO_PUBKEY';
    throw err;
  }

  let sigBuf;
  try {
    sigBuf = Buffer.from(sigB64, 'base64');
    if (sigBuf.length !== 64) throw new Error('Longitud de firma Ed25519 inválida');
  } catch {
    const err = new Error('Manifiesto rechazado: formato de firma Ed25519 inválido.');
    err.code = 'MANIFEST_BAD_SIGNATURE';
    throw err;
  }

  const payload = Buffer.from(canonicalizeJson(manifest), 'utf8');
  let ok = false;
  try {
    ok = crypto.verify(null, payload, publicKeyPem, sigBuf);
  } catch (e) {
    const err = new Error(`Manifiesto rechazado: error al verificar la firma Ed25519 (${e.message}).`);
    err.code = 'MANIFEST_VERIFY_ERROR';
    throw err;
  }
  if (!ok) {
    const err = new Error('Manifiesto rechazado: la firma criptográfica Ed25519 no coincide (posible manipulación).');
    err.code = 'MANIFEST_INVALID_SIGNATURE';
    throw err;
  }
  return { verified: true, unsigned: false, keyId: sigObj.keyId || null, fecha: sigObj.fecha || null };
}

/**
 * Redacta secretos conocidos y patrones típicos de tokens/credenciales antes de escribir logs o errores.
 */
function redactSecrets(text, knownSecrets = []) {
  if (text == null) return '';
  let out = String(text);
  for (const s of knownSecrets) {
    if (s && typeof s === 'string' && s.length >= 6) {
      out = out.split(s).join('[REDACTADO]');
    }
  }
  // Cabeceras y tokens típicos de OAuth/Xbox/Minecraft/JWT
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTADO]');
  out = out.replace(/(XBL3\.0\s+x=)[^;\s"']+;[^\s"']+/gi, '$1[REDACTADO]');
  out = out.replace(/((?:access_?token|refresh_?token|id_?token|client_?secret|authorization)["']?\s*[:=]\s*["']?)[^\s"',&}]+/gi, '$1[REDACTADO]');
  out = out.replace(/(--accessToken\s+)\S+/g, '$1[REDACTADO]');
  return out;
}

/** Permite únicamente URLs https:// válidas para abrir en el navegador externo. */
function isAllowedExternalUrl(url) {
  if (typeof url !== 'string' || !url.trim() || url.length > 2048) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !!u.hostname;
  } catch {
    return false;
  }
}

/** Comprueba que un frame IPC provenga exactamente de la carpeta renderer local. */
function isTrustedRendererUrl(frameUrl, rendererDir) {
  if (typeof frameUrl !== 'string' || !frameUrl.startsWith('file://')) return false;
  try {
    const u = new URL(frameUrl);
    let filePath = decodeURIComponent(u.pathname);
    if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(filePath)) filePath = filePath.slice(1);
    const resolved = path.resolve(filePath);
    const base = path.resolve(rendererDir);
    const cmpA = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    const cmpB = process.platform === 'win32' ? base.toLowerCase() : base;
    return cmpA.startsWith(cmpB + path.sep) && /\.(html)$/i.test(resolved);
  } catch {
    return false;
  }
}

/**
 * Crea un cifrador fail-closed respaldado por Electron safeStorage.
 * Nunca escribe credenciales en texto plano.
 */
function createSafeStorageCipher(safeStorageImpl) {
  const isAvailable = () => {
    try { return !!(safeStorageImpl && typeof safeStorageImpl.isEncryptionAvailable === 'function' && safeStorageImpl.isEncryptionAvailable()); }
    catch { return false; }
  };
  return {
    isAvailable,
    encrypt(plainText) {
      if (typeof plainText !== 'string') throw new Error('Dato inválido para cifrar.');
      if (!isAvailable()) {
        const err = new Error('El almacenamiento seguro del sistema no está disponible. Por seguridad, Quantum Launcher no guarda credenciales de Microsoft en texto plano.');
        err.code = 'SECURE_STORAGE_UNAVAILABLE';
        throw err;
      }
      return `e:${safeStorageImpl.encryptString(plainText).toString('base64')}`;
    },
    decrypt(storedValue) {
      if (typeof storedValue !== 'string' || !storedValue) {
        throw new Error('Credencial vacía o inválida.');
      }
      if (storedValue.startsWith('p:')) {
        const err = new Error('Credencial heredada en texto plano rechazada por seguridad.');
        err.code = 'LEGACY_PLAINTEXT_TOKEN';
        throw err;
      }
      if (!storedValue.startsWith('e:')) {
        const err = new Error('Formato de credencial cifrada no reconocido.');
        err.code = 'INVALID_CIPHERTEXT';
        throw err;
      }
      if (!isAvailable()) {
        const err = new Error('El almacenamiento seguro del sistema no está disponible para descifrar la sesión.');
        err.code = 'SECURE_STORAGE_UNAVAILABLE';
        throw err;
      }
      return safeStorageImpl.decryptString(Buffer.from(storedValue.slice(2), 'base64'));
    },
  };
}

/**
 * Lista blanca estricta de ajustes permitidos (sin selector de temas ni colores).
 */
function sanitizeSettingsPatch(current, patch, ramLimits, cfg = {}) {
  const base = current && typeof current === 'object' ? { ...current } : {};
  const input = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
  const allowedKeys = new Set([
    'ramMB', 'ancho', 'alto', 'pantallaCompleta', 'perfil', 'modoLigero', 'modoSeguro',
    'conectarDirecto', 'cerrarAlJugar', 'idioma', 'sonidos', 'volumen', 'animaciones',
    'minimizarABandeja', 'notificaciones', 'discordRpc',
    'consola', 'javaArgs', 'javaPath', 'idiomaJuego', 'modsOff',
    'modulos', 'canal',
  ]);

  const merged = { ...base };
  // Limpiar claves obsoletas de personalización cromática/temas e ilustraciones/intro
  delete merged.tema;
  delete merged.acento;
  delete merged.ilustracion;
  delete merged.ilusAnimada;
  delete merged.intro;

  for (const [k, v] of Object.entries(input)) {
    if (!allowedKeys.has(k)) continue;
    merged[k] = v;
  }

  const de = (v, lista, d) => (lista.includes(v) ? v : d);
  const lim = ramLimits || { min: 3072, max: 16384, recomendado: 4096 };
  const rawRam = Number(merged.ramMB);
  const snappedRam = Number.isFinite(rawRam) && rawRam > 0 ? Math.round(rawRam / 256) * 256 : lim.recomendado;
  merged.ramMB = Math.max(lim.min, Math.min(lim.max, snappedRam));
  merged.ancho = Math.max(640, Math.min(7680, Math.round(Number(merged.ancho) || 1280)));
  merged.alto = Math.max(480, Math.min(4320, Math.round(Number(merged.alto) || 720)));
  merged.idioma = de(merged.idioma, ['es', 'en', 'pt'], 'es');
  merged.perfil = de(merged.perfil, ['auto', 'bajo', 'medio', 'alto', 'ultra'], 'auto');
  merged.idiomaJuego = de(merged.idiomaJuego, ['es_es', 'es_mx', 'en_us', 'pt_br'], 'es_es');
  merged.canal = de(merged.canal, ['alpha', 'stable'], cfg.canal === 'stable' ? 'stable' : 'alpha');
  merged.volumen = Math.max(0, Math.min(100, Math.round(Number(merged.volumen) || 0)));
  merged.modoLigero = merged.modoLigero === null || merged.modoLigero === undefined ? null : !!merged.modoLigero;
  for (const k of ['sonidos', 'animaciones', 'minimizarABandeja', 'notificaciones', 'discordRpc', 'pantallaCompleta', 'cerrarAlJugar', 'conectarDirecto', 'modoSeguro', 'consola']) {
    merged[k] = !!merged[k];
  }
  merged.javaArgs = String(merged.javaArgs || '').slice(0, 1000);
  merged.javaPath = typeof merged.javaPath === 'string' ? merged.javaPath.trim().slice(0, 512) : '';
  merged.modsOff = Array.isArray(merged.modsOff)
    ? [...new Set(merged.modsOff.filter((x) => typeof x === 'string' && x.length <= 200).map((x) => path.basename(x)))].slice(0, 300)
    : [];

  const validModuleIds = new Set((cfg.modulos || []).map((m) => m.id));
  const cleanModulos = {};
  if (merged.modulos && typeof merged.modulos === 'object' && !Array.isArray(merged.modulos)) {
    for (const [mk, mv] of Object.entries(merged.modulos)) {
      if (validModuleIds.size === 0 || validModuleIds.has(mk)) {
        cleanModulos[mk] = !!mv;
      }
    }
  }
  merged.modulos = cleanModulos;
  return merged;
}

module.exports = {
  canonicalizeJson,
  signManifest,
  verifyManifest,
  redactSecrets,
  isAllowedExternalUrl,
  isTrustedRendererUrl,
  createSafeStorageCipher,
  sanitizeSettingsPatch,
};
