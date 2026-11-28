# Seguridad de MesaCloud Local 0.5.0-alpha.1

## Controles implementados

Renderer aislado y sandbox, IPC con origen/frame/ventana exactos, API limitada y validación backend. SQL parametrizado, migraciones verificadas, control de versión y transacciones reales.

Alta única del propietario; contraseñas de 12–128 caracteres, scrypt N=131072/r=8/p=1, sal aleatoria y comparación constante. No hay credenciales por defecto. Limitación persistente: 5 intentos por cuenta y 20 globales por ventana de 15 minutos. Respuesta de acceso fallido genérica y derivación equivalente para usuario inexistente. Cambios de permisos/contraseña revocan sesiones; sesiones en memoria con límites de inactividad y duración absoluta.

Permisos comprobados en LocalApi/AuthService. El gerente no puede elevar roles ni administrar propietarios/gerentes. Protección transaccional del último propietario. Auditoría con actor y outbox sin contraseñas ni hashes.

El actualizador exige firma Ed25519 del manifiesto y Authenticode en producción, además de tamaño/SHA-512. No descarga ni instala sin acción; no instala al cerrar normalmente. Se valida de nuevo y crea snapshot antes del reinicio autorizado. Configuración por defecto deshabilitada. [Modelo de confianza](UPDATES.md).

## Dependencias

Auditoría ejecutada el 2026-11-18: `npm audit --omit=dev` reportó **0 vulnerabilidades**. Esto no demuestra ausencia de vulnerabilidades en la aplicación.

La auditoría completa conserva 12 entradas altas derivadas de picomatch en herramientas de desarrollo/build: [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf). No aceptar globs de fuentes no confiables ni aplicar audit fix --force sin revisar compatibilidad. Revalidar la corrección disponible antes de distribuir. Minimatch mantiene override ^11.0.9, verificado con build y pruebas. No se actualizaron componentes mayores innecesariamente para añadir el actualizador.

## Límites y pendientes

- La clave offline contiene 256 bits aleatorios. SQLite conserva su resumen SHA-256. La comparación usa tiempo constante. El alta la muestra una vez. Un propietario autenticado puede reemplazarla confirmando su contraseña. El restablecimiento exige un único propietario activo, verifica la cuenta y la clave y consume la clave en la transacción que cambia la contraseña y audita el evento.
- Quien posea la clave y acceso a la aplicación puede recuperar la cuenta. Custódiala fuera del equipo. Perder tanto la contraseña como la clave deja sin recuperación integrada al propietario único. Las cuentas migradas deben generar la primera clave con su contraseña vigente. Un respaldo anterior puede contener credenciales y resúmenes anteriores, por lo que requiere la misma protección que la base activa.
- SQLite no está cifrado. Un administrador de Windows puede leer/modificar archivos; el control de acceso protege las funciones de la aplicación, no sustituye permisos/cifrado del equipo.
- Falta rotación/conservación de logs, respaldo programado y restauración operativa. El snapshot previo a actualización no sustituye este módulo.
- Falta configurar y probar una firma Authenticode comercial válida, hospedaje HTTPS, credenciales protegidas y matriz de Windows limpio. No hay claves privadas comerciales en el repositorio.
- La API node:sqlite del runtime seleccionado sigue siendo experimental. Validar cada cambio de runtime/migración.
- El permiso `cash.work` controla la consulta y operación de caja. `cash.supervise` habilita correcciones y movimientos manuales con motivo. La preparación de actualizaciones comprueba los pedidos, los turnos abiertos y las escrituras en curso.
- El permiso `lan.manage` (exclusivo del propietario) controla la activación del servidor LAN, la selección de interfaces privadas RFC 1918, el emparejamiento y revocación de dispositivos, la rotación de certificados y la autorización explícita de la regla privada de Firewall de Windows.
- En modalidad LAN se exige TLS ≥ 1.2 con validación activa (`rejectUnauthorized: true`) frente a la CA raíz de la instalación (`mesacloud-local-ca.crt`), doble credencial (dispositivo emparejado autorizado + sesión individual por usuario), verificación de `Origin`/`Sec-Fetch-Site`, token CSRF en tiempo constante para sesiones de navegador, lista blanca estricta de operaciones operativas sin exponer SQLite ni rutas del sistema, limitación de intentos en `lan_throttle` y bitácora sin secretos en `lan_access_log`. Consulta [ADR 003](decisions/003-lan-security.md) y [configuración LAN](LAN_SETUP.md).
- Licencias offline aún pendientes. No hay procesamiento bancario ni facturación fiscal implementados.

No se publicó el proyecto ni se modificó la instalación operativa del usuario durante las pruebas.
