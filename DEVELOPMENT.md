# Desarrollo

## Preparación y recarga

Windows x64, Node >=22.12, npm y Git. `npm.cmd ci` instala las versiones de `package-lock.json`. No modificar la política PowerShell para ejecutar npm.

`npm.cmd run dev` inicia Vite en `127.0.0.1:5173` y Electron. React/CSS usan HMR; main, preload, application, domain, shared y persistencia se recompilan y reinician mediante un supervisor. Compila antes de cerrar, agrupa cambios y espera el cierre de SQLite. Los errores de compilación conservan la aplicación anterior. Detener con Ctrl+C. Dependencias y configuración del supervisor requieren relanzar el comando.

Perfil separado: `%APPDATA%\MesaCloud Local Development`. Los datos confirmados sobreviven; una recarga completa puede perder borradores y el reinicio obliga a iniciar sesión. No abrir index.html en el navegador: las funciones locales requieren el preload de Electron.

En el arranque, la terminal confirma que Vite entregó la entrada del renderer y Electron informa de la visualización de BrowserWindow. El supervisor muestra las rutas que cambiaron de contenido antes de cada recompilación. React y CSS se actualizan en la ventana existente. Los errores de carga, preload y consola del renderer se muestran en la terminal de desarrollo.

## Comandos

| Comando | Resultado |
| --- | --- |
| `npm.cmd run dev` | Vite HMR y reinicio controlado de Electron |
| `npm.cmd run typecheck` | TypeScript estricto |
| `npm.cmd test` | Vitest en el Node de Electron, SQLite real |
| `npm.cmd run test:e2e` | Build y Playwright sobre Electron |
| `npm.cmd run check` | Tipos, unitarias/integración y E2E |
| `npm.cmd run test:dev` | Edición real temporal de React/CSS/main/preload, HMR, reinicios y error de compilación |
| `npm.cmd run build` | Bundles main/preload/renderer y recursos |
| `npm.cmd run pack` | Windows ejecutable en directorio, sin publicar |
| `npm.cmd run dist:win` | Instalador NSIS x64, sin publicar |
| `npm.cmd run test:packaged` | E2E contra win-unpacked, perfil aislado |
| `npm.cmd run test:updates:build` | Dos versiones NSIS de producto de prueba separado |
| `npm.cmd run test:updates:live` | Feed loopback, descarga, autorización, actualización real y conservación de datos |
| `npm.cmd run release:prepare -- stable` | Preparación local de release comercial; exige configuración y firma, no publica |

No editar los archivos observados durante `test:dev`; la prueba los modifica temporalmente y restaura solo si todavía contienen su propia modificación. La instalación inicial de dependencias/runtime requiere internet. Playwright usa Chromium integrado en Electron, sin descargar otro navegador.

## Arquitectura y cambios

Todos los transportes deben pasar por `LocalApi`; obtener la identidad del contexto confiable de main, nunca de un actor enviado por React. Comprobar permisos y validar Zod en backend. Las mutaciones pasan por `OperationGate`; el instalador adquiere mantenimiento exclusivo. La futura Fase 3 debe conectar actividad real de pedidos/caja/cobros al guard antes de habilitar reinicios de ese esquema.

Migraciones actuales: 001 fundamentos, 002 autenticación/configuración y 003 permiso de actualización. Nunca editar una migración aplicada. Agregar la siguiente al catálogo en `database.ts`; build copia los SQL versionados. Probar migración de datos previos, rollback de fallo y rechazo de esquema futuro.

Contratos y formatos en `src/shared`, casos de uso en `src/application`, adaptadores en `src/infrastructure`. Reutilizar componentes y tokens de [diseño](docs/DESIGN_SYSTEM.md). Importes en centavos enteros; futuras transacciones financieras idempotentes. SQL parametrizado y auditoría/outbox atómicos. No sembrar demostraciones en perfiles reales.

## Diagnóstico y secretos

Errores: `%APPDATA%\MesaCloud Local[ Development]\logs\main.log`. No registrar contraseñas ni credenciales. Falta rotación de logs para operación comercial.

`--mesacloud-test-profile=<ruta absoluta>` selecciona un perfil aislado. Nunca usar datos reales. El modo de actualización local-test exige además una versión `-test.N`; no lo acepta 0.2.0. Ver [UPDATES](docs/UPDATES.md).

Git está inicializado; no se creó commit porque no hay identidad de autor configurada. No se cambió la identidad Git del usuario. `.gitattributes` conserva LF para checksums SQL. `config/updates.json`, certificados y claves privadas están excluidos; no almacenar secretos en fuentes, recursos o artefactos publicables.
