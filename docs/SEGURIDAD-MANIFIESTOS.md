# Seguridad de Manifiestos, Firmas Ed25519 y Credenciales

## 1. Almacenamiento Seguro de Credenciales (Microsoft OAuth)

- Quantum Launcher utiliza **Electron `safeStorage`**:
  - **Windows:** DPAPI (vinculado a la cuenta del usuario de Windows).
  - **macOS:** Keychain del sistema.
  - **Linux:** Secret Service (`libsecret` / KWallet / GNOME Keyring).
- **Política Fail-Closed:**
  - Si `safeStorage.isEncryptionAvailable()` devuelve `false`, el launcher **se niega a guardar tokens de Microsoft en texto plano** (`SECURE_STORAGE_UNAVAILABLE`).
  - Los tokens heredados con prefijo `p:` detectados en `cuentas.json` se re-cifran automáticamente si `safeStorage` está disponible; de lo contrario, se purgan y se exige nuevo inicio de sesión.
  - Todos los logs, errores IPC, consola y reportes técnicos pasan por `redactSecrets()`.

## 2. Firma Criptográfica Ed25519 de Manifiestos

### Generar par de claves (SIEMPRE fuera del repositorio)

```bash
node tools/firmar-manifiesto.js --keygen --out-dir C:\claves-quantum-seguras
```

- **Clave privada (`quantum-manifest-private.pem`):** **NUNCA** subir a Git. Guardarla en un gestor de contraseñas y/o en GitHub Actions Secrets (`QUANTUM_MANIFEST_PRIVATE_KEY`). `.gitignore` ya ignora `*.pem`, `*.key` y `.env`.
- **Clave pública (`quantum-manifest-public.pem`):** pegar su contenido en `evento.config.json` → `seguridad.clavePublicaManifest` y activar `seguridad.exigirFirma: true` cuando `quantum-datos/manifest.json` esté firmado.

### Firmar un manifiesto al publicar

```bash
# Opción A: publicando un nuevo .mrpack
node tools/publicar-modpack.js Quantum_Network_0.9.7.mrpack \
  --version network-0.9.7 \
  --url https://github.com/4res-cpu/quantum-datos/releases/download/modpack-network-0.9.7/Quantum_Network_0.9.7.mrpack \
  --launcher-version 2.6.0-alpha.1 \
  --canal alpha \
  --private-key-file C:\claves-quantum-seguras\quantum-manifest-private.pem

# Opción B: firmar un manifest.json existente usando variable de entorno
set QUANTUM_MANIFEST_PRIVATE_KEY=...
node tools/firmar-manifiesto.js --sign manifest.json --key-id quantum-2026
```

### Verificar un manifiesto

```bash
node tools/firmar-manifiesto.js --verify manifest.json --public-key-file C:\claves-quantum-seguras\quantum-manifest-public.pem
```

## 3. Verificación SHA-256 de Archivos

- Cada modpack y cada mod en `modrinth.index.json` se verifica por hash en streaming antes de moverlo de `.part` a su ruta final.
- Si el manifiesto no contiene ningún hash (`sha256`, `sha512` o `sha1`), el launcher aborta la descarga.
- Cada release de Quantum Launcher incluye `dist/SHA256SUMS.txt` generado con `node tools/generar-checksums.js`.
