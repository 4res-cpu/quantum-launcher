# Investigación Competitiva — Launchers de Minecraft y Ecosistema Cobblemon

**Fecha:** 25 de diciembre de 2026  
**Objetivo:** Identificar mejores prácticas reales de arquitectura, seguridad, UX, descargas, Java y recuperación ante errores para **Quantum Launcher** (launcher oficial de Quantum Network, no universal).

## 1. Tabla Comparativa de Launchers

| Launcher | Stack / Arquitectura | Auth Microsoft | Gestión de Java | Descargas / Modpacks | Seguridad destacable | Debilidades conocidas (GitHub / Reddit) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Modrinth App (Theseus)** | Rust backend (`app-lib`) + Vue.js sobre Tauri (WebView nativo) + SQLite | OAuth 2.0 oficial en navegador / WebView; tokens gestionados en backend | Auto-detección y descarga por versión MC (Java 8/17/21) | Formato `.mrpack`, CDN propio, descargas paralelas con SHA-1/SHA-512 | Superficie de ataque muy reducida (Tauri + capacidades mínimas, sin Node expuesto) | Rate limiting CDN (`429`), problemas de refresh token si reloj/DNS/Xbox App fallan |
| **Prism Launcher** | C++17 + Qt 6 nativo (MultiMC fork), GPL-3.0 | OAuth 2.0 nativo vía Qt Network sin exponer credenciales | Detección granular por instancia + descarga/asignación manual | Multi-fuente (Modrinth, CurseForge, FTB, Technic), instancias aisladas | Open-source auditable, huella RAM mínima, sin runtime Chromium/JVM | Problemas de caché de `accounts.json` / Xbox services deshabilitados en Windows debloated |
| **Minecraft Launcher (oficial)** | Wrapper nativo + Chromium/Electron wrapper (Store/UWP o Win32) | OAuth 2.0 Microsoft nativo integrado | Descarga aislada de runtimes Mojang (`java-runtime-*`) sin tocar `PATH` | Oficial Mojang, assets indexados por SHA-1 | Integración directa con Microsoft Store / Xbox Identity | Errores frecuentes `"Unable to locate Java runtime"`, corrupción parcial en `LocalCache` o bloqueos de antivirus |
| **CurseForge App** | Electron + React sobre ecosistema Overwolf | OAuth 2.0 en ventana Chromium embebida | Gestión por instancia desde backend | API CurseForge con resolución de dependencias | Firma comercial y distribución masiva | Alto consumo de RAM/CPU por Electron + Overwolf, telemetría y capa publicitaria |
| **ATLauncher** | Java nativo (Swing/JavaFX) | OAuth 2.0 vía HTTP client nativo | Requiere JVM previa para arrancar y gestiona runtimes por pack | Instalador multi-plataforma (Modrinth/CurseForge/packs propios) | Open-source | Dependencia de JVM local para bootstrap; fricción en saltos Java 8 → 17 → 21 |
| **GDLauncher (Carbon)** | Rust Core + SolidJS UI sobre Electron/Webview | OAuth 2.0 con redirección local | Auto-instalación gestionada en core | Sincronización rápida y resolución de dependencias en Rust | Offloading de I/O y parsing crítico al núcleo Rust | Complejidad de empaquetado híbrido y transición de legado Electron |
| **Technic Launcher** | Java escritorio | OAuth 2.0 moderno sobre base legacy | Históricamente dependía de Java del sistema | API Technic Platform / zips | Ecosistema veterano | Dificultad en transiciones Java 8 → 17/21 y errores de extracción sin recuperación clara |
| **FTB App** | Electron (anteriormente acoplado a Overwolf) | OAuth 2.0 Microsoft | Gestión automática por instancia (incl. Java 21) | API FTB / CurseForge | Actualización de packs gestionada | Huella Electron considerable; conflictos ocasionales de versión Java (`61.0` vs `65.0`) |
| **SKLauncher** | Cliente ligero multiplataforma | Soporta Microsoft y cuentas offline | Auto-descarga o asignación manual a Temurin/Liberica | Ligero, orientado a usuarios que buscan simplicidad | Rápido y liviano | No está especializado en un único servidor; riesgo para usuarios si se descarga de espejos no oficiales |
| **Helios Launcher (custom Cobblemon)** | Electron + manifiesto JSON remoto (`distribution.json`) | OAuth 2.0 Microsoft | Gestión automática de Java 21 para 1.21+ | Sincronización declarativa de mods/configs preservando `saves/` | Enfoque oficial de servidor único | Requiere añadir firma criptográfica de manifiestos, `safeStorage` fail-closed y rollback real |

## 2. Mejores Prácticas Adoptadas por Quantum Launcher (v2.6.0-alpha.1)

1. **Estándar de un solo propósito (estilo Helios / launchers oficiales de servidor):**
   - A diferencia de Prism/ATLauncher/Modrinth, el jugador de Quantum Network **no** necesita configurar loaders, versiones de Minecraft ni buscar mods. Solo: **Instalar → Iniciar sesión → JUGAR**.
2. **Aislamiento de credenciales y Fail-Closed (`safeStorage`):**
   - Siguiendo las recomendaciones oficiales de Electron (`safeStorage` con DPAPI en Windows, Keychain en macOS, Secret Service en Linux), **nunca** se guardan tokens en texto plano. Si el cifrado del SO no está disponible, falla de forma segura (`SECURE_STORAGE_UNAVAILABLE`).
3. **Integridad de doble capa (Ed25519 + SHA-256):**
   - Firma Ed25519 sobre el manifiesto canónico (clave privada siempre fuera del repositorio) + verificación estricta SHA-256/SHA-512/SHA-1 en streaming antes de mover cada archivo de `.part` a su ruta final.
4. **Descargas resilientes (inspirado en Modrinth / Theseus):**
   - Reanudación HTTP `Range` (`206 Partial Content`), verificación de espacio libre en disco (`checkDiskSpace`), backoff exponencial con jitter, cancelación segura vía `AbortController` y telemetría real (`%`, `MB/s`, `ETA`).
5. **Java 21 y Fabric 100% gestionados:**
   - Detección automática de Java 21 de 64 bits (evitando el clásico error `class file version 65.0 vs 61.0` reportado en Reddit), descarga automática de **Eclipse Temurin** desde Adoptium verificada por SHA-256, y opción de ruta manual avanzada.
6. **Recuperación de errores y Rollback:**
   - Snapshot ligero antes de actualizar el modpack; restauración automática si `syncPack` falla a mitad y botón manual **Revertir versión anterior**.

## 3. Fuentes Documentadas

- **Modrinth App (Theseus) — Arquitectura y código:** https://modrinth.com/app y https://github.com/modrinth/code
- **Prism Launcher — Arquitectura C++/Qt6 y documentación oficial:** https://prismlauncher.org/ y https://github.com/PrismLauncher/PrismLauncher
- **GDLauncher Carbon — Rust Core + SolidJS:** https://gdlauncher.com/
- **CurseForge / Electron footprint & security:** Documentación de Electron https://www.electronjs.org/docs/latest/api/safe-storage y https://www.electronjs.org/docs/latest/tutorial/security
- **Electron-Builder — Firma de actualizaciones y canales:** https://www.electron.build/auto-update
- **Microsoft Code Signing / Smart App Control:** https://learn.microsoft.com/windows/apps/develop/smart-app-control/code-signing-for-smart-app-control y https://signpath.org/terms
- **Cobblemon + Java 21 + Fabric best practices:** https://cobblemon.com/ y documentación de Adoptium API https://api.adoptium.net/
- **Helios Launcher (referencia para launchers de servidor único):** https://github.com/dscalzi/HeliosLauncher
- **Reportes comunitarios recurrentes (Reddit `r/feedthebeast`, `r/Minecraft`, `r/SKlauncher`):** fallos de `"Unable to locate Java runtime"`, desalineación de bytecode Java 17 (`61.0`) vs Java 21 (`65.0`), rate-limiting `429` en CDNs y errores de refresh token de Xbox Live/Microsoft.
