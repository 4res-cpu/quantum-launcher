'use strict';
// Web de acceso simulada: la misma forma de responder que /api/alpha/launcher en quantum-web.
const http = require('http');

async function webAcceso(codigos = {}) {
  const w = { hechos: [], token: 't'.repeat(43), valido: true, caida: false, nick: null, archivos: new Map() };
  const servidor = http.createServer((req, res) => {
    if (w.archivos.has(req.url)) { res.end(w.archivos.get(req.url)); return; }
    let b = ''; req.on('data', (x) => { b += x; }); req.on('end', () => {
      if (w.caida) { res.statusCode = 503; res.end('<html>caída</html>'); return; }
      const d = JSON.parse(b); w.hechos.push(d.accion);
      const contestar = (estado, cuerpo) => { res.writeHead(estado, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(cuerpo)); };
      if (d.accion === 'canjear') {
        const nick = codigos[d.codigo]; delete codigos[d.codigo];
        if (!nick) return contestar(400, { ok: false, error: 'Ese código ya se usó o caducó.', codigo: 'CODIGO' });
        w.nick = nick; w.valido = true;
        return contestar(200, { ok: true, token: w.token, nick });
      }
      if (!w.valido || req.headers.authorization !== `Bearer ${w.token}`) return contestar(401, { ok: false, error: 'Este launcher ya no tiene acceso.', codigo: 'SIN_ACCESO' });
      if (d.accion === 'modpack') return contestar(200, { ok: true, url: w.enlace });
      return contestar(200, { ok: true, nick: w.nick, segundos: 1500 });
    });
  });
  await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
  w.base = `http://127.0.0.1:${servidor.address().port}`; w.api = `${w.base}/api/alpha/launcher`;
  w.revocar = () => { w.valido = false; };
  w.cerrar = () => servidor.close();
  return w;
}
module.exports = { webAcceso };
