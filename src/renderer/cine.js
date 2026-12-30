'use strict';
/* global $, $$, el, estado, LANG */
// Fondo del launcher: grabaciones de los mundos del servidor. Se van alternando en la portada y descansan cuando no se ven.
const MUNDOS = [
  { id: 'spawn', nombre: 'Quantum', color: '#57e0cf', es: 'El punto de encuentro de todos los mundos', en: 'Where every world meets', pt: 'O ponto de encontro de todos os mundos' },
  { id: 'bifrost', nombre: 'Bifrost', color: '#8fc7ff', es: 'El puente que une los cielos', en: 'The bridge between the skies', pt: 'A ponte que une os céus' },
  { id: 'survival', nombre: 'Survival', color: '#8fd46a', es: 'Tu casa, tus reglas y mucho por explorar', en: 'Your home, your rules, plenty to explore', pt: 'Sua casa, suas regras e muito para explorar' },
  { id: 'nexaris', nombre: 'Nexaris', color: '#ff6fb5', es: 'La ciudad que nunca apaga sus luces', en: 'The city that never turns off its lights', pt: 'A cidade que nunca apaga as luzes' },
  { id: 'kharsis', nombre: 'Kharsis', color: '#f2c879', es: 'Arena, viento y algo dormido debajo', en: 'Sand, wind and something asleep below', pt: 'Areia, vento e algo adormecido embaixo' },
  { id: 'estrella', nombre: 'La Forja', color: '#ff8a4c', es: 'El calor de una estrella que se apagó', en: 'The heat of a star that went out', pt: 'O calor de uma estrela que se apagou' },
  { id: 'nacar', nombre: 'Nácar', color: '#f5e3c0', es: 'Luces de casino frente al mar', en: 'Casino lights by the sea', pt: 'Luzes de cassino à beira-mar' },
  { id: 'deriva', nombre: 'La Deriva', color: '#9be38a', es: 'Islas que flotan sobre un mar de nubes', en: 'Islands floating on a sea of clouds', pt: 'Ilhas flutuando sobre um mar de nuvens' },
  { id: 'orbital', nombre: 'Puerto Orbital', color: '#ffb45c', es: 'De aquí salen todas las naves', en: 'Every ship leaves from here', pt: 'Daqui partem todas as naves' },
  { id: 'safari', nombre: 'Planeta Safari', color: '#b6e36b', es: 'Una reserva entera bajo las cúpulas', en: 'A whole reserve under the domes', pt: 'Uma reserva inteira sob as cúpulas' },
  { id: 'circuito', nombre: 'Circuito Cero', color: '#5cf2ff', es: 'Corre. No mires atrás', en: 'Run. Don’t look back', pt: 'Corra. Não olhe para trás' },
  { id: 'prision', nombre: 'Prisión Orbital', color: '#ff5c5c', es: 'Nadie entra aquí por casualidad', en: 'Nobody ends up here by accident', pt: 'Ninguém entra aqui por acaso' },
];
const cine = { i: 0, a: null, b: null, cambiando: false, reserva: null, listo: false };
const rutaMundo = (id, ext) => `../../assets/mundos/${id}.${ext}`;

/** ¿Toca mover el fondo? En bajo consumo, sin animaciones, jugando o fuera de la portada se queda la foto fija. */
function cineMueve() {
  const a = estado.ajustes || {};
  const ligero = a.modoLigero ?? (estado.init && estado.init.perfilAuto === 'bajo');
  return !document.hidden && !estado.jugando && !ligero && a.animaciones !== false && estado.paginaActual === 'inicio';
}

function pintarMundo() {
  const m = MUNDOS[cine.i];
  $('mundo-nombre').textContent = m.nombre;
  $('mundo-frase').textContent = m[LANG] || m.es;
  document.documentElement.style.setProperty('--mundo', m.color);
  for (const [k, b] of $$('#mundo-puntos button').entries()) b.setAttribute('aria-current', String(k === cine.i));
}

function irAMundo(i) {
  if (cine.cambiando && cine.reserva === null) { cine.reserva = i; return; }
  cine.i = (i + MUNDOS.length) % MUNDOS.length;
  const m = MUNDOS[cine.i];
  pintarMundo();
  const foto = $('cine-foto');
  if (!cineMueve()) { cine.a.classList.remove('ver'); cine.b.classList.remove('ver'); foto.src = rutaMundo(m.id, 'jpg'); return; }
  const entra = cine.b, sale = cine.a;
  cine.cambiando = true;
  const acaba = () => {
    clearTimeout(cine.tm);
    entra.oncanplay = entra.onerror = null;
    foto.src = rutaMundo(m.id, 'jpg');
    cine.a = entra; cine.b = sale; cine.cambiando = false;
    setTimeout(() => { if (cine.b === sale && !cine.cambiando) { sale.pause(); sale.removeAttribute('src'); sale.load(); } }, 1300);
    if (cine.reserva !== null) { const r = cine.reserva; cine.reserva = null; irAMundo(r); }
  };
  entra.oncanplay = () => { entra.playbackRate = 0.85; entra.play().catch(() => {}); entra.classList.add('ver'); sale.classList.remove('ver'); setTimeout(acaba, 1000); entra.oncanplay = null; };
  entra.onerror = () => { sale.classList.remove('ver'); acaba(); };
  cine.tm = setTimeout(() => { sale.classList.remove('ver'); acaba(); }, 6000);
  entra.src = rutaMundo(m.id, 'mp4');
}

function sincronizarCine() {
  if (!cine.listo) return;
  if (cineMueve()) {
    if (cine.a.getAttribute('src')) cine.a.play().catch(() => {}); else if (!cine.cambiando) irAMundo(cine.i);
  } else { cine.a.pause(); cine.b.pause(); }
}

function prepararCine() {
  cine.a = $('cine-a'); cine.b = $('cine-b');
  cine.i = Math.floor(Math.random() * 5);
  $('cine-foto').src = rutaMundo(MUNDOS[cine.i].id, 'jpg');
  $('mundo-puntos').replaceChildren(...MUNDOS.map((m, i) => el('button', { type: 'button', title: m.nombre, 'aria-label': m.nombre, onclick: () => irAMundo(i) }, el('img', { src: `../../assets/gui/mundos/${m.id}.png`, alt: '' }))));
  // Como la barra de objetos: la rueda del ratón también cambia de mundo.
  let rueda = 0;
  $('mundo').addEventListener('wheel', (e) => { if (Date.now() - rueda < 180) return; rueda = Date.now(); irAMundo(cine.i + (e.deltaY > 0 ? 1 : -1)); }, { passive: true });
  for (const v of [cine.a, cine.b]) v.addEventListener('timeupdate', () => { if (v === cine.a && !cine.cambiando && v.duration && v.currentTime > v.duration - 1.1) irAMundo(cine.i + 1); });
  cine.listo = true;
  pintarMundo(); irAMundo(cine.i);
}
