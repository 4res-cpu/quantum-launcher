# Notas de Versión — Quantum Launcher `v2.6.0-alpha.1` (Release Candidate)

**Fecha:** 25 de diciembre de 2026  
**Canal:** `alpha` (prerelease)  
**Rama Git:** `alpha/2.6.0-alpha.1` (respaldo previo: `backup/pre-alpha-2.5.10`)  
**Compatibilidad:** Quantum Network (`network-0.9.6`, Minecraft `1.21.1`, Fabric Loader `0.20.1`, Java `21`)

---

## 1. Artefactos Generados (Windows x64)

| Archivo | Tamaño | SHA-256 |
| :--- | :---: | :--- |
| `Quantum-Launcher-Setup-2.6.0-alpha.1.exe` | 108.04 MB | `d2f15ae00ca8b3473157e5d65dceafc87c7cf7536f5af84f081617fa8745cc50` |
| `Quantum-Launcher-Portable-2.6.0-alpha.1.exe` | 100.40 MB | `1c63a7ff816e92ccbe324461ce5b986ef67d1839652e83aab2af97c0ecf53f28` |
| `Quantum-Launcher-Setup-2.6.0-alpha.1.exe.blockmap` | 0.11 MB | `c7759e1519f479d48eb2747c9b1f67733843768fc5e25e250b2dbcce0bb0173b` |
| `latest.yml` | < 0.01 MB | `ab86b64cc92e6c7afdf220dd523ffd4a81db00782b00a5092a8fbaeb6dd12f1e` |

Checksums completos disponibles en `dist/SHA256SUMS.txt`.  
Todos los hashes fueron generados con `tools/generar-checksums.js` y re-verificados independientemente con `Get-FileHash -Algorithm SHA256`.

### Evaluación de Plataformas y Firma
- **Windows x64 (`nsis` + `portable`):** Compilado y verificado localmente. **Sin firma Authenticode** por ausencia de certificado en el entorno (ver `docs/FIRMA-WINDOWS.md` y `tools/verificar-firma-windows.ps1`). Windows SmartScreen puede mostrar advertencia de editor desconocido.
- **Linux x64 (`AppImage`):** No compilado localmente en host Windows; pipeline configurado en `.github/workflows/compilar.yml`.
- **macOS (`dmg` universal):** No compilado localmente en host Windows; pipeline configurado con `continue-on-error: true`. Sin firma/notarización Apple Developer (requiere clic derecho → Abrir la primera vez).

---

## 2. Principales Cambios en `2.6.0-alpha.1`

### Seguridad
- **Almacenamiento seguro fail-closed (`safeStorage`):** Eliminado por completo el fallback de tokens en texto plano (`p:`). Si el almacén cifrado del sistema operativo no está disponible, se rechaza guardar credenciales de Microsoft (`SECURE_STORAGE_UNAVAILABLE`).
- **Migración/purga de tokens heredados:** `AccountStore` re-cifra tokens `p:` antiguos si `safeStorage` está activo o los elimina exigiendo nuevo inicio de sesión.
- **Firma Ed25519 de manifiestos:** Módulo `src/core/security.js` y herramienta `tools/firmar-manifiesto.js` (manteniendo claves privadas fuera del repositorio).
- **Verificación criptográfica estricta:** `descargarPack` exige al menos un hash (`sha256`/`sha512`/`sha1`). `modpack.js` cachea `sha1` + `sha256` y fuerza recálculo en reparación o cambio de versión.
- **Endurecimiento de Electron/IPC:** Validación de `senderFrame`, whitelist en `ajustes:guardar`, `carpeta:abrir`, `mods:*`, URLs externas restringidas a `https://`, `redactSecrets()` en logs/reportes y CSP estricta sin `unsafe-inline`.

### Identidad Visual Oficial Única (iOS Glass)
- Eliminados por completo selector de temas (`Tinta`/`Papel`), selector de colores/acentos y temas alternativos.
- Consolidada interfaz única oscura **Quantum iOS Glass** coherente en Dashboard, Navegación, Modales, Ajustes y Consola.
- Eliminadas las 7 teclas obsoletas de Stellar Client (`claude/integracion-0.6.0`).

### Estabilidad, Descargas, Actualizador y Rollback
- Reanudación HTTP `Range` (`206 Partial Content`), backoff exponencial, cancelación segura (`AbortController`) y comprobación de espacio libre en disco (`checkDiskSpace` → `ENOSPC`).
- Telemetría de descarga en vivo sobre el botón **JUGAR**: `%`, velocidad (`MB/s`), `ETA`, tamaño descargado/total y botón **Cancelar**.
- Rollback automático si falla una actualización del modpack a mitad + botón manual **Revertir versión anterior** (se conserva 1 versión previa en `modpacks/`).
- Detección/inspección de Java 21 con opción de ruta manual o automática.
- Ruta de instalación personalizable desde **Ajustes → Instalación**.
- Comparador SemVer 2.0 real (`2.6.0-alpha.1` vs `2.5.10`) y canales `alpha`/`stable` en `electron-updater`.
- Corrección de alineación Minecraft `1.21.1` (DataVersion `3955`, protocolo `767`, Fabric Loader `0.20.1`).

---

## 3. Instrucciones de Instalación

1. Descarga `Quantum-Launcher-Setup-2.6.0-alpha.1.exe` (instalador con actualizaciones automáticas) o `Quantum-Launcher-Portable-2.6.0-alpha.1.exe` (sin instalación).
2. *(Opcional recomendado)* Verifica el hash SHA-256 en PowerShell:
   ```powershell
   Get-FileHash .\Quantum-Launcher-Setup-2.6.0-alpha.1.exe -Algorithm SHA256
   ```
3. Ejecuta el archivo. Si Windows SmartScreen muestra aviso (por falta de firma comercial en Alpha), pulsa **Más información → Ejecutar de todas formas**.
4. Inicia sesión con tu cuenta de Microsoft (o añade una cuenta no premium).
5. Pulsa **JUGAR**: Quantum instalará automáticamente Java 21, Minecraft 1.21.1, Fabric 0.20.1 y el modpack oficial `network-0.9.6`.

---

## 4. Procedimiento de Actualización y Rollback

### Actualización
- **Instalador NSIS:** Comprueba automáticamente el canal `alpha` al abrir, descarga en segundo plano y avisa para reiniciar e instalar.
- **Portable:** Comprueba `launcher.version` en `quantum-datos/manifest.json` y muestra enlace oficial de descarga.
- **Modpack:** Al pulsar **JUGAR**, solo se descargan archivos modificados y se respetan tus mundos (`saves/`), capturas (`screenshots/`) y ajustes personales (`options.txt` / `config/` sin cambios del organizador).

### Rollback
- **Automático:** Si ocurre un error durante la sincronización de una nueva versión del modpack, Quantum restaura automáticamente la versión anterior usando `.quantum/rollback/`.
- **Manual (modpack):** Ve a **Ajustes → Instalación → Revertir versión anterior** (disponible siempre que exista una versión previa en caché).
- **Manual (launcher):** Desinstala la versión problemática (tus datos y mundos **NO** se borran porque `deleteAppDataOnUninstall: false`) e instala el instalador anterior desde GitHub Releases.

---

## 5. Soporte Técnico

Si un jugador reporta un fallo:
1. Abrir **Soporte → Guardar informe** (el archivo ya redacta automáticamente cualquier token sensible).
2. Adjuntar `quantum-registro.txt` en un ticket del Discord oficial: https://discord.gg/srGGsHJug8
3. Verificar en **Ajustes → Instalación** el espacio libre en disco, la versión instalada del modpack y el estado de Java 21.
