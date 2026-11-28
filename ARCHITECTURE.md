# Arquitectura

## Infraestructura de red local segura en el esquema 13 (Fase 5.1)

El servidor LAN permanece **deshabilitado por defecto** (`lan_config.enabled = 0`) y solo una cuenta con permiso `lan.manage` (`owner`) puede activarlo, configurar el puerto (`1024..65535`, excluyendo `5173`) o elegir las interfaces IPv4 autorizadas. El módulo de red rechaza direcciones comodín (`0.0.0.0`, `::`), públicas, CGNAT (`100.64.0.0/10`) y APIPA (`169.254.0.0/16`), admitiendo únicamente rangos privados RFC 1918 y `127.0.0.1` cuando el propietario la selecciona explícitamente. Se instancia un `https.Server` independiente por cada IP autorizada y se comprueba en cada conexión que `remoteAddress` pertenezca a la misma subred IPv4.

No existe base de datos secundaria en tablets ni replicación entre pares: toda operación entra a la instancia principal mediante `OperationGate` → `LocalApi` → `FoundationService` / `AuthService` sobre la misma conexión SQLite (`BEGIN IMMEDIATE`, WAL, `synchronous = FULL`). El transporte LAN expone únicamente la lista blanca operativa (`authState`, `login`, `logout`, `changePassword`, `status` saneado sin rutas ni `installationId`, `posCatalog`, `floorPlan`, `floorWrite`, `getOrder`, `orderHistory`, `changeOrder`, `prepPage`, `prepEvents`, `prepWrite`, `kdsBoard`, `kdsSummary`, `kdsAlerts`, `cashDesk`, `checkout`, `splitBill`, `cashWrite`, `salesHistory`, `receipt`, `dashboard`, `printReceipt`). Quedan bloqueados en LAN el alta inicial, la recuperación del propietario, usuarios, catálogo, restaurante, reglas de cocina, impresoras, auditoría, actualizador y la propia administración LAN.

`LocalPkiStore` mantiene en `userData/tls/` una CA raíz ECDSA P-256 por instalación (`CA:TRUE, pathlen:0`) y emite certificados hoja (`CA:FALSE`, `serverAuth`, vigencia de 365 días, `subjectAltName` con las IPs autorizadas). La validación TLS (`rejectUnauthorized: true`, `TLSv1.2` mínimo) nunca se deshabilita. La conexión secundaria solo se considera autenticada cuando el dispositivo instala `mesacloud-local-ca.crt` y verifica su huella SHA-256.

El acceso remoto exige dos capas independientes: (1) credencial persistente de dispositivo (`lan_device.status = 'active'`, obtenida tras ventana temporal de emparejamiento con código en SHA-256, aprobación explícita del propietario en el equipo principal y canje único de `enrollment_digest` por `secret_digest` comparado con `timingSafeEqual`) y (2) sesión individual en memoria por usuario (`AuthService` bajo contexto `lan:<sessionId>`). Las peticiones de navegador exigen `Origin` autorizado, `Sec-Fetch-Site` compatible, cookies `__Host-` (`Secure; HttpOnly; SameSite=Strict`) y cabecera `X-MesaCloud-CSRF`. `lan_throttle` limita intentos por IP y globales; `lan_operation` garantiza idempotencia por `operationId` ante cortes de red; `lan_access_log` registra actividad sin secretos.

El canal `WSS` (`/api/lan/v1/ws`) exige dispositivo activo y sesión válida antes de completar `101 Switching Protocols`. `KitchenChanges` emite señales con secuencia monotónica (`seq`) únicamente después del `COMMIT` de SQLite, sin importes ni datos de otros meseros; `LanServer` filtra cada evento por rol y propiedad del pedido antes de enviarlo. Al revocar un dispositivo o desactivar LAN se cierran de inmediato sus sesiones y sockets. El gestor de Firewall de Windows actúa solo bajo confirmación explícita del propietario y restringe la regla `MesaCloudLocal-LAN-In` a `Profile=Private`, `RemoteAddress=LocalSubnet`, puerto, IPs privadas autorizadas y ejecutable local. Ver [ADR 003](docs/decisions/003-lan-security.md) y [guía LAN](docs/LAN_SETUP.md).

## División y cierre de servicio en el esquema 12

La apertura de una base anterior pasa por el respaldo de SQLite con SHA-256, comprobación de integridad y claves foráneas. La migración 012 agrega asignaciones, vínculos y comprobantes individuales. Conserva los folios, el diario de caja, los tickets y los lotes de preparación existentes.

`split_plan` fija el modo y la solicitud confirmada. `split_part` conserva cantidades, variantes, extras, precios e impuestos por tasa. Para repartir una línea, el dominio usa el importe ya calculado por el POS con el descuento vigente. Distribuye base neta, impuesto y descuento en proporción a las cantidades mediante diferencias de sumas acumuladas enteras. Para partes iguales reparte el residuo del total a partir de la primera persona y distribuye los impuestos entre los importes aún disponibles. La suma de cada columna debe coincidir con el pedido. Una promoción ya reflejada en precio o descuento se conserva como tal. El POS admite un descuento porcentual por pedido y precios por variante y complemento.

El proceso principal valida el permiso de caja, la versión del folio, la ocupación y la ausencia de movimientos históricos. Una anulación previa también impide dividir. Las tablas de asignación son inmutables. La operación usa `BEGIN IMMEDIATE`, una clave de solicitud, su contenido y el actor. `split_entry` vincula un asiento existente con una sola subcuenta. El saldo incluye movimientos compensatorios con su signo. Una devolución reabre únicamente el saldo que corresponda y preserva el comprobante anterior.

Al liquidar la subcuenta, `part_receipt` fija el desglose, la mesa, los pagos netos vigentes y el responsable. La vista `receipt_document` unifica la consulta para la cola de impresión. Los reportes económicos siguen reconociendo una venta por pedido y los métodos de pago proceden del diario original. El esquema conserva las correcciones y liquidaciones posteriores. El propietario y gerencia supervisan todos los comprobantes, y cada cajero puede recuperar los de su autoría.

Una unión enlaza dos visitas a `joined_service`. Se comprueban las versiones de mesas y pedidos bajo la misma transacción. Cocina conserva el origen de cada envío y consulta su destino actual. Ambas visitas terminan juntas cuando cada folio está pagado o cancelado y cada línea de preparación está entregada o cancelada. Esa comprobación se ejecuta también al entregar la última línea después del pago. Un reembolso posterior a la liberación conserva la visita histórica. OperationGate protege la confirmación de la división, las escrituras del plano, los cobros y la preparación.

## Cocina digital en el esquema 11

La preparación sigue teniendo una sola fuente de verdad en `prep_batch`, `prep_line` y `prep_event`. El servicio `Kitchen` consulta SQLite en una transacción de lectura. Filtra líneas por estación y estado antes de paginar las tarjetas. Los contadores de unidades corresponden a la comanda completa. La ubicación y el mesero reflejan la ocupación vinculada al pedido. El origen se conserva en la cabecera del envío.

La migración 011 añade estaciones, reglas por producto y categoría, y una configuración versionada de umbrales. Al insertar una línea, `Preparation` resuelve primero la regla del producto y luego la de su categoría. La estación queda en la línea dentro de la misma transacción. Un disparador protege esa asignación. Las comandas de versiones anteriores conservan su estado, sus eventos y una estación nula. Solo el propietario administra las reglas y los umbrales. Los cambios quedan auditados.

Una acción de grupo transporta el identificador de la comanda y los identificadores y versiones observados de las líneas. El servicio comprueba la pertenencia y ejecuta las transiciones individuales dentro de una transacción inmediata. Una línea obsoleta, bloqueada o ajena revierte el grupo entero. El identificador de reintento identifica también actor y contenido. Cada línea conserva un evento de transición.

`KitchenChanges` comunica confirmaciones después del commit. Main envía una señal de cambio a las ventanas locales autenticadas y cada vista vuelve a pedir únicamente los datos que su sesión puede leer. El preload expone una suscripción fija con cancelación. El mensaje del proceso principal carece de importes, credenciales y contenido de pedidos. El KDS compara el último envío de la estación con el cursor ya observado y agrupa las llegadas simultáneas en un aviso. La primera lectura fija el cursor. Una reconciliación cada 30 segundos recupera cambios si se pierde una señal. Las preferencias de sonido y aviso visual se confirman inmediatamente en SQLite con versión propia. El reloj visual utiliza la recepción y los eventos persistidos y solo actualiza React.

La ventana de cocina usa su propio contexto de sesión, el mismo preload aislado y una lista reducida de canales IPC. El bloqueo o suspensión del equipo revoca ambas sesiones. La configuración y los cambios de preparación siguen pasando por OperationGate. El resumen del cajero agrega cantidades por estado de un pedido. El POS y caja conservan la autoridad sobre los importes. El transporte entre dispositivos queda para la fase LAN.

## Comandas y seguimiento en el esquema 10

La migración 010 añade `prep_batch` (pedido, secuencia, versión de envío, ubicación y responsable), `prep_line` (identificador de línea del pedido, cantidad, instantánea del producto y estado vigente), `prep_event` (historial por línea) y `prep_request` (solicitudes confirmadas). El respaldo verificado precede al cambio de esquema. Los pedidos existentes se conservan y siguen disponibles para enviar. La aplicación empieza a registrar la preparación a partir del primer envío explícito.

`Preparation` recibe una identidad local y valida el alcance de la consulta o escritura. Para meseros prevalece la asignación de la ocupación y en mostrador se usa el autor del pedido. La consulta de cocina omite precios y datos de cobro. El IPC de escritura participa en OperationGate. Una actualización espera a que terminen las comandas activas.

El envío lee la versión del pedido y resta, por línea, las unidades enviadas que siguen en la cuenta. El lote, la instantánea de cada línea, los eventos, la auditoría y la clave de reintento se confirman en una transacción SQLite inmediata. El reintento verifica usuario y contenido. Cada transición exige la versión de la línea. Las instantáneas y los eventos históricos están protegidos mediante claves foráneas y disparadores.

El ajuste explícito de una cancelación descuenta exactamente las unidades del lote y recalcula el pedido mediante la misma rutina de importes del POS. Una cancelación exclusivamente operativa sigue contando como enviada. El estado de pago y el de preparación pueden avanzar independientemente. Para cancelar un pedido con preparación activa, supervisión debe resolver sus líneas primero.

## Áreas, mesas y servicio en el esquema 9

La migración 009 añade áreas, mesas, ocupaciones, traslados, permisos y claves de idempotencia. La apertura desde el esquema 8 utiliza el respaldo verificado previo a migraciones. Los pedidos anteriores siguen siendo de mostrador y las tablas financieras conservan sus definiciones.

El servicio `Floor` valida el permiso, la versión y el estado dentro de la operación de escritura. Los cambios, la auditoría y la clave de solicitud se confirman en una transacción SQLite inmediata. Un índice único parcial permite una ocupación abierta por mesa. Un pedido solo puede estar vinculado a una visita. Los nombres normalizados son únicos dentro del área. Una posición ordinal persistida organiza la cuadrícula.

`Orders.createOpen` inicializa tanto pedidos de mesa como de mostrador. La autorización del mesero utiliza la asignación vigente y conserva el autor original del pedido. El total mostrado proviene del POS. La solicitud de cuenta se guarda en la visita. El esquema 12 condiciona el cierre de la visita a la resolución de la preparación y del servicio unido. Un reembolso posterior conserva la visita cerrada. OperationGate incluye las escrituras del plano y bloquea la actualización con mesas ocupadas, incluso cuando el pedido está suspendido.

El traslado valida ambas versiones, la capacidad, el estado del pedido y la ausencia de movimientos financieros. La visita conserva su hora de apertura, mesero, comensales y folio. El historial inmutable identifica origen y destino, sus nombres, el responsable y la hora. Las reasignaciones quedan en auditoría y la baja de mesas es lógica.

## Comprobantes, impresión y ventas en el esquema 8

`cash-repository.ts` invoca a `receipt-capture.ts` en la misma transacción inmediata que actualiza el saldo y escribe el diario. SQLite exige un único original por pedido y un único comprobante por movimiento. Las líneas provienen del pedido congelado, los importes del cobro confirmado y el desglose por tasa del mismo algoritmo de redondeo por línea. Cada documento retiene el nombre, contacto, zona horaria, pie y referencia al PNG de la fecha de emisión. Una devolución registra un importe negativo. Una nueva liquidación tras una reversión registra el saldo recuperado.

Al abrir una instalación alpha.3, el respaldo previo precede a la migración 008. La migración recorre el diario financiero por lotes y obtiene la identidad histórica del comercio desde el registro de cambios del establecimiento. Cuando hubo ediciones posteriores que impiden atribuir un desglose de artículos, el comprobante recuperado indica que ese desglose histórico está indisponible. El proceso conserva cortes, diarios e identificadores y omite el envío automático de ventas antiguas.

`print-queue.ts` persiste cada intención con actor, impresora, ancho, copias, número de intento y resultado. La solicitud incluye la última operación observada para impedir dos envíos al pulsar dos veces. `printing.ts` reserva un trabajo y llama a Electron desde una ventana aislada con HTML escapado y logotipo PNG validado y recodificado. Durante el envío mantiene activo OperationGate hasta 45 segundos. El arranque recupera pendientes y marca como desconocidos los trabajos que quedaron enviándose. Solo una decisión explícita permite repetir estos últimos. La confirmación nativa registra aceptación del trabajo por el sistema de impresión.

`sales.ts` pagina 25 comprobantes por consulta y aplica el alcance del usuario. Calcula límites diarios en UTC a partir de la zona IANA del establecimiento. El bruto suma originales emitidos, el conteo cuenta esos originales y el promedio divide bruto entre conteo con redondeo al centavo. El neto incorpora devoluciones y anulaciones de cobros ya reconocidos y liquidaciones posteriores. Los métodos suman movimientos financieros de pedidos por fecha del movimiento, con signo e incluidos los abonos. Las aperturas, ingresos y retiros quedan en caja. El panel cuenta pedidos abiertos, suspendidos o pendientes en el local y sesiones de caja abiertas dentro del alcance del usuario.

## Monolito modular local

```text
React renderer (sandbox, sin Node)
  → preload: API tipada y limitada
  → IPC: WebContents/frame/origen y Zod
  → LocalApi: sesión y permisos
  → AuthService / FoundationService / UpdateService
  → repositorios y adaptadores
  → Connection SQLite / proveedor NSIS
```

No se reemplazó Electron, Vite, React ni SQLite. El renderer no conoce SQL, secretos, rutas de escritura ni APIs genéricas de Electron. El contexto de sesión lo construye main desde WebContents. Errores IPC tipados; detalles técnicos solo en el registro local.

## Organización

| Carpeta | Responsabilidad |
| --- | --- |
| `src/electron` | Ventana, ciclo de vida, IPC, preload, adaptador electron-updater y red restringida |
| `src/renderer` | Pantallas y sistema de diseño compartido |
| `src/shared` | Contratos, esquemas Zod y tipos |
| `src/application` | Casos de uso, autorización y exclusión de mantenimiento |
| `src/domain` | Errores y utilidades monetarias exactas |
| `src/infrastructure/database` | SQLite, repositorios, migraciones y respaldo online |
| `src/infrastructure/auth` | Derivación/verificación scrypt |
| `src/infrastructure/updates` | Confianza de manifiestos, Authenticode y snapshots |
| `tests` | Unitarias, SQLite real y E2E Electron |
| `scripts` | Desarrollo, build, empaquetado y pruebas de actualización real |

## Persistencia

SQLite STRICT, foreign_keys, WAL, synchronous FULL y busy_timeout de 5 s. Transacciones BEGIN IMMEDIATE; configuración y usuarios usan versión optimista y auditoría/outbox atómicos. UUID y fechas UTC. Migraciones ordenadas con SHA-256; una base futura bloquea un binario antiguo. No se modifica 001 al ampliar el esquema.

001 conserva installation, restaurant, settings, audit_log y sync_outbox. 002 agrega usuarios, roles, permisos, protección del último propietario, limitación de intentos y ajustes del restaurante. 003 agrega el permiso del actualizador. No hay productos ni ventas sembradas. Ver [modelo](docs/DATA_MODEL.md).

Consultas pequeñas síncronas en main; hashing scrypt asíncrono con concurrencia limitada. Antes de reportes pesados, mover consultas a worker/utility process manteniendo el contrato. El snapshot previo a actualizar usa la API online de SQLite y valida integridad/FKs.

## Identidad y permisos

Alta única del propietario, sin contraseña inicial. Hash con sal aleatoria y scrypt N=131072, r=8, p=1. Sesión en memoria por WebContents: 30 min de inactividad y 8 h absolutas. Cierre, suspensión, bloqueo de Windows y reinicio invalidan sesiones. Polling de estado no prolonga actividad.

Propietario: todos los permisos de esta fase, incluidas actualizaciones. Gerente: usuarios operativos, sistema y auditoría; no administra propietarios/gerentes ni modifica configuración. El cajero opera pedidos y el mesero únicamente los suyos. El cocinero tiene acceso al espacio de trabajo. El POS exige `orders.work` y las cancelaciones y descuentos exigen `orders.supervise`. Cambios de acceso revocan sesiones; contraseñas temporales obligan cambio. No se puede desactivar el último propietario.

`LocalApi` es el punto obligatorio para cualquier transporte futuro. `FoundationService` es un servicio interno y recibe el actor ya autorizado. Auditar acciones sin incluir contraseñas, hashes ni sesiones.

## Seguridad y actualizaciones

contextIsolation, sandbox y webSecurity habilitados; Node deshabilitado en renderer. Navegación, ventanas externas, webviews y permisos bloqueados. CSP restrictiva; nonce en desarrollo. Renderer sin peticiones remotas. No hay listeners de producción ni servicio LAN.

El actualizador usa una sesión de red propia y un proveedor generic HTTPS. Exige manifiesto Ed25519, versión/canal coherentes, tamaño/SHA-512 y Authenticode autorizado. Producción deshabilitada hasta configurar distribución. Descargar no implica instalar; se exige propietario, confirmación de la versión, mantenimiento exclusivo y respaldo válido. Cerrar normalmente no instala. [Detalles y límites](docs/UPDATES.md).

`OperationGate` rechaza escrituras mientras prepara instalación y bloquea reinicio con operaciones activas. El esquema 8 consulta las sesiones de caja activas y los pedidos abiertos o pendientes de pago antes de entrar en mantenimiento. Los suspendidos y cancelados permiten la actualización. Un esquema desconocido bloquea el reinicio.

## Evolución pendiente

Siguen pendientes entregas posteriores de clientes secundarios (5.2+), inventario y reportes administrativos ampliados, el consumidor de outbox, la sincronización cloud, las licencias y la restauración general.
