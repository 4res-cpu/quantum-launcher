'use strict';
// Puente seguro entre la interfaz y el proceso principal (sin acceso a Node desde el renderer).
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (canal) => (...args) => ipcRenderer.invoke(canal, ...args);
const ALLOWED_EVENTS = new Set(['progreso', 'log', 'juego', 'launcher:update', 'cuentas:codigo', 'tray:accion']);

contextBridge.exposeInMainWorld('quantum', {
  init: invoke('init'),
  noticias: invoke('noticias'),
  estadoServidor: invoke('servidor:estado'),
  actualizacion: invoke('actualizacion'),
  comprobarActualizacionAhora: invoke('launcher:comprobarActualizacion'),
  canjearAcceso: invoke('acceso:canjear'),
  salirAcceso: invoke('acceso:salir'),
  cuentaOffline: invoke('cuentas:offline'),
  cuentaMicrosoft: invoke('cuentas:microsoft'),
  cancelarMicrosoft: invoke('cuentas:cancelarMicrosoft'),
  seleccionarCuenta: invoke('cuentas:seleccionar'),
  eliminarCuenta: invoke('cuentas:eliminar'),
  guardarAjustes: invoke('ajustes:guardar'),
  aplicarPerfil: invoke('perfil:aplicar'),
  restablecerTeclas: invoke('teclas:restablecer'),
  abrirCarpeta: invoke('carpeta:abrir'),
  abrirEnlace: invoke('enlace:abrir'),
  registro: invoke('registro'),
  guardarRegistro: invoke('registro:guardar'),
  instalarActualizacion: invoke('launcher:instalarActualizacion'),
  jugar: invoke('jugar'),
  detenerJuego: invoke('juego:detener'),
  cancelarDescarga: invoke('descarga:cancelar'),
  rollbackModpack: invoke('modpack:rollback'),
  estadoDiagnostico: invoke('diagnostico:estado'),
  cambiarRutaInstalacion: invoke('instalacion:cambiarRuta'),
  restablecerRutaInstalacion: invoke('instalacion:restablecerRuta'),
  seleccionarJava: invoke('java:seleccionar'),
  detectarJava: invoke('java:detectar'),
  contenido: invoke('contenido'),
  stats: invoke('stats'),
  capturas: invoke('capturas:listar'),
  verCaptura: invoke('capturas:ver'),
  abrirCaptura: invoke('capturas:abrir'),
  mods: invoke('mods:listar'),
  anadirMods: invoke('mods:anadir'),
  alternarMod: invoke('mods:alternar'),
  quitarMod: invoke('mods:quitar'),
  skin: invoke('skin:datos'),
  subirSkin: invoke('skin:subir'),
  ponerCapa: invoke('skin:capa'),
  abrirConsola: invoke('consola:abrir'),
  historialConsola: invoke('consola:historial'),
  creditos: invoke('creditos'),
  salirApp: invoke('app:salir'),
  ventana: (accion) => ipcRenderer.send('ventana', String(accion || '')),
  on: (canal, fn) => {
    if (!ALLOWED_EVENTS.has(canal) || typeof fn !== 'function') return () => {};
    const listener = (_e, datos) => fn(datos);
    ipcRenderer.on(canal, listener);
    return () => ipcRenderer.removeListener(canal, listener);
  },
});
