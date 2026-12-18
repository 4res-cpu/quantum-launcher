# Firma de código de Quantum Launcher para Windows

## Estado

El flujo actual `.github/workflows/compilar.yml` de la versión 2.5.8 compila NSIS y portable con electron-builder, sin credenciales configuradas de firma Windows en el paso de compilación. No hay un certificado autorizado disponible para esta tarea. Este documento y el verificador son preparación: todavía **no** hay una firma emitida ni se ha alterado el flujo de publicación.

## Ruta recomendada

1. Solicitar evaluación a [SignPath Foundation](https://signpath.org/apply.html) para **el launcher**, cuyo repositorio es público y declara MIT. El launcher descarga contenido de terceros (incluidos mods con otras licencias); declarar esto de forma transparente. No se solicita firmar los mods ni incluir su código privado. La aceptación y configuración del proyecto dependen de SignPath.
2. Si no se acepta, consultar previamente la elegibilidad y el precio de [Certum Open Source Code Signing in the Cloud](https://shop.certum.eu/open-source-code-signing-on-simplysign.html) u otro proveedor de CA públicamente confiable. Verificar requisitos de identidad, licencia y firma de terceros antes de contratar. No exportar claves privadas ni guardar tokens/certificados privados en este repositorio.
3. Alternativa: distribución MSIX mediante Microsoft Store (la tienda firma los paquetes MSIX después de su certificación). Requiere revisar la compatibilidad del launcher con el empaquetado y la actualización por Store. No firma el EXE NSIS existente.
4. Para publicación directa, no sirve un certificado autofirmado de pruebas como solución al aviso de confianza de Windows.

Fuentes de referencia:
- https://signpath.org/terms
- https://docs.signpath.io/trusted-build-systems/github
- https://learn.microsoft.com/windows/apps/develop/smart-app-control/code-signing-for-smart-app-control
- https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options
- https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart

## Integración una vez aprobado el proveedor

- Mantener la compilación actual de Linux y macOS.
- Firmar los binarios propios de Windows y el desinstalador en el momento correcto del empaquetado NSIS, además del instalador y portable finales; mantener las firmas válidas de bibliotecas de terceros. Configurar el proveedor según su documentación y comprobar la instalación real en Windows.
- Separar compilación y publicación para Windows. Generar o recalcular de forma compatible los metadatos de electron-updater, hashes y blockmaps a partir de los artefactos **finales firmados**. Firmar un instalador ya publicado cambiaría el hash y puede romper las actualizaciones.
- Publicar solamente los artefactos definitivos después de verificar las firmas y su publicador. Las builds locales de desarrollo pueden seguir siendo no firmadas, pero no deben presentarse como releases firmadas.
- Los secretos y permisos de firma deben estar restringidos al pipeline de producción. No incluir secretos en el código fuente, artefactos, logs, archivos de configuración publicados o repositorios públicos.

### Verificación de distribución en Windows

Desde la raíz del repositorio, tras la compilación y firma:

```powershell
.\tools\verificar-firma-windows.ps1 -ExpectedPublisher 'NOMBRE ACORDADO CON EL PROVEEDOR'
```

El script valida la aplicación desempaquetada, el instalador y la versión portable: firma válida según Windows, publicador esperado, sello de tiempo y SHA-256. Si el proveedor devuelve una aplicación firmada extraída en otro directorio, indicar su ruta mediante `-AppExecutable`. No sustituye la comprobación de los binarios internos del instalador ni la prueba del actualizador.

Comprobar adicionalmente instalación limpia, desinstalación, actualización automática desde una versión anterior y compatibilidad con Smart App Control activado. SmartScreen puede seguir mostrando avisos en algunos casos hasta que se establezca reputación del publicador.

## Solicitud inicial (borrador)

Hello, we maintain Quantum Launcher, an Electron-based Minecraft launcher. Its launcher source is publicly available under MIT, and Windows NSIS/portable builds are published through GitHub Actions. The application downloads separate third-party Minecraft mods and game resources, some of which have independent or proprietary licenses. We are seeking signing for our own launcher executables only, and would like to confirm eligibility under your program before setting up signing.

Source: https://github.com/4res-cpu/quantum-launcher
Releases: https://github.com/4res-cpu/quantum-launcher/releases
