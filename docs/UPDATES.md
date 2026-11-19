# Desarrollo y actualizaciones

## Desarrollo sin instaladores

```powershell
npm.cmd ci
npm.cmd run dev
```

En entornos donde `npm` no esté bloqueado por PowerShell también funciona `npm run dev`. No cambia la política de ejecución del sistema.

Vite sirve React solo en `127.0.0.1:5173`, con HMR y nonce CSP. Cambios en React/CSS se reflejan en la ventana; Fast Refresh conserva estado cuando el módulo es una frontera compatible. Los cambios de módulos compartidos pueden requerir recarga completa.

El supervisor `scripts/dev.mjs` vigila main, preload, casos de uso, dominio, contratos y persistencia/migraciones. Agrupa cambios durante 250 ms, compila y solicita cierre por IPC al proceso de desarrollo; después arranca una sola instancia. SQLite se cierra en `before-quit`. Un error de compilación no cierra la aplicación anterior. Hay un límite de 8 segundos antes de terminar el proceso de desarrollo si no responde. Las sesiones se cierran al reiniciar; no guardar cambios de formulario antes del reinicio puede perder el borrador, pero los datos confirmados permanecen.

El perfil de desarrollo sigue separado: `%APPDATA%\MesaCloud Local Development`. No se reutiliza el perfil operativo. No editar migraciones ya aplicadas: agregar otra versión. Cambios en dependencias, configuración del supervisor o variables de entorno requieren volver a ejecutar `dev`.

`npm.cmd run test:dev` arranca el supervisor real con un perfil aislado, modifica temporalmente un componente y CSS, comprueba HMR sin perder el formulario, modifica main/preload y comprueba reinicio con persistencia. También introduce un error sintáctico y verifica que la aplicación anterior permanece activa. Restaura los archivos al terminar, siempre que no hayan recibido cambios ajenos a la prueba. Ejecutar esta prueba sin editar simultáneamente esos archivos.

## Diseño del actualizador

Se conserva Electron + NSIS + SQLite. `electron-updater` 6.8.11 implementa transporte, progreso y ejecución de NSIS. Se usa el proveedor **generic**, compatible con un servidor estático HTTPS, almacenamiento de objetos o una CDN que sirva los archivos. No se contrató, configuró ni publicó ningún servicio externo.

El proveedor documentado en [electron-builder v26](https://www.electron.build/v26/docs/publish/) es un transporte. MesaCloud añade una política explícita de confianza y mantenimiento:

1. Consultar `manifest.json` y validar firma Ed25519 con una clave pública fijada en el paquete.
2. Exigir versión, canal, nombre, tamaño y SHA-512 iguales a `latest.yml` (estable) o `beta.yml` (pruebas).
3. Descargar únicamente por acción del propietario; notificar progreso.
4. Verificar SHA-512 y firma Authenticode válida con Subject exacto autorizado en producción.
5. Exigir confirmación de reinicio del propietario y la misma versión descargada.
6. Bloquear escrituras durante mantenimiento y rechazar si hay operaciones en curso.
7. Volver a verificar el instalador, crear respaldo online de SQLite y validar integridad/FKs y checksum.
8. Revalidar autorización y ejecutar el instalador. Un cierre normal **no** instala: `autoInstallOnAppQuit=false`.

No se permiten downgrades ni instaladores web. La descarga diferencial está deshabilitada inicialmente para simplificar la verificación y las pruebas. El renderer no hace peticiones remotas; el actualizador usa una partición de red separada restringida a los orígenes configurados. Los manifiestos no siguen redirecciones y están limitados a 64 KiB. Se comprueba una actualización al arrancar después de 20 s y luego cada 6 horas, solo si la distribución está habilitada. La descarga y el reinicio nunca son automáticos.

Los errores de conexión, firma, integridad o disco dejan disponible la operación local. Las sesiones viven únicamente en main, y el polling del actualizador no extiende la inactividad de la sesión.

## Configuración comercial pendiente

Copiar `config/updates.example.json` a `config/updates.json` y completar **antes de construir**:

- `enabled: true`, `mode: "production"`.
- `feeds.stable` y `feeds.beta`: directorios HTTPS distintos, sin usuario, contraseña ni tokens en la URL.
- `publicKeyPem`: clave pública Ed25519 del responsable de distribución.
- `publisherSubjects`: Subjects completos y exactos de los certificados Authenticode autorizados.
- `defaultChannel`: `stable` para clientes operativos.

El archivo local está excluido de Git; solo contiene configuración pública. Nunca poner la clave privada en este archivo, en `dist`, `build` ni recursos del instalador. Se requiere un certificado de firma Windows y credenciales de su almacén/servicio. `CSC_LINK` y `CSC_KEY_PASSWORD`, si se usan, deben venir del entorno protegido de CI; no de archivos versionados. Una cadena de confianza no verificable bloquea el instalador. No se probó una firma comercial válida porque no se proporcionó certificado.

```powershell
npm.cmd run release:prepare -- stable
# Exige firma de código; prepara localmente y usa publish: never.
node scripts/sign-update.mjs <instalador.exe> <directorio-feed> <version> stable <version-minima> <ruta-clave-privada.pem>
```

Para beta, usar `beta` en ambos pasos y una versión prerelease apropiada. El firmador genera `manifest.json` y el YAML del proveedor y copia el instalador al feed. No sube archivos. Publicar requiere autorización explícita del usuario; subir primero el instalador y los metadatos, y cambiar el manifiesto al final de manera atómica. Conservar versiones anteriores; no reutilizar un nombre de versión para bytes diferentes.

El paso de firma Ed25519 es una herramienta offline propia y separada del emisor de licencias futuro. No hay claves privadas de producción en el proyecto. La rotación de clave pública requiere una versión puente confiable; no hay rotación remota automática implementada.

## Prueba real sin servicios externos

```powershell
npm.cmd run test:updates:build
npm.cmd run test:updates:live
```

Se construyen versiones `0.2.1-test.1` y `0.2.1-test.2` de **MesaCloud Update Test**, con AppId distinto del producto. El servidor escucha solo en `127.0.0.1`. Se genera una clave Ed25519 efímera fuera del feed y del instalador. Este modo exige simultáneamente versión `-test.N`, perfil aislado y configuración de prueba; una versión normal no acepta activar ese modo por argumentos.

Se instala test.1 en `artifacts`, se descarga test.2, se rechazan manifiesto/metadatos/archivo alterados, se verifica que cerrar sin autorizar no instala, se confirma el reinicio desde la UI y se reabre test.2 conservando SQLite, propietario e identidad. Se apaga el servidor y se verifica guardado local. El producto de prueba se desinstala al terminar; la evidencia queda en `artifacts/update-live-*/results.json` y su perfil aislado.

Las pruebas locales validan autenticidad por Ed25519 y omiten Authenticode **solo en ese modo acotado**. La prueba negativa de Authenticode rechaza un archivo no firmado. Esto no acredita la cadena real del certificado comercial, SmartScreen, un CDN público, redes corporativas ni una migración futura del POS.

## Respaldo y protección operativa

Los snapshots previos viven en `%APPDATA%\MesaCloud Local\backups\updates`, junto con versión origen/destino, esquema y SHA-256. Se usa `node:sqlite.backup` sobre la conexión abierta, no copia indiscriminada del archivo WAL. Las pruebas abrieron un snapshot y recuperaron registros reales. Esta función no sustituye todavía el módulo general de respaldos programados/importación/restauración.

Esta fase no tiene ventas activas porque el POS aún no existe. `OperationGate` bloquea operaciones de escritura pendientes y un esquema financiero futuro desconocido bloquea instalación. **La Fase 3 deberá registrar su actividad de pedidos/cobros/caja en ese guard antes de autorizar actualizaciones de ese esquema.** No modificar esa comprobación a `false` para habilitar una actualización.

No hay rollback automático de binario o datos, y no se promete protección frente a un corte eléctrico durante NSIS. Si una migración falla, su transacción revierte y los archivos se conservan. Para recuperación: cerrar MesaCloud, conservar la base dañada completa y los snapshots, validar una copia compatible antes de restaurar con autorización explícita. Nunca abrir una base migrada con un binario anterior ni sobrescribir datos automáticamente.

Una instalación 0.1.0 no tiene este actualizador; requiere una primera actualización manual autorizada para incorporarlo. No se actualizó la instalación real del usuario durante estas pruebas.
