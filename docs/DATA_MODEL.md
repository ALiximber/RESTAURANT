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

## Diseño para próximas migraciones — no implementado

| Dominio | Entidades y relaciones previstas |
| --- | --- |
| Salón | RestaurantArea → Restaurant; RestaurantTable → RestaurantArea |
| Pedido | Order → Table/User; OrderItem → Order con nombre/precio snapshot; OrderStatusHistory → Order/User |
| Finanzas | Payment → Order/CashSession, clave idempotente única; CashMovement → CashSession/User |
| Inventario | InventoryMovement → InventoryItem/User; Recipe → ProductVariant; RecipeItem → Recipe/InventoryItem |
| Distribución | License → Installation con payload firmado; Device con estado de emparejamiento y credencial revocable |
| Recuperación | BackupHistory con integridad, versión, ruta validada y resultado |

Precios, descuentos y pagos en centavos enteros con límites explícitos; cantidades de insumos en unidades base enteras o decimales de precisión fija. Claves globales UUID, índices en FKs y fechas de consulta, restricciones CHECK y UNIQUE para invariantes. Soft-delete del catálogo, inmutabilidad de snapshots históricos, cancelaciones como eventos auditables y cero cascadas destructivas sobre ventas.

Orden de bloqueo/escritura: sesión de caja → pedido → pagos/movimientos → auditoría/outbox, todo dentro de una sola transacción de escritura. El saldo pendiente se calcula en backend; un pago no puede exceder el saldo excepto efectivo recibido, cuyo cambio queda separado del monto aplicado. No basta con deshabilitar un botón para prevenir cobro doble.
