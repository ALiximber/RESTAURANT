# ADR 003 — Infraestructura de red local segura (Fase 5.1)

## Contexto

MesaCloud Local 0.4.0 opera como monolito modular local sobre Electron, React, TypeScript y SQLite (`node:sqlite` en modo WAL y `synchronous = FULL`). Los módulos de catálogo, pedidos, caja, comprobantes, mesas, comandas, cocina digital y división de cuentas ya validan permisos, concurrencia optimista e idempotencia transaccional a través de `LocalApi` y `OperationGate`.

La Fase 5.1 incorpora conectividad en red local (LAN) para dispositivos secundarios (tablets de meseros, pantallas de cocina y terminales auxiliares dentro del restaurante) sin depender de internet ni duplicar la base de datos.

## Decisiones arquitectónicas y de seguridad

### 1. Fuente única de verdad y reutilización de dominio

- **SQLite exclusivo en el equipo principal.** Los dispositivos secundarios no almacenan bases SQLite secundarias ni ejecutan lógica financiera local desconectada. Toda operación confirmada ocurre en la instancia principal mediante `OperationGate` → `LocalApi` → `FoundationService` / `AuthService`.
- **Lista blanca de operaciones LAN.** El servidor LAN únicamente traduce peticiones autenticadas hacia los canales operativos autorizados (`authState`, `login`, `logout`, `changePassword`, `status` saneado, `posCatalog`, `floorPlan`, `floorWrite`, `getOrder`, `orderHistory`, `changeOrder`, `prepPage`, `prepEvents`, `prepWrite`, `kdsBoard`, `kdsSummary`, `kdsAlerts`, `cashDesk`, `checkout`, `splitBill`, `cashWrite`, `salesHistory`, `receipt`, `dashboard`, `printReceipt`).
- **Operaciones exclusivas del equipo físico principal.** El alta inicial (`bootstrap`), la recuperación del propietario (`recoverOwner`, `rotateRecovery`), la gestión de usuarios, el catálogo, la configuración fiscal/comercial, las reglas de estaciones de cocina, la configuración de impresoras, el actualizador y la propia administración LAN (`lan:*`) están prohibidos desde el transporte LAN (`FORBIDDEN`).

### 2. Servidor deshabilitado por defecto y aislamiento estricto de interfaces

- `lan_config.enabled` inicia en `0` en toda instalación nueva o migrada desde el esquema 12.
- Solo el rol `owner` (permiso `lan.manage`) puede activar/desactivar el servidor, definir el puerto (`1024..65535`) y seleccionar las interfaces IPv4 autorizadas.
- El validador de red acepta únicamente direcciones IPv4 privadas RFC 1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) y, cuando el propietario la incluye explícitamente para pruebas o diagnóstico local, `127.0.0.1`. Rechaza comodines (`0.0.0.0`, `::`), direcciones públicas, CGNAT (`100.64.0.0/10`) y enlace local automático (`169.254.0.0/16`).
- Se crea un `https.Server` independiente por cada dirección IP autorizada. Las interfaces no autorizadas no tienen socket abierto en el sistema operativo. Adicionalmente, al recibir una conexión se verifica que la IP remota pertenezca a la misma subred IPv4 de la interfaz local receptora.

### 3. PKI local verificable y TLS obligatorio

- No se confía en la privacidad del Wi-Fi como control único ni se deshabilita jamás la verificación de certificados (`rejectUnauthorized: true`, TLS mínimo `TLSv1.2`).
- Al inicializar el subsistema TLS se genera en `%APPDATA%\...\tls\` una **Autoridad Certificadora Raíz local** por instalación (`MesaCloud Local Root CA`, ECDSA P-256, `basicConstraints = CA:TRUE, pathlen:0`) y un **certificado hoja del servidor** firmado por esa CA (`ECDSA P-256`, validez de 365 días ≤ límite de 398 días exigido por iOS/Android/navegadores, `extendedKeyUsage = serverAuth`, `subjectAltName` con las IPs autorizadas).
- La clave privada de la CA y la clave privada del servidor nunca salen del equipo principal ni se exponen por IPC, API o registros.
- Para que un dispositivo secundario establezca una sesión HTTPS/WSS confiable debe instalar primero el certificado público `mesacloud-local-ca.crt` y comprobar su huella SHA-256 contra la pantalla **Red local** del equipo principal. Sin esa instalación, el navegador o cliente TLS rechazará legítimamente la conexión.

### 4. Autenticación de doble capa: dispositivo emparejado + sesión por usuario

1. **Emparejamiento autorizado en dos pasos:**
   - El propietario abre una ventana temporal de emparejamiento (10 minutos) en el equipo principal; SQLite solo guarda el resumen SHA-256 del código efímero.
   - El dispositivo secundario envía su alias y el código sobre HTTPS (`POST /api/lan/v1/pair/request`), quedando en estado `pending` con un código corto de verificación visual.
   - El propietario revisa la solicitud en el equipo principal y pulsa **Autorizar equipo**, pasando el registro a `active` en una transacción `BEGIN IMMEDIATE` auditada.
   - El dispositivo canjea por única vez su token de enrolamiento (`POST /api/lan/v1/pair/claim`) y recibe su `deviceId` y un secreto aleatorio de 256 bits (cuyo único rastro en SQLite es `secret_digest` SHA-256 comparado con `timingSafeEqual`).
2. **Sesión individual de usuario:**
   - Sobre un dispositivo `active`, cada operador se autentica con su cuenta (`AuthService` con contexto `lan:<sessionId>`). Las sesiones residen únicamente en memoria, expiran por inactividad (30 min) o duración máxima (8 h) y respetan cambios de rol, contraseña o baja de usuario.
   - Revocar un dispositivo (`status = 'revoked'`) o desactivar LAN limpia inmediatamente sus sesiones en `AuthService` y cierra sus conexiones WebSocket activas.

### 5. Protección HTTP, CSRF, límites y registro de accesos

- Solicitudes mutantes desde navegador exigen simultáneamente: origen idéntico autorizado (`Origin` en la lista de `https://<ip>:<puerto>`), `Sec-Fetch-Site` compatible (`same-origin`), cookie `__Host-` / `Secure; HttpOnly; SameSite=Strict` y cabecera `X-MesaCloud-CSRF` validada en tiempo constante contra la sesión o dispositivo. No se habilita CORS cruzado.
- Cuerpo máximo de `64 KiB`, rutas cerradas sin acceso a archivos arbitrarios y cabeceras `Strict-Transport-Security`, `Content-Security-Policy`, `X-Frame-Options: DENY` y `X-Content-Type-Options: nosniff`.
- Limitación de intentos por IP y global en `lan_throttle` para emparejamiento y fallos de credenciales de dispositivo/sesión, complementando `auth_throttle`.
- `lan_access_log` conserva eventos de conexión, emparejamiento, rechazos de origen/CSRF/TLS lógico y revocaciones sin registrar secretos, contraseñas ni tokens.

### 6. Tiempo real post-commit, reconexión e idempotencia ante fallos

- El canal `WSS` (`/api/lan/v1/ws`) exige dispositivo `active`, sesión válida y origen permitido antes de completar `101 Switching Protocols`.
- Las señales de cambio (`order.*`, `floor.updated`, `prep.created`, `prep.updated`, `prep.ready`, `cash.updated`, `kds.updated`) se publican **exclusivamente después** de confirmar la transacción SQLite. Nunca incluyen importes ni datos de otros meseros; antes de despachar cada evento se revalida el estado del dispositivo, la sesión y el alcance del rol/pedido.
- Cada mensaje incluye `serverBootId` y un contador monotónico `seq`. Tras una desconexión o reinicio del servidor principal, el cliente reconecta con retroceso exponencial, detecta saltos de secuencia o cambio de `serverBootId` y reconcilia el estado consultando sus vistas autorizadas.
- Si una petición pierde conexión antes de recibir confirmación del servidor, el cliente secundario informa que no hubo confirmación y conserva el mismo `requestId` / `operationId` para reintento idempotente. Si el equipo principal se apaga, los clientes secundarios quedan explícitamente fuera de servicio hasta que el servidor vuelva a iniciar.

### 7. Firewall de Windows bajo autorización explícita

- Activar LAN no modifica silenciosamente el Firewall de Windows.
- Solo cuando el propietario lo autoriza explícitamente, el módulo de firewall crea o actualiza la regla entrante `MesaCloudLocal-LAN-In` restringida a `Direction=Inbound`, `Action=Allow`, `Protocol=TCP`, `Profile=Private`, `RemoteAddress=LocalSubnet`, `LocalPort=<puerto>`, `LocalAddress=<IPs autorizadas>` y `Program=<ejecutable>`. Nunca habilita el perfil `Public` ni desactiva el firewall del sistema.
