# Modelo de datos evolutivo

## Implementado en migración 001

`installation` identifica el perfil. `restaurant` guarda un único establecimiento con moneda MXN, zona horaria y versión. `settings` reserva valores JSON versionados. `audit_log` registra acciones. `sync_outbox` guarda eventos de agregados con unicidad `(aggregate_type, aggregate_id, aggregate_version)`. `schema_migrations` conserva historial y checksum del esquema.

## Implementado en migraciones 002 y 003

`app_user` contiene identidad, nombre de usuario único, hash scrypt, rol, estado, cambio obligatorio y versión. `role`, `permission` y `role_permission` definen permisos; triggers impiden eliminar o desactivar el último propietario. `auth_throttle` persiste ventanas de intentos. Las sesiones solo existen en memoria, nunca en SQLite ni renderer.

`restaurant` añade horarios, pie del ticket, tasa en puntos base, impuesto incluido y formato de fecha. Los valores existentes permanecen; los campos nuevos tienen defaults. `003_updates.sql` concede `updates.manage` al propietario. El canal se guarda en `settings`; las claves privadas nunca se guardan en la base. Auditoría y outbox incluyen actor y cambios seguros, sin hashes/contraseñas.

## Migración 004

`app_user.recovery_digest` conserva el resumen SHA-256 de la clave aleatoria vigente. Su valor nulo indica que debe generarse una clave. Un trigger guarda en `audit_log.actor_name` el nombre del actor en cada inserción nueva. Los registros anteriores conservan su identificador y admiten nombre desconocido. La consulta usa como cursor el par fecha e identificador y devuelve hasta 100 eventos por página.

## Migración 005 · catálogo

`category` guarda nombre único, icono, orden, estado, responsable y versión. `product` referencia su categoría y guarda SKU único, descripción, miniatura JPEG local, precio en centavos, disponibilidad, estado, marcas de tiempo y responsable. Las variantes guardan un precio completo y los complementos un cargo adicional. Sus nombres son únicos dentro de cada lista del producto. La escritura del agregado, auditoría y outbox se confirma en la misma transacción.

Al abrir una instalación anterior, el proceso principal crea y valida el respaldo SQLite antes de aplicar las migraciones. Una falla del respaldo interrumpe el arranque. La migración 005 añade el permiso de administración de catálogo a propietario y gerente.

## Migración 006 · pedidos y cálculo de importes

`local_order` identifica cada pedido con UUID y folio secuencial, guarda el identificador y nombre del empleado, los estados y fechas, la versión y las condiciones fiscales vigentes al abrirlo. Las líneas contienen copias del SKU, nombre, precio base, variante, complementos y tasa efectiva. Editar o desactivar un producto después conserva esas copias. El historial filtra por empleado para meseros y devuelve hasta 25 pedidos por página.

`product.tax_rate` admite una tasa propia en puntos base (100 puntos = 1 %). Un valor nulo hereda la tasa guardada en el pedido y cero produce impuesto cero. El precio de la variante sustituye al base y los complementos se suman. El backend multiplica el precio unitario por la cantidad. Los importes están en centavos enteros de MXN.

El descuento porcentual se aplica por línea. Cada división redondea al centavo más próximo y medio centavo se redondea hacia arriba. Con impuesto adicional, se calcula el impuesto sobre la base ya descontada. Con impuesto incluido, se divide el precio por 1 + tasa para obtener la base antes y después del descuento. El impuesto es la diferencia entre el importe descontado y la base neta redondeada. Los totales suman los resultados de las líneas. En ambos modos se cumple **subtotal sin impuesto − descuento sobre base + impuesto = total**.

Cada cambio usa `BEGIN IMMEDIATE`. En la misma transacción se comprueban versión, permisos de la operación y estado, se recalculan los importes, se inserta la auditoría y se registra el identificador de solicitud en `order_request`. Un reintento idéntico devuelve el pedido vigente. Reutilizar la clave para otra acción o presentar una versión obsoleta produce un conflicto. El reinicio de actualización espera a que terminen las escrituras y requiere resolver o suspender los pedidos activos.

## Migración 007 · pagos y caja

El respaldo verificado del esquema 6 precede a una migración transaccional. Se amplían los estados de `local_order` para admitir `paid` y se conservan folios, UUID, versiones, líneas, totales y claves de solicitud antiguas. `cash_terminal` identifica dos cajones locales. `cash_session` registra fondo, terminal, responsable y vigencia. Un índice único parcial impide aperturas simultáneas incompatibles.

`cash_request` identifica cada orden financiera y vincula su huella al usuario autenticado. `cash_entry` es el diario inmutable de pagos, ingresos, retiros y contramovimientos. Un pago y su movimiento comparten fila e identificador. La base impide corregir dos veces el mismo movimiento. `cash_close` conserva de manera inmutable el resumen, conteo, diferencia, fecha e identidad del cierre. Los nombres de apertura, operación y cierre se guardan en el momento de la acción.

La transacción de cobro toma el bloqueo de escritura antes de leer el pedido, la versión, el turno, el detalle fiscal y los pagos anteriores. Recalcula los totales históricos con la regla de medios centavos del esquema 6. Todos los importes aplicados, recibidos y devueltos son enteros en centavos. El cambio es recibido menos aplicado. El saldo es total menos pagos netos. Las operaciones de caja no redondean de nuevo. Un pedido de total cero puede liquidarse explícitamente con importe y efectivo recibido de cero. El máximo por captura es 999 999 999 999 centavos.

El efectivo esperado suma fondo inicial, efectivo aplicado e ingresos y resta retiros, con sus correcciones. Tarjetas y transferencias se presentan por separado. La diferencia es contado menos esperado. El sistema rechaza una operación que deja el efectivo esperado negativo o superior al máximo. Un pago parcial bloquea cambios de precio y vincula el saldo al turno. Un abono corregido en su totalidad libera la asignación cuando los pagos netos quedan en cero. Los pedidos pendientes sin abonos permiten cerrar el turno.

La corrección completa registra una nueva fila por el importe opuesto, conserva el original y reconoce el saldo que vuelve a quedar pendiente. Una anulación indica un error de captura. Una devolución manual indica que el operador ya devolvió el dinero por el medio correspondiente. Si el turno original cerró, un supervisor registra la corrección en un turno abierto y el corte anterior conserva sus cifras. La sesión receptora debe tener suficiente efectivo para las salidas.

## Migración 013 · red local segura (LAN)

El respaldo verificado del esquema 12 precede a la migración 013. Se añade el permiso `lan.manage` asignado únicamente al rol `owner`. `lan_config` conserva si el servidor LAN está habilitado (`0` por defecto), el puerto TCP (`1024..65535`, distinto de `5173`), la lista JSON de direcciones IPv4 autorizadas y la versión optimista. `lan_pairing_window` almacena únicamente el resumen SHA-256 y vencimiento de una ventana temporal de emparejamiento.

`lan_device` identifica cada dispositivo secundario con UUID, nombre, estado (`pending`, `active`, `revoked`), código corto de verificación visual, resumen SHA-256 de enrolamiento de un solo uso (`enrollment_digest`), resumen SHA-256 del secreto persistente (`secret_digest`), IP solicitante/reciente y marcas de auditoría. Al revocar un dispositivo se anulan `enrollment_digest` y `secret_digest`. `lan_throttle` limita intentos por IP y globales; `lan_operation` registra identificadores de idempotencia de transporte (`operationId`) vinculados a dispositivo, actor, canal y huella del contenido; `lan_access_log` registra accesos y rechazos sin contraseñas ni secretos.

## Diseño para próximas migraciones — no implementado

| Dominio | Entidades y relaciones previstas |
| --- | --- |
| Salón | RestaurantArea → Restaurant; RestaurantTable → RestaurantArea |
| Servicio de mesa | Asignación de un pedido a una mesa y seguimiento de comandas |
| Tickets | Emisión y reimpresión ligadas a los cobros confirmados |
| Inventario | InventoryMovement → InventoryItem/User; Recipe → ProductVariant; RecipeItem → Recipe/InventoryItem |
| Distribución | License → Installation con payload firmado; Device con estado de emparejamiento y credencial revocable |
| Recuperación | BackupHistory con integridad, versión, ruta validada y resultado |

Precios, descuentos y pagos en centavos enteros con límites explícitos; cantidades de insumos en unidades base enteras o decimales de precisión fija. Claves globales UUID, índices en FKs y fechas de consulta, restricciones CHECK y UNIQUE para invariantes. Soft-delete del catálogo, inmutabilidad de snapshots históricos, cancelaciones como eventos auditables y cero cascadas destructivas sobre ventas.

Orden de bloqueo/escritura: sesión de caja → pedido → pagos/movimientos → auditoría/outbox, todo dentro de una sola transacción de escritura. El saldo pendiente se calcula en backend; un pago no puede exceder el saldo excepto efectivo recibido, cuyo cambio queda separado del monto aplicado. No basta con deshabilitar un botón para prevenir cobro doble.
