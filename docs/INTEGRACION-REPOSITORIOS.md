# Integración entre Repositorios — Quantum Ecosystem

Este documento detalla cómo se conectan `quantum-launcher`, `quantum-datos` y `quantum-web`, y los cambios recomendados en los repositorios externos (**no se realizaron modificaciones destructivas ni pushes externos sin confirmación**).

## 1. Arquitectura de Datos Actual

```
quantum-web (Next.js)          quantum-launcher (Electron)
   │                              │
   ├── GET /api/estado ◄───────┐  ├── Server List Ping TCP directo → 78.154.103.3:9533
   ├── lee releases/latest     │  ├── electron-updater (alpha/latest) → 4res-cpu/quantum-launcher
   ├── lee manifest.json  ─────┼──┼── lee manifest.json → 4res-cpu/quantum-datos (main)
   └── lee noticias.json  ─────┴──┴── lee noticias.json → 4res-cpu/quantum-datos (main)
                                      lee contenido.json → 4res-cpu/quantum-datos (main)
```

## 2. Verificación de Compatibilidad Real

- **Servidor principal:** `78.154.103.3:9533` (directo: `quanta.78.154.103.3.nip.io`) — coincide en `quantum-launcher/evento.config.json` y `quantum-web/lib/config.js`.
- **Versión de Minecraft:** `1.21.1` — coincide en `quantum-web`, `quantum-datos/manifest.json` remoto y `quantum-launcher` (corregidos DataVersion `3955`, protocolo `767` y copia local de referencia).
- **Modpack actual:** `network-0.9.6` (`Quantum_Network_0.9.6.mrpack`, Fabric Loader `0.20.1`, SHA-256 `89161faf8723572c3c123568fb2784b9ebc6f1d57fd6ba72bbe0c4b741dc4beb`).
- **Web oficial y tienda integradas en el launcher:**
  - `enlaces.web`: `https://quantum-web-kohl.vercel.app`
  - `enlaces.tienda`: `https://quantum-web-kohl.vercel.app/tienda`
  - `enlaces.discord`: `https://discord.gg/srGGsHJug8`

## 3. Cambios Recomendados en `quantum-datos`

1. **Actualizar `launcher.version` en `manifest.json`** al publicar `v2.6.0-alpha.1` (y añadir `"canal": "alpha"`).
2. **Publicar `noticias.json` y `contenido.json`** en la rama `main` de `quantum-datos` (actualmente el repo remoto solo contiene `LICENSE` y `manifest.json`, por lo que el launcher muestra noticias vacías hasta que esos archivos existan).
3. **Firmar `manifest.json` con Ed25519** usando `node tools/firmar-manifiesto.js --sign manifest.json --private-key-env QUANTUM_MANIFEST_PRIVATE_KEY` (clave privada **fuera** de Git, guardada en GitHub Secrets o bóveda segura).

## 4. Cambios Recomendados en `quantum-web`

1. **Canal Alpha en `lib/datos.js`:** actualmente `launcher()` consulta únicamente `/releases/latest` (que excluye `prerelease: true`). Para ofrecer la descarga Alpha en `/descargas`, añadir una lectura opcional de `/releases?per_page=10` filtrando `prerelease === true` y exponer los enlaces junto con su `SHA256SUMS.txt`.
2. **Mostrar checksums SHA-256** en `app/descargas/page.js` para que los jugadores puedan verificar la integridad de los instaladores descargados.
3. **Actualizar textos de RAM / versión:** asegurar que los requisitos recomendados en `/descargas` coincidan con `evento.config.json` (`defectoMB: 5120`, `minimoMB: 4096`).
