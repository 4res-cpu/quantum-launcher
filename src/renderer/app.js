'use strict';
/* global quantum, I18N, skinview3d, prepararCine, sincronizarCine, pintarMundo */
// Quantum Launcher 2.9.0 · Interfaz: portada con los mundos del servidor, páginas ilustradas y skin 3D.
const $ = (id) => document.getElementById(id);
const $$ = (sel, raiz = document) => [...raiz.querySelectorAll(sel)];
const estado = {
  init: null, cuentas: [], ajustes: null, jugando: false, logBuffer: [],
  contenido: undefined, noticias: [], mods: null, segMods: 'pack',
  paginaActual: 'inicio', updateLauncher: null,
};

function el(tag, attrs = {}, ...hijos) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : v);
  }
  for (const h of hijos.flat()) if (h != null) n.append(h.nodeType ? h : String(h));
  return n;
}
async function llamar(fn, ...args) {
  const r = await fn(...args);
  if (!r.ok) { const e = new Error(r.error); e.reLogin = r.reLogin; e.code = r.code; throw e; }
  return r.datos;
}

// ---------- Idioma ----------
let LANG = 'es';
const LOCALE = { es: 'es', en: 'en', pt: 'pt-BR' };
function t(k, vars = {}) {
  const v = (I18N[LANG] && I18N[LANG][k]) ?? I18N.es[k] ?? k;
  return typeof v === 'string' ? v.replace(/\{(\w+)\}/g, (_, n) => (vars[n] ?? '')) : v;
}
function traducir() {
  document.documentElement.lang = LANG;
  for (const n of $$('[data-t]')) n.textContent = t(n.dataset.t);
  for (const n of $$('[data-t-ph]')) n.placeholder = t(n.dataset.tPh);
  for (const n of $$('[data-t-aria]')) n.setAttribute('aria-label', t(n.dataset.tAria));
  for (const n of $$('[data-t-title]')) n.title = t(n.dataset.tTitle);
}
const campo = (x, k) => (x && (x[`${k}_${LANG}`] || x[k])) || '';

// ---------- Iconos a píxel (assets/gui/ico) ----------
const ICONOS = new Set(['ajustes', 'calendario', 'capturas', 'carpeta', 'casa', 'chat', 'consola', 'copiar', 'creditos', 'der', 'discord', 'escudo', 'inicio', 'insignia', 'instagram', 'izq', 'mods', 'moneda', 'normas', 'noticias', 'pase', 'pokeball', 'reloj', 'soporte', 'tienda', 'tiktok', 'v-cierra', 'v-cuadro', 'v-menos', 'web', 'x', 'youtube']);
function pintarIconos(raiz = document) {
  for (const n of $$('[data-icon]', raiz)) {
    if (n.querySelector(':scope > .ico')) continue;
    n.prepend(el('img', { class: 'ico', src: `../../assets/gui/ico/${ICONOS.has(n.dataset.icon) ? n.dataset.icon : 'normas'}.png`, alt: '' }));
  }
}

// ---------- Sonidos sintetizados ----------
let ctxAudio = null;
function sonar(tipo) {
  const a = estado.ajustes;
  if (!a || !a.sonidos || !a.volumen) return;
  try {
    ctxAudio ||= new AudioContext();
    const c = ctxAudio, ahora = c.currentTime, vol = (a.volumen / 100) * 0.14;
    const nota = (f, ini, dur, forma = 'sine', g = 1) => {
      const o = c.createOscillator(), v = c.createGain();
      o.type = forma; o.frequency.value = f;
      v.gain.setValueAtTime(0, ahora + ini);
      v.gain.linearRampToValueAtTime(vol * g, ahora + ini + 0.01);
      v.gain.exponentialRampToValueAtTime(0.0001, ahora + ini + dur);
      o.connect(v).connect(c.destination);
      o.start(ahora + ini); o.stop(ahora + ini + dur + 0.04);
    };
    if (tipo === 'clic') nota(880, 0, 0.06, 'triangle', 0.5);
    if (tipo === 'pagina') { nota(523, 0, 0.1, 'sine', 0.4); nota(784, 0.03, 0.12, 'sine', 0.3); }
    if (tipo === 'jugar') { [523, 659, 784, 1047].forEach((f, i) => nota(f, i * 0.06, 0.42, 'sine', 0.6)); }
    if (tipo === 'ok') { nota(660, 0, 0.1, 'sine', 0.5); nota(990, 0.07, 0.15, 'sine', 0.4); }
    if (tipo === 'error') { nota(220, 0, 0.2, 'triangle', 0.6); nota(185, 0.1, 0.25, 'triangle', 0.5); }
  } catch { /* sin audio */ }
}

// ---------- Avisos ----------
function aviso(texto, boton) {
  const a = $('aviso');
  a.replaceChildren(el('span', {}, texto));
  if (boton) a.append(el('button', { type: 'button', onclick: () => { a.classList.add('oculto'); boton.accion(); } }, boton.texto));
  a.append(el('button', { type: 'button', 'aria-label': t('cerrar'), onclick: () => a.classList.add('oculto') }, '✕'));
  a.classList.remove('oculto');
  clearTimeout(aviso.tm);
  if (!boton) aviso.tm = setTimeout(() => a.classList.add('oculto'), 5500);
}

const mb = (n) => (n >= 1024 ? `${(n / 1024).toFixed(n % 1024 ? 1 : 0)} GB` : `${n} MB`);
const bytes = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);
function duracion(ms) {
  const m = Math.floor(ms / 60000), h = Math.floor(m / 60);
  return h ? t('horas', { h, m: m % 60 }) : t('min', { m });
}
function faltaPara(ms) {
  const d = Math.floor(ms / 86400000), h = Math.floor((ms % 86400000) / 3600000), m = Math.floor((ms % 3600000) / 60000);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
const fechaCorta = (d, op = { day: 'numeric', month: 'short' }) => new Intl.DateTimeFormat(LOCALE[LANG], op).format(d);

// ---------- Navegación ----------
function irA(pagina) {
  estado.paginaActual = pagina;
  cerrarPopovers();
  for (const b of $$('.nav-pill[data-pagina]')) b.classList.toggle('activo', b.dataset.pagina === pagina);
  for (const s of $$('.pagina')) s.classList.toggle('activa', s.dataset.pagina === pagina);
  sonar('pagina');
  if (pagina === 'noticias') $('punto-noticias').classList.add('oculto');
  if (pagina === 'capturas') cargarCapturas();
  if (pagina === 'mods') cargarMods();
  if (pagina === 'creditos') cargarCreditos();
  document.documentElement.dataset.pagina = pagina;
  sincronizarPausa3D();
}

function aplicarApariencia() {
  const a = estado.ajustes, r = document.documentElement;
  r.removeAttribute('data-tema');
  r.removeAttribute('data-acento');
  r.dataset.anim = a.animaciones ? 'si' : 'no';
  sincronizarCine();
}
async function guardar(cambios) {
  estado.ajustes = await llamar(quantum.guardarAjustes, cambios);
  aplicarApariencia();
  return estado.ajustes;
}

// ---------- Skin 3D (Dashboard + Modal con pausa automática de GPU) ----------
const fondoDe = (n, url) => { n.style.backgroundImage = `url("${url}")`; return n; };
const skin3d = { visor: null, dashVisor: null, datos: null, anim: 'caminar', modelo: 'classic', clave: null };

function sincronizarPausa3D() {
  const ocultarDash = document.hidden || estado.jugando || estado.paginaActual !== 'inicio' || $('dlg-cuentas').open;
  if (skin3d.dashVisor) skin3d.dashVisor.renderPaused = ocultarDash;
  if (skin3d.visor) skin3d.visor.renderPaused = document.hidden || !$('dlg-cuentas').open;
  sincronizarCine();
}

function crearVisorDash() {
  if (skin3d.dashVisor || !window.skinview3d || !$('dash-skin-3d')) return skin3d.dashVisor;
  try {
    const v = new skinview3d.SkinViewer({ canvas: $('dash-skin-3d'), width: 240, height: 300 });
    v.fov = 34; v.zoom = 0.94; v.autoRotate = true; v.autoRotateSpeed = 0.45;
    v.globalLight.intensity = 2.6; v.cameraLight.intensity = 0.7;
    v.controls.enableZoom = false;
    v.animation = new skinview3d.IdleAnimation();
    v.animation.speed = 0.7;
    $('dash-skin-3d').addEventListener('pointerdown', () => { v.autoRotate = false; });
    skin3d.dashVisor = v;
    sincronizarPausa3D();
    return v;
  } catch { return null; }
}

function visorSkin() {
  if (skin3d.visor || !window.skinview3d) return skin3d.visor;
  try {
    const v = new skinview3d.SkinViewer({ canvas: $('skin-3d'), width: 240, height: 320 });
    v.fov = 40; v.zoom = 0.86; v.autoRotate = true; v.autoRotateSpeed = 0.6;
    v.globalLight.intensity = 2.6; v.cameraLight.intensity = 0.7;
    v.controls.enableZoom = false;
    $('skin-3d').addEventListener('pointerdown', () => { v.autoRotate = false; });
    skin3d.visor = v;
    ponerAnimSkin(skin3d.anim);
    return v;
  } catch { return null; }
}

function aplicarSkinEnVisor(v, d, backMode = 'cape') {
  if (!v) return;
  if (d && d.skin) v.loadSkin(d.skin, { model: d.modelo === 'slim' ? 'slim' : d.modelo === 'auto' ? 'auto-detect' : 'default' });
  else v.loadSkin(null);
  const activa = d && (d.capas || []).find((c) => c.activa);
  if (activa && activa.img) v.loadCape(activa.img, { backEquipment: backMode });
  else v.loadCape(null);
}

function ponerAnimSkin(a) {
  skin3d.anim = a;
  const v = skin3d.visor; if (!v) return;
  const S = skinview3d;
  v.animation = a === 'quieto' ? new S.IdleAnimation() : a === 'correr' ? new S.RunningAnimation() : a === 'volar' ? new S.FlyingAnimation() : new S.WalkingAnimation();
  if (v.animation) v.animation.speed = a === 'correr' ? 0.7 : 0.8;
  const capa = skin3d.datos && (skin3d.datos.capas || []).find((c) => c.activa);
  if (capa && capa.img) v.loadCape(capa.img, { backEquipment: a === 'volar' ? 'elytra' : 'cape' });
  for (const b of $$('#skin-anim button')) b.setAttribute('aria-pressed', String(b.dataset.v === a));
}

function pintarSkin(d) {
  skin3d.datos = d;
  aplicarSkinEnVisor(crearVisorDash(), d, 'cape');
  if ($('dlg-cuentas').open) aplicarSkinEnVisor(visorSkin(), d, skin3d.anim === 'volar' ? 'elytra' : 'cape');
  const caja = $('capas');
  const capas = (d && d.capas) || [];
  if (!d || !d.premium) { caja.replaceChildren(); return; }
  if (!capas.length) { caja.replaceChildren(el('small', {}, t('sinCapas'))); return; }
  const activa = capas.find((c) => c.activa);
  const boton = (c) => el('button', {
    type: 'button', class: 'capa', 'aria-pressed': String(c ? c.activa : !activa), title: c ? c.nombre : t('sinCapa'),
    onclick: () => cambiarCapa(c ? c.id : null),
  }, c && c.img ? fondoDe(el('span', { class: 'capa-img' }), c.img) : el('span', { class: 'capa-img nada' }, '∅'), el('small', {}, c ? c.nombre : t('sinCapa')));
  caja.replaceChildren(el('b', {}, t('capas')), el('div', { class: 'capas-lista' }, boton(null), ...capas.map(boton)));
}

async function cargarSkin(forzar = false) {
  const activa = estado.cuentas.find((c) => c.activa);
  const clave = activa ? activa.id : null;
  if (!forzar && clave === skin3d.clave && skin3d.datos) { pintarSkin(skin3d.datos); return; }
  skin3d.clave = clave;
  if (!activa) { pintarSkin(null); return; }
  if ($('skin-cargando')) $('skin-cargando').classList.add('on');
  try { pintarSkin(await llamar(quantum.skin)); } catch { pintarSkin(null); }
  finally { if ($('skin-cargando')) $('skin-cargando').classList.remove('on'); }
}

async function cambiarCapa(id) {
  $('skin-cargando').classList.add('on');
  try { pintarSkin(await llamar(quantum.ponerCapa, id)); sonar('ok'); }
  catch (e) { aviso(e.message); }
  finally { $('skin-cargando').classList.remove('on'); }
}

// ---------- Acceso a la Alpha ----------
const faltaAcceso = () => !!estado.acceso?.exigido && !estado.acceso.unido;
function abrirAcceso(mensaje = '') {
  for (const d of $$('dialog[open]')) d.close();
  $('acceso-error').textContent = mensaje;
  $('dlg-acceso').showModal();
  $('acceso-codigo').focus();
}
function aplicarAcceso(r) {
  estado.acceso = r.acceso; estado.cuentas = r.cuentas; skin3d.clave = null;
  pintarCuentas();
}
function pintarAcceso() {
  const a = estado.acceso || {}, atado = !!(a.exigido && a.unido);
  // Con acceso, el nick ya está elegido: no se ofrece escribir otro.
  $('form-offline').hidden = $('cuentas-o').hidden = atado;
  $('cuentas-acceso').hidden = !atado;
  $('cuentas-acceso').textContent = atado ? t('accesoAtado', { n: a.nick }) : '';
  const btnOff = $('btn-offline-acceso');
  if (btnOff) {
    const tieneCuenta = estado.cuentas.some((c) => c.nombre === a.nick);
    btnOff.hidden = !(atado && !tieneCuenta);
    btnOff.textContent = atado ? `Usar ${a.nick} (no premium)` : '';
  }
  $('aj-acceso').hidden = $('btn-acceso').hidden = !a.exigido;
  $('aj-acceso-nick').textContent = a.unido ? a.nick : t('accesoFalta');
  $('btn-acceso').textContent = a.unido ? t('accesoQuitar') : t('accesoPoner');
}
function configurarAcceso() {
  const campoCodigo = $('acceso-codigo');
  campoCodigo.addEventListener('input', () => { $('acceso-error').textContent = ''; });
  // Se puede pegar el mensaje entero del bot: se queda solo con el código.
  campoCodigo.addEventListener('paste', (ev) => {
    const m = /QN-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/i.exec(ev.clipboardData.getData('text'));
    if (m) { ev.preventDefault(); campoCodigo.value = m[0].toUpperCase(); $('acceso-error').textContent = ''; }
  });
  $('form-acceso').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const b = $('acceso-entrar'); if (b.disabled) return;
    b.disabled = true; $('acceso-error').textContent = '';
    try {
      aplicarAcceso(await llamar(quantum.canjearAcceso, campoCodigo.value));
      campoCodigo.value = ''; $('dlg-acceso').close(); sonar('ok'); aviso(t('accesoListo', { n: estado.acceso.nick }));
    } catch (e) { $('acceso-error').textContent = e.message; sonar('error'); }
    finally { b.disabled = false; }
  });
  $('acceso-discord').addEventListener('click', () => llamar(quantum.abrirEnlace, estado.init.evento.discord));
  $('btn-acceso').addEventListener('click', async () => {
    if (!estado.acceso.unido) { abrirAcceso(); return; }
    if (!confirm(t('accesoQuitarConfirma'))) return;
    try { aplicarAcceso(await llamar(quantum.salirAcceso)); } catch (e) { aviso(e.message); }
  });
}

// ---------- Cuentas ----------
function cara(c, nodo) {
  nodo.style.backgroundImage = '';
  if (!c) { nodo.textContent = '+'; return; }
  nodo.textContent = c.nombre.charAt(0).toUpperCase();
  const url = `https://mc-heads.net/avatar/${encodeURIComponent(c.tipo === 'microsoft' ? c.uuid : c.nombre)}/96`;
  const img = new Image();
  img.onload = () => { nodo.textContent = ''; nodo.style.backgroundImage = `url("${url}")`; };
  img.src = url;
}
function pintarCuentas() {
  pintarAcceso();
  const activa = estado.cuentas.find((c) => c.activa);
  const nom = activa ? activa.nombre : t('anadirCuenta');
  const tip = activa ? (activa.tipo === 'microsoft' ? t('premium') : t('noPremium')) : t('premiumONo');
  $('cuenta-nombre').textContent = nom;
  if ($('dash-cuenta-nombre')) $('dash-cuenta-nombre').textContent = nom;
  if ($('dash-cuenta-tipo')) $('dash-cuenta-tipo').textContent = tip;
  cara(activa, $('cara'));
  if ($('aj-cuenta-activa')) $('aj-cuenta-activa').textContent = activa ? activa.nombre : '—';
  if ($('aj-cuenta-tipo')) $('aj-cuenta-tipo').textContent = activa ? tip : '—';
  if ($('aj-safe-storage') && estado.init?.seguridad) {
    $('aj-safe-storage').textContent = estado.init.seguridad.almacenamientoSeguro ? t('seguroActivo') : t('seguroNoDisp');
  }
  $('skin-nota').textContent = activa ? (activa.tipo === 'microsoft' ? t('skinPremium') : t('skinNoPremium')) : '';
  $('skin-subir').hidden = !activa || activa.tipo !== 'microsoft';
  cargarSkin();
  const ajena = (c) => !!(estado.acceso?.exigido && estado.acceso.unido && c.nombre !== estado.acceso.nick);
  const ul = $('lista-cuentas');
  ul.replaceChildren();
  if (!estado.cuentas.length) ul.append(el('li', { class: 'vacio' }, t('anadeCuenta')));
  for (const c of estado.cuentas) {
    const caraNodo = el('span', { class: 'cara', 'aria-hidden': 'true' });
    cara(c, caraNodo);
    ul.append(el('li', { class: c.activa ? 'activa' : '' }, caraNodo,
      el('span', { class: 'datos' }, el('b', {}, c.nombre), el('span', {}, c.tipo === 'microsoft' ? t('premium') : t('noPremium'))),
      el('button', { type: 'button', disabled: c.activa || ajena(c), title: ajena(c) ? t('accesoAtado', { n: estado.acceso.nick }) : null, onclick: () => usarCuenta(c.id) }, c.activa ? t('enUso') : t('usar')),
      el('button', { type: 'button', onclick: () => quitarCuenta(c) }, t('quitar'))));
  }
}
function abrirModalCuentas() {
  sonar('clic');
  if ($('ms-error')) $('ms-error').textContent = '';
  if ($('offline-error')) $('offline-error').textContent = '';
  $('dlg-cuentas').showModal();
  sincronizarPausa3D();
  cargarSkin();
}
async function usarCuenta(id) { estado.cuentas = await llamar(quantum.seleccionarCuenta, id); skin3d.clave = null; pintarCuentas(); sonar('ok'); }
async function quitarCuenta(c) {
  if (!confirm(t('quitarConfirma', { n: c.nombre }))) return;
  estado.cuentas = await llamar(quantum.eliminarCuenta, c.id);
  skin3d.clave = null;
  pintarCuentas();
}
function configurarCuentas() {
  $('cuenta').addEventListener('click', abrirModalCuentas);
  if ($('btn-dash-cuentas')) $('btn-dash-cuentas').addEventListener('click', abrirModalCuentas);
  $('dlg-cuentas').addEventListener('close', () => {
    sincronizarPausa3D();
    aplicarSkinEnVisor(crearVisorDash(), skin3d.datos, 'cape');
  });
  chips('skin-anim', skin3d.anim, (v) => ponerAnimSkin(v));
  chips('skin-modelo', skin3d.modelo, (v) => { skin3d.modelo = v; });
  $('btn-skin').addEventListener('click', async () => {
    $('skin-cargando').classList.add('on');
    try { const d = await llamar(quantum.subirSkin, skin3d.modelo); if (d) { pintarSkin(d); aviso(t('skinSubida')); sonar('ok'); } }
    catch (e) { aviso(e.message); }
    finally { $('skin-cargando').classList.remove('on'); }
  });
  const btnOff = $('btn-offline-acceso');
  if (btnOff) {
    btnOff.addEventListener('click', async () => {
      if (!estado.acceso?.nick) return;
      btnOff.disabled = true;
      try {
        estado.cuentas = await llamar(quantum.cuentaOffline, estado.acceso.nick);
        skin3d.clave = null;
        if ($('ms-error')) $('ms-error').textContent = '';
        pintarCuentas();
        $('dlg-cuentas').close();
        sonar('ok');
      } catch (e) {
        aviso(e.message);
        sonar('error');
      } finally {
        btnOff.disabled = false;
      }
    });
  }
  $('btn-ms').addEventListener('click', async () => {
    const b = $('btn-ms'); b.disabled = true;
    const msErr = $('ms-error') || $('offline-error');
    if (msErr) msErr.textContent = '';
    try { estado.cuentas = await llamar(quantum.cuentaMicrosoft); skin3d.clave = null; pintarCuentas(); $('dlg-cuentas').close(); sonar('ok'); }
    catch (e) { if (msErr) msErr.textContent = e.message; sonar('error'); }
    finally { b.disabled = false; $('ms-codigo').hidden = true; }
  });
  let codigoMs = null;
  quantum.on('cuentas:codigo', (d) => {
    codigoMs = d; $('ms-codigo').hidden = !d;
    if (d) { $('ms-num').textContent = d.codigo; $('ms-estado').textContent = t('esperando'); }
  });
  $('ms-abrir').addEventListener('click', () => { if (codigoMs) quantum.abrirEnlace(`https://www.microsoft.com/link?otc=${encodeURIComponent(codigoMs.codigo)}`); });
  $('ms-copiar').addEventListener('click', async () => { if (!codigoMs) return; try { await navigator.clipboard.writeText(codigoMs.codigo); $('ms-estado').textContent = t('codigoCopiado'); } catch { /* */ } });
  $('ms-cancelar').addEventListener('click', () => quantum.cancelarMicrosoft());
  const input = $('nombre-offline');
  input.addEventListener('input', () => { input.value = input.value.replace(/[^A-Za-z0-9_]/g, ''); $('offline-error').textContent = ''; });
  $('form-offline').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try { estado.cuentas = await llamar(quantum.cuentaOffline, input.value); input.value = ''; skin3d.clave = null; pintarCuentas(); $('dlg-cuentas').close(); sonar('ok'); }
    catch (e) { $('offline-error').textContent = e.message; sonar('error'); }
  });
}

// ---------- Ajustes ----------
function chips(id, valor, alCambiar) {
  const caja = $(id);
  const marcar = (v) => { for (const b of $$('button', caja)) b.setAttribute('aria-pressed', String(b.dataset.v === v)); };
  marcar(valor);
  caja.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]'); if (!b) return;
    marcar(b.dataset.v); sonar('clic'); alCambiar(b.dataset.v);
  });
}
function interruptor(id, valor, alCambiar) {
  const i = $(id); if (!i) return;
  i.checked = !!valor;
  i.addEventListener('change', () => { sonar('clic'); alCambiar(i.checked); });
}
function configurarAjustes() {
  const { ram, hw, perfilAuto } = estado.init;
  const a = estado.ajustes;
  chips('op-idioma', a.idioma, async (v) => { await guardar({ idioma: v }); LANG = v; traducir(); repintarTodo(); });
  interruptor('op-bandeja', a.minimizarABandeja !== false, (v) => guardar({ minimizarABandeja: v }));
  interruptor('op-notificaciones', a.notificaciones !== false, (v) => guardar({ notificaciones: v }));
  interruptor('op-discord-rpc', a.discordRpc !== false, (v) => guardar({ discordRpc: v }));
  interruptor('op-animaciones', a.animaciones, (v) => guardar({ animaciones: v }));
  interruptor('op-sonidos', a.sonidos, (v) => guardar({ sonidos: v }).then(() => sonar('ok')));
  const vol = $('op-volumen'); vol.value = a.volumen; $('op-volumen-v').textContent = `${a.volumen}%`;
  vol.addEventListener('input', () => { $('op-volumen-v').textContent = `${vol.value}%`; });
  vol.addEventListener('change', () => guardar({ volumen: Number(vol.value) }).then(() => sonar('clic')));
  if ($('btn-check-update')) {
    $('btn-check-update').addEventListener('click', async () => {
      try {
        const u = await llamar(quantum.comprobarActualizacionAhora);
        if (u.launcherNuevo) aviso(t('launcherNuevo', { v: u.launcherVersion }), { texto: t('descargar'), accion: () => llamar(quantum.abrirEnlace, u.launcherDescarga) });
        else if (u.hayNueva) aviso(t('packNuevo', { v: u.disponible }));
        else aviso(t('sinActNueva'));
      } catch (e) { aviso(e.message); }
    });
  }
  if ($('btn-salir-total')) $('btn-salir-total').addEventListener('click', () => llamar(quantum.salirApp));
  if ($('btn-gestionar-cuentas')) $('btn-gestionar-cuentas').addEventListener('click', abrirModalCuentas);

  // Juego
  const res = $('op-res'), an = $('op-ancho'), al = $('op-alto');
  an.value = a.ancho; al.value = a.alto;
  const marcarRes = () => { const k = `${an.value}x${al.value}`; res.value = [...res.options].some((o) => o.value === k) ? k : 'x'; };
  marcarRes();
  res.addEventListener('change', () => { if (res.value !== 'x') { const [w, h] = res.value.split('x'); an.value = w; al.value = h; guardar({ ancho: Number(w), alto: Number(h) }); } });
  for (const i of [an, al]) i.addEventListener('change', () => { marcarRes(); guardar({ ancho: Number(an.value), alto: Number(al.value) }); });
  interruptor('op-completa', a.pantallaCompleta, (v) => guardar({ pantallaCompleta: v }));
  interruptor('op-ocultar', a.cerrarAlJugar, (v) => guardar({ cerrarAlJugar: v }));
  interruptor('op-directo', a.conectarDirecto !== false, (v) => guardar({ conectarDirecto: v }));
  interruptor('op-consola', a.consola, (v) => guardar({ consola: v }));
  $('btn-consola').addEventListener('click', () => { sonar('clic'); llamar(quantum.abrirConsola); });
  $('op-idioma-juego').value = a.idiomaJuego || 'es_es';
  $('op-idioma-juego').addEventListener('change', () => guardar({ idiomaJuego: $('op-idioma-juego').value }));

  // Memoria
  const r = $('op-ram'); r.min = ram.min; r.max = ram.max; r.value = a.ramMB;
  const pintarRam = () => {
    $('op-ram-v').textContent = mb(Number(r.value));
    $('ram-ayuda').textContent = t('ramAyuda', { r: mb(ram.recomendado), t: mb(hw.ramMB) }) + (ram.poca ? t('ramPoca') : '');
    r.style.background = `linear-gradient(90deg, #1f7f78 ${((r.value - ram.min) / (ram.max - ram.min || 1)) * 100}%, #0b0d12 0)`;
  };
  $('ram-escala').replaceChildren(el('span', {}, mb(ram.min)), el('span', {}, mb(ram.max)));
  pintarRam(); r.addEventListener('input', pintarRam); r.addEventListener('change', () => guardar({ ramMB: Number(r.value) }));

  // Rendimiento
  $('pc-info').textContent = `${hw.cpu} · ${hw.gpu} · ${mb(hw.ramMB)}`;
  $('perfil-auto').textContent = t(perfilAuto);
  chips('op-perfil', a.perfil || 'auto', (v) => guardar({ perfil: v }));
  $('btn-optimizar').addEventListener('click', async () => {
    try { await llamar(quantum.aplicarPerfil, estado.ajustes.perfil || 'auto'); aviso(t('calidadAplicada')); sonar('ok'); } catch (e) { aviso(e.message); }
  });
  interruptor('op-ligero', a.modoLigero ?? perfilAuto === 'bajo', (v) => guardar({ modoLigero: v }));
  $('btn-teclas').addEventListener('click', async () => {
    if (estado.jugando) { aviso(t('controlesCerrar')); return; }
    try { aviso((await llamar(quantum.restablecerTeclas)) ? t('controlesOk') : t('controlesPrimero')); sonar('ok'); } catch (e) { aviso(e.message); sonar('error'); }
  });
  interruptor('op-seguro', a.modoSeguro, (v) => guardar({ modoSeguro: v }));
  pintarModulos();
  prepararEdicion();

  // Java
  $('op-java').value = a.javaArgs || '';
  $('op-java').addEventListener('change', () => guardar({ javaArgs: $('op-java').value.trim() }));
  if ($('btn-java-elegir')) {
    $('btn-java-elegir').addEventListener('click', async () => {
      try {
        const info = await llamar(quantum.seleccionarJava);
        if (info) { pintarJavaDiag(info); aviso(`Java ${info.version} configurado.`); sonar('ok'); }
      } catch (e) { aviso(e.message); sonar('error'); }
    });
  }
  if ($('btn-java-auto')) {
    $('btn-java-auto').addEventListener('click', async () => {
      await guardar({ javaPath: '' });
      try { pintarJavaDiag(await llamar(quantum.detectarJava)); sonar('ok'); } catch { /* */ }
    });
  }

  // Instalación y diagnóstico
  $('ruta-datos').textContent = estado.init.rutas.datos;
  $('ruta-juego').textContent = estado.init.rutas.juego;
  $('btn-carpeta-datos').addEventListener('click', () => llamar(quantum.abrirCarpeta, 'datos'));
  $('btn-carpeta-juego').addEventListener('click', () => llamar(quantum.abrirCarpeta, 'juego'));
  if ($('btn-cambiar-ruta')) {
    $('btn-cambiar-ruta').addEventListener('click', async () => {
      try {
        const rr = await llamar(quantum.cambiarRutaInstalacion);
        if (rr) {
          estado.init.rutas = rr;
          $('ruta-datos').textContent = rr.datos;
          $('ruta-juego').textContent = rr.juego;
          cargarDiagnostico();
          aviso(`Ruta actualizada: ${rr.datos}`);
          sonar('ok');
        }
      } catch (e) { aviso(e.message); sonar('error'); }
    });
  }
  if ($('btn-rollback')) {
    $('btn-rollback').addEventListener('click', async () => {
      const v = $('btn-rollback').dataset.version;
      if (!v || !confirm(t('rollbackConfirma', { v }))) return;
      try {
        const rr = await llamar(quantum.rollbackModpack);
        estado.init.instalado = rr.packVersion;
        pintarAcerca(rr.packVersion);
        cargarDiagnostico();
        aviso(t('rollbackOk', { v: rr.packVersion }));
        sonar('ok');
      } catch (e) { aviso(e.message); sonar('error'); }
    });
  }
  if ($('btn-diag-refresh')) $('btn-diag-refresh').addEventListener('click', () => { sonar('clic'); cargarDiagnostico(); });
  $('btn-reparar').addEventListener('click', () => { irA('inicio'); jugar(true); });
  if ($('btn-cancelar-descarga')) {
    $('btn-cancelar-descarga').addEventListener('click', async () => {
      $('btn-cancelar-descarga').disabled = true;
      $('prog-etapa').textContent = t('cancelando');
      await llamar(quantum.cancelarDescarga).catch(() => {});
    });
  }

  const tabs = $$('.ajustes-tabs [data-tab]');
  for (const b of tabs) {
    b.addEventListener('click', () => {
      sonar('clic');
      for (const o of tabs) o.setAttribute('aria-selected', String(o === b));
      for (const s of $$('.ajustes-cuerpo [data-panel]')) s.hidden = s.dataset.panel !== b.dataset.tab;
      if (b.dataset.tab === 'java' || b.dataset.tab === 'instalacion') cargarDiagnostico();
    });
  }
  $('btn-modulos').addEventListener('click', () => { irA('ajustes'); $$('.ajustes-tabs [data-tab="modulos"]')[0].click(); });
}

function pintarEdicion() {
  const plus = !!((estado.ajustes.modulos || {}).plus);
  for (const b of $$('#edicion button')) b.setAttribute('aria-checked', String((b.dataset.ed === 'plus') === plus));
}
function prepararEdicion() {
  for (const b of $$('#edicion button')) b.addEventListener('click', () => {
    if (estado.jugando) return;
    sonar('clic');
    guardar({ modulos: { ...(estado.ajustes.modulos || {}), plus: b.dataset.ed === 'plus' } }).then(() => {
      pintarEdicion(); pintarModulos();
      aviso(b.dataset.ed === 'plus' ? 'Edición Plus: se aplica al pulsar Jugar.' : 'Edición Normal: se aplica al pulsar Jugar.');
    });
  });
  pintarEdicion();
}
function pintarModulos() {
  pintarEdicion();
  const a = estado.ajustes;
  const lista = estado.init.evento.modulos || [];
  const elegido = (m) => (a.modulos || {})[m.id] ?? m.defecto;
  const porId = new Map(lista.map((m) => [m.id, m]));
  const bloqueado = (m) => m.requiere && porId.has(m.requiere) && !elegido(porId.get(m.requiere));
  const cambiar = (m, v) => { sonar('clic'); guardar({ modulos: { ...(estado.ajustes.modulos || {}), [m.id]: v } }).then(pintarModulos); };
  const extras = lista.filter((m) => m.grupo !== 'optimizacion' && m.grupo !== 'plus');
  const optim = lista.filter((m) => m.grupo === 'optimizacion');
  $('modulos').replaceChildren(...extras.map((m) => {
    const inp = el('input', { type: 'checkbox', disabled: bloqueado(m) }); inp.checked = elegido(m) && !bloqueado(m);
    inp.addEventListener('change', () => cambiar(m, inp.checked));
    return el('label', { class: `interruptor${bloqueado(m) ? ' bloqueado' : ''}` }, inp, el('span', { class: 'sw' }), el('span', {}, el('b', {}, m.nombre), el('small', {}, bloqueado(m) ? t('necesita', { m: porId.get(m.requiere).nombre }) : (m.desc || ''))));
  }));
  $('mod-cuenta').textContent = extras.length ? t('activos', { a: extras.filter((m) => elegido(m) && !bloqueado(m)).length, n: extras.length }) : '';
  $('optim').replaceChildren(...optim.map((m) => {
    const on = elegido(m) && !bloqueado(m);
    return el('button', { type: 'button', class: `optim-card${on ? ' on' : ''}`, 'aria-pressed': String(on), disabled: bloqueado(m), onclick: () => cambiar(m, !on) },
      el('span', { class: 'optim-cab' }, el('b', {}, m.nombre), m.efecto ? el('em', {}, m.efecto) : null),
      el('small', {}, bloqueado(m) ? t('necesita', { m: porId.get(m.requiere).nombre }) : (m.desc || '')),
      el('span', { class: 'optim-estado' }, on ? t('activado') : t('desactivado')));
  }));
}

// ---------- Menú rápido & popovers ----------
function cerrarPopovers() {
  $('pop-acciones')?.classList.add('oculto');
  $('pop-comunidad')?.classList.add('oculto');
  if ($('btn-acciones-rapidas')) $('btn-acciones-rapidas').setAttribute('aria-expanded', 'false');
}
function configurarAccionesRapidas() {
  const btn = $('btn-acciones-rapidas');
  const pop = $('pop-acciones');
  if (!btn || !pop) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    sonar('clic');
    const open = pop.classList.contains('oculto');
    cerrarPopovers();
    if (!open) return;
    const rect = btn.getBoundingClientRect();
    pop.classList.remove('oculto');
    pop.style.left = `${rect.right + 14}px`;
    pop.style.top = `${Math.max(44, Math.min(rect.bottom, innerHeight - 8) - pop.offsetHeight)}px`;
    btn.setAttribute('aria-expanded', 'true');
  });
  $('qa-reparar').addEventListener('click', () => { cerrarPopovers(); jugar(true); });
  $('qa-consola').addEventListener('click', () => { cerrarPopovers(); llamar(quantum.abrirConsola); });
  $('qa-carpeta').addEventListener('click', () => { cerrarPopovers(); llamar(quantum.abrirCarpeta, 'juego'); });
  $('qa-informe').addEventListener('click', () => { cerrarPopovers(); abrirRegistro(); });
  $('qa-soporte').addEventListener('click', () => { cerrarPopovers(); $('dlg-soporte').showModal(); });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#pop-acciones') && !e.target.closest('#btn-acciones-rapidas') && !e.target.closest('#pop-comunidad')) {
      cerrarPopovers();
    }
  });
}

// ---------- Comunidad, Acerca y Sistema ----------
const REDES = ['web', 'tienda', 'discord', 'youtube', 'tiktok', 'instagram', 'x'];
function redesConfiguradas() {
  const e = { ...(estado.init.enlaces || {}), ...((estado.contenido && estado.contenido.enlaces) || {}) };
  if (!e.discord) e.discord = estado.init.evento.discord;
  return REDES.filter((k) => typeof e[k] === 'string' && /^https:\/\//.test(e[k])).map((k) => ({ k, url: e[k] }));
}
const nombreRed = (k) => ({ discord: 'Discord', web: t('web'), tienda: t('tienda'), youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram', x: 'X' }[k]);
function pintarComunidad() {
  const redes = redesConfiguradas();
  const boton = (r) => { const b = el('button', { type: 'button', class: 'btn', onclick: () => llamar(quantum.abrirEnlace, r.url) }, nombreRed(r.k)); b.dataset.icon = r.k; return b; };
  $('redes-acerca').replaceChildren(...redes.map(boton));
  pintarIconos($('redes-acerca'));
  const dash = $('dash-links-wrap');
  if (dash) {
    dash.replaceChildren(...redes.slice(0, 7).map((r) => {
      const b = el('button', { type: 'button', title: nombreRed(r.k), 'aria-label': nombreRed(r.k), onclick: () => llamar(quantum.abrirEnlace, r.url) });
      b.dataset.icon = r.k;
      return b;
    }));
    pintarIconos(dash);
  }
}
function pintarAcerca(pack) {
  const i = estado.init;
  const mc = i.evento?.minecraft || '1.21.1';
  const loader = i.evento?.fabricLoader || '0.20.1';
  $('acerca-version').textContent = `${t('lanzador', { v: i.version })}${i.portable ? ' (portable)' : ''} · ${t('pack', { v: pack || '-' })} · Minecraft ${mc}`;
  if ($('version-badge')) $('version-badge').textContent = i.version;
  if ($('srv-loader')) $('srv-loader').textContent = `Minecraft ${mc} · Fabric ${loader}`;
  $('legal').textContent = campo(i.legal, 'aviso');
}

// ---------- Registro y Soporte ----------
function abrirRegistro(resumen) {
  const res = $('error-resumen');
  if (resumen) { res.textContent = resumen; res.classList.remove('oculto'); } else res.classList.add('oculto');
  $('registro').textContent = estado.logBuffer.join('\n');
  $('dlg-registro').showModal();
  $('registro').scrollTop = $('registro').scrollHeight;
}
function configurarRegistro() {
  $('btn-registro').addEventListener('click', () => abrirRegistro());
  $('btn-copiar').addEventListener('click', () => navigator.clipboard.writeText($('registro').textContent));
  $('btn-guardar-reg').addEventListener('click', () => llamar(quantum.guardarRegistro, $('registro').textContent));
  quantum.on('log', (l) => { estado.logBuffer.push(l); if (estado.logBuffer.length > 3000) estado.logBuffer.splice(0, 500); });
}
function configurarSoporte() {
  $('btn-soporte').addEventListener('click', () => { sonar('clic'); $('dlg-soporte').showModal(); });
  $('sop-informe').addEventListener('click', async () => {
    const texto = (await llamar(quantum.registro).catch(() => '')) || estado.logBuffer.join('\n');
    llamar(quantum.guardarRegistro, texto);
  });
  $('sop-discord').addEventListener('click', () => llamar(quantum.abrirEnlace, (estado.contenido && estado.contenido.enlaces && estado.contenido.enlaces.discord) || estado.init.evento.discord));
}

// ---------- Diagnóstico, Progreso y Jugar ----------
function pintarJavaDiag(j) {
  if (!$('java-estado')) return;
  if (!j) { $('java-estado').textContent = '—'; return; }
  $('java-estado').textContent = j.listo ? `Listo · Java ${j.version}` : (j.error || 'Pendiente de descarga');
  $('java-origen').textContent = j.origen || '—';
  $('java-ruta').textContent = j.path || 'Automático (se descarga al jugar)';
  if ($('dash-java-summary')) $('dash-java-summary').textContent = j.listo ? `Java ${j.version} (${j.origen}) listo` : 'Java 21 se descargará al jugar';
}
async function cargarDiagnostico() {
  try {
    const d = await llamar(quantum.estadoDiagnostico);
    pintarJavaDiag(d.java);
    if ($('diag-espacio')) $('diag-espacio').textContent = d.espacioLibreMB != null ? mb(d.espacioLibreMB) : '—';
    if ($('diag-firma')) {
      const f = d.firmaManifiesto || {};
      $('diag-firma').textContent = f.verified ? `Verificada (${f.keyId || 'Ed25519'})` : 'Sin firma (hash verificado)';
    }
    if ($('diag-pack')) $('diag-pack').textContent = d.modpackInstalado || 'No instalado';
    if ($('diag-rollback')) $('diag-rollback').textContent = d.rollback?.disponible ? d.rollback.version : 'Sin respaldo previo';
    if ($('btn-rollback')) {
      $('btn-rollback').hidden = !d.rollback?.disponible;
      $('btn-rollback').dataset.version = d.rollback?.version || '';
    }
    if ($('aj-safe-storage')) $('aj-safe-storage').textContent = d.almacenamientoSeguro ? t('seguroActivo') : t('seguroNoDisp');
  } catch { /* sin diagnóstico */ }
}
function formatEta(seg) {
  if (!(seg > 0)) return '';
  return seg < 60 ? `${seg}s` : `${Math.floor(seg / 60)}m ${seg % 60}s`;
}
function progreso(p) {
  const etapas = { cuenta: t('cuenta'), manifiesto: t('actualizaciones'), java: 'Java', minecraft: t('minecraft'), modpack: t('modpack'), juego: t('jugar'), listo: t('listo') };
  const pct = p.porcentaje != null ? ` (${Math.round(p.porcentaje)}%)` : '';
  $('prog-etapa').textContent = `${p.texto || etapas[p.etapa] || ''}${pct}`;
  const rel = $('jugar-relleno');
  if (p.total) {
    rel.classList.remove('indet');
    rel.style.width = `${Math.min(100, (p.actual / p.total) * 100).toFixed(1)}%`;
    const partes = [p.bytes ? `${bytes(p.actual)} / ${bytes(p.total)}` : `${p.actual} / ${p.total}`];
    if (p.velocidadBps > 0) partes.push(`${(p.velocidadBps / 1048576).toFixed(1)} MB/s`);
    if (p.etaSeg > 0) partes.push(`ETA ${formatEta(p.etaSeg)}`);
    $('prog-detalle').textContent = partes.join(' · ');
  } else {
    rel.classList.add('indet');
    rel.style.width = '';
    $('prog-detalle').textContent = '';
  }
}
function finProgreso(texto) {
  const rel = $('jugar-relleno'); rel.classList.remove('indet'); rel.style.width = '0';
  $('prog-etapa').textContent = texto; $('prog-detalle').textContent = '';
  if ($('btn-cancelar-descarga')) { $('btn-cancelar-descarga').classList.add('oculto'); $('btn-cancelar-descarga').disabled = false; }
}
function botonJugar(texto, ocupado) {
  const b = $('jugar'); $('jugar-txt').textContent = texto; b.disabled = ocupado; b.classList.toggle('ocupado', ocupado);
  document.body.classList.toggle('ocupado', ocupado);
  if ($('btn-cancelar-descarga')) {
    $('btn-cancelar-descarga').classList.toggle('oculto', !ocupado);
    $('btn-cancelar-descarga').disabled = false;
  }
}
function elegirTexturas() {
  return new Promise((resolve) => {
    const d = $('dlg-seguro');
    const fin = (v) => { d.removeEventListener('close', cerrar); $('seguro-sin').onclick = null; $('seguro-normal').onclick = null; if (d.open) d.close(); resolve(v); };
    const cerrar = () => fin(null);
    $('seguro-sin').onclick = () => fin(true); $('seguro-normal').onclick = () => fin(false);
    d.addEventListener('close', cerrar); d.showModal();
  });
}
async function jugar(reparar = false) {
  if (estado.jugando) return;
  if (faltaAcceso()) { abrirAcceso(); return; }
  if (!estado.acceso?.exigido && !estado.cuentas.some((c) => c.activa)) { abrirModalCuentas(); return; }
  let sinTexturas = false;
  if (estado.ajustes?.modoSeguro) { sinTexturas = await elegirTexturas(); if (sinTexturas === null) return; }
  estado.jugando = true;
  sincronizarPausa3D();
  sonar('jugar');
  botonJugar(reparar ? t('reparando') : t('preparando'), true);
  try {
    const r = await llamar(quantum.jugar, { reparar, sinTexturas });
    pintarAcerca(r.packVersion);
  } catch (e) {
    if (e.message && /cancelad/i.test(e.message)) {
      finProgreso(t('descargaCancelada'));
      aviso(t('descargaCancelada'));
    } else {
      finProgreso(t('noSePudo')); sonar('error');
      if (e.code === 'ACCESO') { if (estado.acceso) estado.acceso.unido = false; pintarAcceso(); abrirAcceso(e.message); }
      else if (e.reLogin) aviso(e.message, { texto: t('iniciarSesion'), accion: abrirModalCuentas }); else abrirRegistro(e.message);
    }
  } finally {
    estado.jugando = false;
    sincronizarPausa3D();
    botonJugar(t('jugar'), false);
    if ($('btn-cancelar-descarga')) $('btn-cancelar-descarga').classList.add('oculto');
  }
}

quantum.on('progreso', progreso);
quantum.on('tray:accion', (accion) => {
  if (accion === 'jugar') { irA('inicio'); jugar(false); }
  if (accion === 'actualizacion') comprobarActualizacion();
});
quantum.on('juego', (j) => {
  if (j.estado === 'abierto') { botonJugar(t('enJuego'), true); finProgreso(t('suerte')); }
  if (j.estado === 'cerrado') {
    finProgreso(t('listo'));
    if (j.stats) pintarTiempo(j.stats);
    if (j.fallo) {
      let resumen = t('cerroInesperado');
      if (/OutOfMemoryError/.test(j.log + (j.crash?.texto || ''))) resumen += t('faltaRam');
      else if (/GLFW error|OpenGL|Pixel format not accelerated/i.test(j.log)) resumen += t('drivers');
      else resumen += t('enviaInforme');
      if (j.crash?.texto) estado.logBuffer.push('----- Minecraft crash report -----', j.crash.texto);
      abrirRegistro(resumen);
      if (!estado.ajustes?.modoSeguro) aviso(t('probarSeguro'), { texto: t('activar'), accion: async () => { await guardar({ modoSeguro: true }); $('op-seguro').checked = true; aviso(t('seguroActivado')); } });
    }
  }
});
quantum.on('launcher:update', (u) => {
  if (u.estado === 'descargando') aviso(t('descargandoAct', { v: u.version }));
  if (u.estado === 'listo') {
    estado.updateLauncher = u;
    const pill = $('btn-update-pill');
    if (pill) { pill.textContent = `${t('reiniciar')} (${u.version})`; pill.classList.remove('oculto'); pill.onclick = () => llamar(quantum.instalarActualizacion); }
    aviso(t('actLista', { v: u.version }), { texto: t('reiniciar'), accion: () => llamar(quantum.instalarActualizacion) });
  }
});

// ---------- Servidor, Tiempo, Noticias, Eventos y Pase ----------
async function estadoServidor() {
  if (document.hidden || estado.jugando) return;
  try {
    const s = await llamar(quantum.estadoServidor);
    $('led').className = `led ${s.online ? 'on' : 'off'}`;
    $('srv-num').textContent = s.online ? s.jugadores : 'OFF';
    $('srv-max').textContent = s.online ? `/${s.max}` : '';
    $('srv-txt').textContent = s.online ? `${s.latencia} ms` : t('fuera');
  } catch {
    $('led').className = 'led off'; $('srv-num').textContent = '--'; $('srv-max').textContent = ''; $('srv-txt').textContent = t('noComprobar');
  }
}
function pintarTiempo(s) {
  $('tiempo-total').textContent = duracion(s.totalMs || 0);
  $('tiempo-sesiones').textContent = s.sesiones === 1 ? t('sesion1') : s.sesiones ? t('sesiones', { n: s.sesiones }) : '';
}
function eventos() {
  const l = (estado.contenido && Array.isArray(estado.contenido.eventos)) ? estado.contenido.eventos : [];
  return l.map((e) => ({ ...e, ini: new Date(e.inicio), fin: e.fin ? new Date(e.fin) : e.sinHora ? new Date(+new Date(e.inicio) + 86400000) : null })).filter((e) => !Number.isNaN(+e.ini)).sort((a, b) => a.ini - b.ini);
}
async function cargarNoticias() {
  try { const n = await llamar(quantum.noticias); estado.noticias = Array.isArray(n) ? n : n.noticias || []; } catch { estado.noticias = null; }
  pintarNoticias();
}
function pintarNoticias() {
  const ol = $('noticias');
  if (estado.noticias === null) { ol.replaceChildren(el('li', { class: 'vacio' }, t('errorNoticias'))); return; }
  const lista = estado.noticias.slice(0, 24);
  const dashNewsWrap = $('dash-noticia-wrap');
  if (!lista.length) {
    ol.replaceChildren(el('li', { class: 'noticias-vacio' }, el('span', { class: 'etq' }, t('noticias')), el('b', {}, t('noticiasPronto')), el('p', {}, t('noticiasProntoSub'))));
    if (dashNewsWrap) dashNewsWrap.hidden = true;
    if ($('com-etq')) $('com-etq').textContent = t('comunidad');
    return;
  }
  const fmt = (x) => { if (!x.fecha) return ''; const d = new Date(`${x.fecha}${x.fecha.length === 10 ? 'T12:00:00' : ''}`); return Number.isNaN(+d) ? '' : fechaCorta(d, { day: 'numeric', month: 'long', year: 'numeric' }); };
  ol.replaceChildren(...lista.map((x, i) => el('li', { class: `noticia${i === 0 ? ' destacada' : ''}` },
    x.imagen && /^https:\/\//.test(x.imagen) ? el('img', { src: x.imagen, alt: '', onerror: (e) => e.target.remove() }) : null,
    el('div', { class: 'cuerpo' },
      fmt(x) ? el('time', {}, fmt(x)) : null, el('h3', {}, campo(x, 'titulo')), el('p', {}, campo(x, 'texto')),
      x.enlace && /^https:\/\//.test(x.enlace) ? el('button', { class: 'enlace', type: 'button', onclick: () => llamar(quantum.abrirEnlace, x.enlace) }, campo(x, 'textoEnlace') || t('verMas')) : null))));
  const top = lista.find((x) => x.destacada) || lista[0];
  if ($('noticia-titulo')) $('noticia-titulo').textContent = campo(top, 'titulo') || '—';
  if ($('noticia-fecha')) $('noticia-fecha').textContent = fmt(top);
  if (dashNewsWrap) dashNewsWrap.hidden = false;
  if ($('com-etq')) $('com-etq').textContent = t('ultimaNoticia');
  $('punto-noticias').classList.remove('oculto');
}

let mesVista = new Date(); mesVista.setDate(1);
/** Tarjeta de la portada: lo que está en marcha o lo siguiente del calendario. */
function pintarProximo() {
  const ahora = Date.now(), e = eventos().find((x) => (x.fin ? x.fin > ahora : x.ini > ahora - 3600000));
  $('prox-titulo').textContent = e ? campo(e, 'titulo') : t('sinProximo');
  $('prox-cuando').textContent = !e ? t('sinProximoSub') : e.ini <= ahora ? t('ahora') : `${fechaCorta(e.ini, { day: 'numeric', month: 'long' })} · ${t('faltan', { t: e.sinHora ? `${Math.ceil((e.ini - ahora) / 86400000)}d` : faltaPara(e.ini - ahora) })}`;
  $('btn-proximo').disabled = !e;
}
function pintarCalendario() {
  const evs = eventos();
  pintarProximo();
  if ($('nav-eventos')) $('nav-eventos').hidden = !evs.length;
  if (!evs.length) return;
  const hoy = new Date();
  // La primera vez, abrir por el mes del próximo evento.
  if (!pintarCalendario.abierto) {
    pintarCalendario.abierto = true;
    const sig = evs.find((e) => (e.fin || e.ini) >= hoy);
    if (sig) mesVista = new Date(sig.ini.getFullYear(), sig.ini.getMonth(), 1);
  }
  $('cal-mes').textContent = fechaCorta(mesVista, { month: 'long', year: 'numeric' });
  $('cal-semana').replaceChildren(...t('dia').map((d) => el('span', {}, d)));
  const primero = new Date(mesVista), desde = (primero.getDay() + 6) % 7;
  const celdas = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(primero.getFullYear(), primero.getMonth(), 1 - desde + i);
    const conEvento = evs.some((e) => e.ini.toDateString() === d.toDateString());
    const c = ['fuera', 'hoy', 'con-evento'].filter((_, j) => [d.getMonth() !== mesVista.getMonth(), d.toDateString() === hoy.toDateString(), conEvento][j]).join(' ');
    celdas.push(el('span', { class: c }, d.getDate()));
  }
  $('cal-grid').replaceChildren(...celdas);
  const delMes = evs.filter((e) => e.ini.getMonth() === mesVista.getMonth() && e.ini.getFullYear() === mesVista.getFullYear());
  const ol = $('lista-eventos');
  if (!delMes.length) { ol.replaceChildren(el('li', { class: 'vacio' }, t('sinEventosMes'))); return; }
  const ahora = Date.now();
  ol.replaceChildren(...delMes.map((e) => {
    const vivo = e.ini <= ahora && (!e.fin || e.fin > ahora);
    return el('li', { class: 'evento' },
      el('div', { class: 'dia' }, el('b', {}, e.ini.getDate()), el('small', {}, fechaCorta(e.ini, { month: 'short' }))),
      el('div', {}, el('h3', {}, campo(e, 'titulo')), el('p', {}, `${[e.sinHora ? '' : fechaCorta(e.ini, { hour: '2-digit', minute: '2-digit' }), campo(e, 'lugar'), campo(e, 'texto')].filter(Boolean).join(' · ')}`)),
      el('span', { class: `cuando${vivo ? ' vivo' : ''}` }, vivo ? t('ahora') : e.ini > ahora ? t('faltan', { t: e.sinHora ? `${Math.ceil((e.ini - ahora) / 86400000)}d` : faltaPara(e.ini - ahora) }) : ''));
  }));
}

function pintarPase() {
  const p = estado.contenido && estado.contenido.pase;
  const hayPase = !!(p && Array.isArray(p.niveles) && p.niveles.length);
  if ($('nav-pase')) $('nav-pase').hidden = !hayPase;
  if (!hayPase) return;
  $('pase-nombre').textContent = campo(p, 'nombre') || t('pase');
  const fin = p.fin ? new Date(p.fin) : null;
  $('pase-sub').textContent = fin && fin > Date.now() ? t('terminaEn', { t: faltaPara(fin - Date.now()) }) : '';
  $('pase').replaceChildren(...p.niveles.map((n, i) => el('div', { class: 'nivel' },
    el('b', {}, `${t('nivel')} ${n.nivel ?? i + 1}`),
    el('div', { class: 'premio' }, el('small', {}, t('gratis')), el('span', {}, campo(n, 'gratis') || '—')),
    el('div', { class: 'premio premium' }, el('small', {}, t('premiumPase')), el('span', {}, campo(n, 'premium') || '—')))));
}

function pintarNormas() {
  const c = estado.contenido || {};
  const reg = c.reglamento;
  const caja = $('normas'), indice = $('normas-indice');
  if (!reg || !Array.isArray(reg.categorias)) {
    const l = Array.isArray(c.normas) ? c.normas : [];
    $('normas-intro').textContent = ''; indice.replaceChildren();
    caja.replaceChildren(...(l.length ? l.map((n) => el('article', { class: 'norma' }, el('b', {}, campo(n, 'titulo')), el('p', {}, campo(n, 'texto')))) : [el('p', { class: 'vacio' }, t(estado.contenido === undefined ? 'cargando' : 'sinNormas'))]));
    return;
  }
  const q = ($('normas-buscar').value || '').trim().toLowerCase();
  $('normas-intro').textContent = campo(reg, 'intro') + (reg.actualizado ? ` · ${t('actualizado', { f: fechaCorta(new Date(`${reg.actualizado}T12:00:00`)) })}` : '');
  let n = 0;
  const bloques = reg.categorias.map((cat) => {
    const reglas = (cat.reglas || []).filter((r) => !q || `${campo(r, 't')} ${campo(r, 'd')}`.toLowerCase().includes(q));
    if (!reglas.length) return null;
    const cab = el('header', { class: 'cat-cab' }, el('i', { 'data-icon': cat.icono || 'normas' }), el('h2', {}, campo(cat, 'titulo')), el('small', {}, String(reglas.length)));
    return el('section', { class: 'cat', id: `cat-${cat.id}` }, cab, ...reglas.map((r) => {
      n += 1;
      return el('details', { class: 'norma', open: !!q },
        el('summary', {}, el('span', { class: 'num' }, String(n).padStart(2, '0')), el('b', {}, campo(r, 't'))),
        el('p', {}, campo(r, 'd')),
        campo(r, 's') && campo(r, 's') !== '—' ? el('p', { class: 'sancion' }, el('span', {}, t('sancion')), campo(r, 's')) : null);
    }));
  }).filter(Boolean);
  caja.replaceChildren(...(bloques.length ? bloques : [el('p', { class: 'vacio' }, t('sinResultados'))]));
  indice.replaceChildren(...reg.categorias.map((cat) => {
    const b = el('button', { type: 'button', onclick: () => { const d = $(`cat-${cat.id}`); if (d) d.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, campo(cat, 'titulo'));
    b.dataset.icon = cat.icono || 'normas';
    return b;
  }));
  pintarIconos(caja); pintarIconos(indice);
}

// ---------- Créditos ----------
const creditos = { datos: null, seg: 'mods' };
async function cargarCreditos() {
  if (!creditos.datos) { try { creditos.datos = await llamar(quantum.creditos); } catch { creditos.datos = null; } }
  pintarCreditos();
}
function pintarCreditos() {
  const d = creditos.datos;
  if (!d) { $('lista-creditos').replaceChildren(el('li', { class: 'vacio' }, t('cargando'))); return; }
  const q = ($('creditos-buscar').value || '').trim().toLowerCase();
  const lista = (d[creditos.seg] || []).filter((x) => !q || JSON.stringify(x).toLowerCase().includes(q));
  $('lista-creditos').replaceChildren(...lista.map((x) => el('li', {},
    el('div', {}, el('b', {}, x.nombre), x.version ? el('span', { class: 'ver' }, x.version) : null, el('small', {}, [x.tipo, (x.autores || []).join(', ')].filter(Boolean).join(' · '))),
    x.licencia ? el('span', { class: 'lic' }, x.licencia) : null,
    x.url ? el('button', { type: 'button', class: 'btn', onclick: () => llamar(quantum.abrirEnlace, x.url) }, t('ver')) : null)));
  for (const b of $$('#creditos-seg [data-seg]')) b.dataset.n = (d[b.dataset.seg] || []).length;
  $('creditos-aviso').textContent = d.aviso || '';
}
function configurarCreditos() {
  $('creditos-buscar').addEventListener('input', pintarCreditos);
  $('normas-buscar').addEventListener('input', pintarNormas);
  for (const b of $$('#creditos-seg [data-seg]')) {
    b.addEventListener('click', () => {
      creditos.seg = b.dataset.seg; sonar('clic');
      for (const o of $$('#creditos-seg [data-seg]')) o.setAttribute('aria-selected', String(o === b));
      pintarCreditos();
    });
  }
}

// ---------- Capturas & Mods ----------
async function cargarCapturas() {
  const caja = $('capturas');
  let l = [];
  try { l = await llamar(quantum.capturas); } catch { /* */ }
  if (!l.length) { caja.replaceChildren(el('p', { class: 'vacio' }, t('sinCapturas'))); return; }
  caja.replaceChildren(...l.map((c) => el('button', { type: 'button', class: 'captura', onclick: () => verCaptura(c) },
    c.miniatura ? el('img', { src: c.miniatura, alt: c.nombre, loading: 'lazy' }) : null, el('small', {}, fechaCorta(new Date(c.fecha))))));
}
async function verCaptura(c) {
  $('visor-nombre').textContent = c.nombre; $('visor-img').src = c.miniatura || '';
  $('visor-abrir').onclick = () => llamar(quantum.abrirCaptura, c.nombre);
  $('dlg-visor').showModal();
  try { $('visor-img').src = await llamar(quantum.verCaptura, c.nombre); } catch { /* */ }
}
async function cargarMods() {
  try { estado.mods = await llamar(quantum.mods); } catch { estado.mods = { pack: [], jugador: [], bloqueados: [], texturas: [] }; }
  pintarMods();
}
async function alternarMod(x, origen) {
  sonar('clic');
  try { estado.mods = await llamar(quantum.alternarMod, { archivo: x.archivo, activo: !x.activo, origen }); pintarMods(); aviso(t('modCambio')); } catch (e) { aviso(e.message); }
}
function pintarMods() {
  const m = estado.mods; if (!m) return;
  const q = $('mods-buscar').value.trim().toLowerCase();
  const limpio = (n) => n.replace(/\.jar(\.disabled)?$/i, '').replace(/[-_+](fabric|mc)?[-_]?1\.21.*$/i, '').replace(/[-_]/g, ' ');
  const peso = (k) => (k >= 1024 ? `${(k / 1024).toFixed(1)} MB` : `${k} KB`);
  const seg = estado.segMods;
  $('mods-sub').textContent = t('modsSub', { n: m.pack.filter((x) => x.activo).length + m.jugador.filter((x) => x.activo && x.ok).length });
  $('btn-anadir-mod').hidden = seg !== 'jugador';
  $('anti-bloq').textContent = m.bloqueados.length ? t('bloqueadosN', { n: m.bloqueados.length }) : '';
  let filas;
  if (seg === 'texturas') filas = m.texturas.map((x) => el('li', { title: x.nombre }, el('i'), el('b', {}, limpio(x.nombre)), el('small', {}, peso(x.kb))));
  else {
    const lista = (seg === 'pack' ? m.pack : m.jugador).filter((x) => !q || x.archivo.toLowerCase().includes(q)).sort((a, b) => limpio(a.archivo).localeCompare(limpio(b.archivo)));
    filas = lista.map((x) => {
      const sw = el('input', { type: 'checkbox', disabled: seg === 'pack' ? x.obligatorio : !x.ok }); sw.checked = x.activo && (seg === 'pack' || x.ok);
      sw.addEventListener('change', () => alternarMod(x, seg));
      const etiqueta = seg === 'pack' ? (x.obligatorio ? el('em', { class: 'req', title: t('obligatorioSub') }, t('obligatorio')) : null)
        : (!x.ok ? el('em', { class: 'bloq', title: x.motivo }, t('bloqueado')) : null);
      return el('li', { class: `${x.activo && (seg === 'pack' || x.ok) ? '' : 'apagado'}`, title: x.motivo || x.archivo },
        el('label', { class: 'mini-sw' }, sw, el('span')), el('b', {}, limpio(x.archivo)), etiqueta, el('small', {}, peso(x.kb)),
        seg === 'jugador' ? el('button', { type: 'button', class: 'ico-btn quitar', title: t('quitar'), onclick: async () => { estado.mods = await llamar(quantum.quitarMod, x.archivo); pintarMods(); } }, '✕') : null);
    });
  }
  $('lista-mods').replaceChildren(...(filas.length ? filas : [el('li', { class: 'vacio' }, seg === 'jugador' ? t('sinMisMods') : t('sinMods'))]));
}
function configurarMods() {
  $('mods-buscar').addEventListener('input', pintarMods);
  for (const b of $$('[data-pagina="mods"] .segmentos [data-seg]')) {
    b.addEventListener('click', () => {
      estado.segMods = b.dataset.seg; sonar('clic');
      for (const o of $$('[data-pagina="mods"] .segmentos [data-seg]')) o.setAttribute('aria-selected', String(o === b));
      pintarMods();
    });
  }
  $('btn-carpeta-mods').addEventListener('click', () => llamar(quantum.abrirCarpeta, { pack: 'mods', jugador: 'jugador', texturas: 'texturas' }[estado.segMods]));
  $('btn-anadir-mod').addEventListener('click', async () => {
    try {
      const r = await llamar(quantum.anadirMods); estado.mods = r.lista; pintarMods();
      const malos = r.resultado.filter((x) => !x.ok);
      if (malos.length) { aviso(`${t('rechazado')}: ${malos.map((x) => x.motivo).join(' · ')}`); sonar('error'); }
      else if (r.resultado.length) { aviso(t('modsAnadidos', { n: r.resultado.length })); sonar('ok'); }
    } catch (e) { aviso(e.message); }
  });
  $('btn-carpeta-capturas').addEventListener('click', () => llamar(quantum.abrirCarpeta, 'capturas'));
}

async function cargarContenido() {
  try { estado.contenido = await llamar(quantum.contenido); } catch { estado.contenido = null; }
  pintarCalendario(); pintarPase(); pintarNormas(); pintarComunidad();
}
async function comprobarActualizacion() {
  try {
    const u = await llamar(quantum.actualizacion);
    if ($('version-instalada')) $('version-instalada').textContent = versionCorta(u.instalada || u.disponible);
    if ($('version-estado')) $('version-estado').textContent = u.hayNueva && u.instalada ? t('modpackDisponible', { v: versionCorta(u.disponible) }) : u.hayNueva ? t('sinInstalar') : t('modpackAlDia');
    if ($('ficha-version')) $('ficha-version').classList.toggle('con-update', !!u.hayNueva);
    if (u.launcherNuevo && u.launcherDescarga) {
      const pill = $('btn-update-pill');
      if (pill) { pill.textContent = `${t('actDisponible')} ${u.launcherVersion}`; pill.classList.remove('oculto'); pill.onclick = () => llamar(quantum.abrirEnlace, u.launcherDescarga); }
    }
  } catch {
    if ($('version-instalada')) $('version-instalada').textContent = versionCorta(estado.init?.instalado);
    if ($('version-estado')) $('version-estado').textContent = t('noComprobar');
  }
}

const versionCorta = (v) => (v ? String(v).replace(/^network-/, '') : '—');
function repintarTodo() {
  pintarMundo();
  pintarCuentas(); pintarNoticias(); pintarCalendario(); pintarPase(); pintarNormas(); pintarComunidad();
  pintarTiempo(estado.init.stats || {}); pintarAcerca(estado.init.instalado); pintarModulos(); estadoServidor();
  if (estado.mods) pintarMods();
  if (creditos.datos) pintarCreditos();
  $('perfil-auto').textContent = t(estado.init.perfilAuto);
  if (!estado.jugando) { $('jugar-txt').textContent = t('jugar'); $('prog-etapa').textContent = estado.init.instalado ? t('listo') : t('primeraVez'); }
}

// ---------- Arranque instantáneo ----------
(async () => {
  pintarIconos();
  $('win-min').addEventListener('click', () => quantum.ventana('minimizar'));
  $('win-max').addEventListener('click', () => quantum.ventana('maximizar'));
  $('win-cerrar').addEventListener('click', () => quantum.ventana('cerrar'));
  estado.init = await llamar(quantum.init);
  estado.cuentas = estado.init.cuentas;
  estado.acceso = estado.init.acceso;
  estado.ajustes = estado.init.ajustes;
  LANG = estado.ajustes.idioma || 'es';
  prepararCine();
  aplicarApariencia();
  traducir();
  document.title = estado.init.evento.nombre;
  $('ip-txt').textContent = estado.init.evento.ip;
  $('lema').textContent = (estado.init.evento.textos && estado.init.evento.textos.lema) || $('lema').textContent;
  for (const b of $$('.nav-pill[data-pagina]')) b.addEventListener('click', () => irA(b.dataset.pagina));
  for (const b of $$('[data-pagina-ir]')) b.addEventListener('click', () => irA(b.dataset.paginaIr));
  $('ip').addEventListener('click', async () => { try { await navigator.clipboard.writeText(estado.init.evento.ip); aviso(t('ipCopiada')); sonar('ok'); } catch { /* */ } });
  $('cal-ant').addEventListener('click', () => { mesVista.setMonth(mesVista.getMonth() - 1); pintarCalendario(); });
  $('cal-sig').addEventListener('click', () => { mesVista.setMonth(mesVista.getMonth() + 1); pintarCalendario(); });
  $('jugar').addEventListener('click', () => jugar(false));
  configurarAcceso(); configurarCuentas(); configurarAjustes(); configurarRegistro(); configurarSoporte(); configurarMods(); configurarCreditos(); configurarAccionesRapidas();
  document.addEventListener('visibilitychange', () => { sincronizarPausa3D(); if (!document.hidden) estadoServidor(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') cerrarPopovers();
    if (e.ctrlKey && e.key === ',') { e.preventDefault(); irA('ajustes'); }
    if (e.key === 'F5') { e.preventDefault(); estadoServidor(); }
  });
  document.documentElement.dataset.pagina = 'inicio';
  repintarTodo();
  cargarNoticias(); cargarContenido(); comprobarActualizacion(); cargarDiagnostico();
  setInterval(() => { estadoServidor(); pintarProximo(); }, 30000);
  if (faltaAcceso()) setTimeout(() => abrirAcceso(), 220);
  else if (!estado.cuentas.length) setTimeout(() => abrirModalCuentas(), 220);
})();
