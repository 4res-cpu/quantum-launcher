# Auditoría Técnica Integral — Quantum Launcher

**Versión auditada inicial:** `2.5.10` (`aeeee55`)  
**Versión Alpha RC resultante:** `2.6.0-alpha.1` (rama `alpha/2.6.0-alpha.1`)  
**Respaldo previo creado:** `backup/pre-alpha-2.5.10` (`aeeee55`)

## 1. Verificación de Hallazgos Previos

| Hallazgo de auditorías anteriores | Estado encontrado en `2.5.10` | Acción tomada en `2.6.0-alpha.1` | Estado actual |
| :--- | :--- | :--- | :--- |
| Diferencia Minecraft `1.21.1` vs `1.21.8` en manifiestos | **CONFIRMADO.** `quantum-datos/manifest.json` dentro del repo decía `1.21.8` / `3.4.7`, `hardware.js` tenía DataVersion `4440` (1.21.8) y `status.js` tenía protocolo `772` (1.21.8), mientras `evento.config.json` y el repo remoto `quantum-datos` usan `1.21.1` (`network-0.9.6`, Fabric `0.20.1`). | Sincronizado `evento.config.json` (`fabricLoader: 0.20.1`), `hardware.js` (`version: 3955`), `status.js` (`protocol: 767`), `quantum-datos/manifest.json` y `quantum-datos/noticias.json` de referencia. | **CORREGIDO Y VERIFICADO** |
| Diferencia entre `launcher.version` y versión real del paquete | **CONFIRMADO.** En la copia local `quantum-datos/manifest.json` decía `1.0.0` frente a `2.5.10` en `package.json`. En el repo remoto `quantum-datos` sí estaba en `2.5.10`. | Actualizado a `2.6.0-alpha.1` con soporte en `tools/publicar-modpack.js --launcher-version`. Documentada actualización en `quantum-datos`. | **CORREGIDO EN LAUNCHER; PENDIENTE EN `quantum-datos` REMOTO** |
| Actualización portable | **CONFIRMADO (parcial).** En portable `electron-updater` estaba desactivado y no avisaba usando `launcherNuevo` correctamente. | `main.js` mantiene `electron-updater` solo para instalador NSIS (canal `alpha`/`stable`), y en portable avisa vía manifiesto (`launcherNuevo: true` + enlace oficial). | **CORREGIDO Y VERIFICADO** |
| Almacenamiento de tokens en texto plano | **CONFIRMADO (CRÍTICO).** `src/main/main.js` tenía fallback `p:${s}` si `safeStorage.isEncryptionAvailable()` era `false`. | Implementado `createSafeStorageCipher()` **fail-closed**: nunca escribe `p:`, lanza `SECURE_STORAGE_UNAVAILABLE`, y `AccountStore.migrateLegacyPlaintext()` re-cifra o purga tokens `p:` heredados. | **CORREGIDO Y VERIFICADO** |
| Falta de firma criptográfica de manifiestos | **CONFIRMADO.** No existía firma ni verificación Ed25519. | Implementado `src/core/security.js` (`canonicalizeJson`, `signManifest`, `verifyManifest` Ed25519), `tools/firmar-manifiesto.js` e integración en `QuantumCore.leerManifiesto()`. | **IMPLEMENTADO (pendiente activar clave pública en producción)** |
| Caché basada en tamaño y fecha de modificación | **CONFIRMADO.** `src/core/modpack.js` solo cacheaba `sha1` por `size`+`mtimeMs`. | Ahora almacena `sha1` + `sha256`, fuerza recálculo completo en `reparar` y al cambiar `packVersion`, y rechaza entradas del índice sin hash. | **CORREGIDO Y VERIFICADO** |
| Concurrencia en publicaciones CI/CD | **CONFIRMADO.** `.github/workflows/compilar.yml` no tenía bloque `concurrency`, usaba `npm install` en lugar de `npm ci` y no generaba `SHA256SUMS.txt`. | Añadido `concurrency`, `npm ci`, matriz de pruebas en Ubuntu + Windows y paso `tools/generar-checksums.js`. | **CORREGIDO (pendiente ejecución en GitHub Actions)** |
| Estado de builds Windows, Linux y macOS | **EVALUADO.** Windows x64 (`nsis` + `portable`) compila y verifica en este host. Linux (`AppImage` x64) y macOS (`dmg` universal) se compilan en CI (`macos-latest` con `continue-on-error: true`). | Configurado `dist:win`, `dist:linux`, `dist:mac` con `SHA256SUMS.txt`. | **WINDOWS VERIFICADO; LINUX/MAC PENDIENTES DE CI** |
| Firma y notarización de binarios | **NO DISPONIBLE.** Sin certificado EV/OV Authenticode ni cuenta Apple Developer en el entorno. | Integrada rama `codex/firma-windows` (`docs/FIRMA-WINDOWS.md` + `tools/verificar-firma-windows.ps1`). | **BLOQUEADO (requiere certificado externo)** |

## 2. Otros Hallazgos Adicionales Encontrados y Corregidos

1. **Identidad visual múltiple prohibida:** Existían selectores de tema (`Tinta`/`Papel`) y 4 colores de acento (`Quantum`, `Oro`, `Carmesí`, `Violeta`) en `index.html`, `styles.css`, `app.js`, `main.js` e `i18n.js`. **Eliminados por completo** y reemplazados por la identidad única oficial **Quantum iOS Glass**.
2. **Validación IPC incompleta:** `manejar()` no comprobaba el origen `event.senderFrame` ni validaba la URL en `enlace:abrir` ni saneaba `mods:alternar` / `mods:quitar` con whitelist estricta. **Corregido** en `src/main/main.js` y `src/core/security.js`.
3. **Listener leak en `preload.js`:** `quantum.on()` no devolvía función de desuscripción. **Corregido**.
4. **Falta de `Range` resume, cancelación segura y verificación de espacio en disco:** `src/core/http.js` borraba `.part` en cada error, no soportaba `AbortSignal` ni comprobaba espacio libre antes de bajar Java/Minecraft/Modpack. **Corregido**.
5. **Comparador SemVer incompleto:** `cmpVersion('2.6.0-alpha.1', '2.5.10')` y prereleases no seguían SemVer 2.0. **Corregido**.
6. **Sin rollback ante fallo de actualización:** Se borraba el `.mrpack` anterior inmediatamente tras descargar el nuevo. **Corregido** con snapshot en `.quantum/rollback/` y conservación de 1 versión previa.
7. **Rama de colaboradores no integrada:** Se integraron limpiamente `075bcf9` (`claude/integracion-0.6.0`, eliminación de teclas obsoletas `key.stellarclient.*`) y `9c89f92` (`codex/firma-windows`).
8. **Vulnerabilidades `npm audit`:** `npm audit` reporta **11 vulnerabilidades (8 moderadas, 3 altas)** en `electron@37.10.3` y `extract-zip` (transitiva de Electron). La corrección requiere saltar a `electron@45.x` (breaking change mayor). Se documenta como actualización planificada post-Alpha tras validación de compatibilidad con `electron-builder` y `safeStorage`.

## 3. Riesgos Residuales para Alpha

- **Firma de código Windows / macOS:** SmartScreen y Gatekeeper mostrarán aviso de editor desconocido hasta contar con SignPath/Certum y Apple Developer ID.
- **Activación obligatoria de Ed25519:** `evento.config.json` mantiene `exigirFirma: false` para no romper compatibilidad con el `manifest.json` actual sin firma en `quantum-datos`. Una vez generada la clave Ed25519 fuera del repo y firmado `quantum-datos/manifest.json`, cambiar `exigirFirma` a `true`.
