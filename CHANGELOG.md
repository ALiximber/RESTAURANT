# Cambios

## 0.5.0-alpha.1 · Entrega 5.1

- Servidor HTTPS/WSS de red local deshabilitado por defecto, controlado exclusivamente por el propietario (`lan.manage`) y vinculado únicamente a interfaces IPv4 privadas autorizadas, sin exposición directa a internet ni segunda base de datos.
- PKI local ECDSA P-256 (`mesacloud-local-ca.crt` y certificado hoja con `subjectAltName` por IP autorizada y rotación administrable), validación TLS obligatoria, restricciones de origen, protección CSRF, límites de intentos (`lan_throttle`) y registro de accesos sin secretos (`lan_access_log`).
- Emparejamiento de dispositivos secundarios en dos pasos con código efímero y autorización explícita en el equipo principal, credenciales revocables al instante y sesiones individuales por empleado reutilizando `AuthService`, `LocalApi` y `OperationGate`.
- Canal `WSS` autenticado con notificaciones en tiempo real emitidas únicamente tras confirmar las transacciones SQLite, filtrado por permisos y propiedad del pedido, reconexión automática, detección de desconexión y reintentos idempotentes (`lan_operation` + claves de dominio).
- Pantalla administrativa **Red local**, emparejamiento para clientes secundarios, estrategia controlada para Firewall de Windows limitada a red privada (`LocalSubnet`) y migración aditiva 013 con respaldo previo verificado.

## 0.4.0 · Entrega 4.4

- Subcuentas por producto o por partes iguales con desglose de impuestos y descuentos, cambio y pagos mixtos sobre el diario de caja.
- Comprobantes de liquidación por persona, recuperación y reimpresión desde el folio. Los reportes reconocen una venta por pedido.
- Solicitud de división desde sala, unión supervisada de dos servicios y liberación tras resolver saldos y comandas.
- Migración aditiva 012 con respaldo previo y recuperación de pedidos, pagos y comprobantes del esquema 11.

## 0.4.0-alpha.3 · Entrega 4.3

- Pantalla de cocina local con filtros por estación y estado, tiempos por comanda y línea, historial, modo completo y segunda ventana con autenticación independiente.
- Actualizaciones después de confirmar las escrituras. Una acción agrupada usa las mismas reglas de transición y versión que las acciones individuales. El POS y el detalle de mesa reciben los cambios.
- Migración 011 aditiva. Añade estaciones, reglas opcionales de categoría y producto, asignación histórica por línea y umbrales configurables. El cajero puede consultar el resumen por estado de una cuenta.
- Avisos visuales y sonido local opcionales. La recuperación del historial al reiniciar conserva los tiempos y evita repetir avisos anteriores.

## 0.4.0-alpha.2 · Entrega 4.2

- Envío incremental a preparación desde pedidos de mesa y mostrador. Cada comanda conserva artículos, instrucciones, responsable, hora y ubicación al enviar.
- Seguimiento por línea desde el POS y la vista Comandas. Las solicitudes, correcciones, entregas y cancelaciones identifican al usuario y quedan en el historial.
- Migración SQLite 010, idempotencia y control de versiones. Las unidades en preparación quedan protegidas frente a ediciones del pedido. Un ajuste a la cuenta exige autorización y ausencia de movimientos de cobro.

## 0.4.0-alpha.1 · Entrega 4.1

- Plano táctil por área con capacidad, mesero, comensales, tiempo de servicio y total según permisos.
- Apertura, recuperación, reasignación, solicitud de cuenta y traslado auditado con el POS existente.
- Migración 009 aditiva, protección contra aperturas simultáneas y liberación de la mesa al liquidar o cancelar el pedido.

## 0.3.0 · Entrega 3.4

- Comprobantes emitidos dentro de la transacción de cobro, instantáneas de comercio y artículos, impuestos, efectivo y cambio. Las correcciones se registran por separado.
- Migración 008 con respaldo previo, recuperación de los cobros anteriores, cola persistente de impresión y control de reintentos. Un envío interrumpido queda con resultado desconocido.
- Preferencias de impresora y logotipo local, formatos térmicos de 58 y 80 mm, confirmación de venta, historial paginado con filtros y panel por día local.
- Un pedido con venta original conserva sus artículos después de una reversión completa. Continúa admitiendo liquidación del saldo o cancelación autorizada.

## 0.3.0-alpha.3 · Entrega 3.3

- Caja por terminal y empleado, arqueo con fondo, efectivo esperado y contado, diferencia y corte histórico.
- Pagos parciales y mixtos desde el POS. Efectivo con cambio, tarjeta externa y transferencia con confirmación manual. El backend valida impuestos, saldo, estado y sesión al confirmar.
- Movimientos, anulaciones y devoluciones auditados con identificador de solicitud. Correcciones compensatorias y protección del turno durante actualizaciones.
- Se limita el arranque de Vite a la entrada del renderer y se excluyen los directorios generados de la vigilancia en desarrollo.
- Migración 007 con respaldo previo, permisos financieros y conservación de folios y abonos tras reiniciar.

## 0.3.0-alpha.2 · Entrega 3.2

- Incorpora el POS offline con catálogo táctil, favoritos por usuario, selección de opciones y edición de pedidos.
- Guarda el folio, responsable, historial de modificaciones, importes en centavos y condiciones fiscales en SQLite. La migración 006 conserva el catálogo existente.
- Valida permisos, controla escrituras concurrentes y reconoce reintentos. Los estados disponibles son abierto, suspendido, pendiente de pago y cancelado.
- Añade pruebas de migración desde 3.1, recuperación tras cierre forzado, permisos, cálculos y preparación para cobro.

## 0.3.0-alpha.1 · Entrega 3.1

Catálogo administrativo offline, con control de versiones por registro, importes en centavos, auditoría y respaldo previo al cambio de esquema. El permiso `catalog.manage` corresponde a propietario y gerente. Paquete de revisión local.

## 0.2.1 — 2026-11-18

- El contador global registra fallos de credenciales y conserva los fallos de otras cuentas al autenticar correctamente. El cierre, bloqueo, suspensión y expiración invalidan autenticaciones pendientes.
- Alta con clave offline de un solo uso, rotación con contraseña y revocación de sesiones al recuperar al único propietario activo.
- Migración aditiva 004 con nombre del actor al registrar acciones, detalle y paginación estable por fecha e identificador. Los nombres históricos que faltan quedan sin asignar.

## 0.2.0 — 2026-11-18

- Conserva identidad verde, temas, tipografía, navegación y tarjetas. Añade tokens de contraste, componentes reutilizables, accesibilidad por teclado y bases táctiles; compacta el banner al configurar el restaurante.
- Fase 2: alta del propietario, scrypt, sesiones revocables, limitación de intentos, roles/permisos backend, gestión de usuarios y contraseñas temporales. Configuración ampliada y auditoría con actor; migraciones aditivas 002 y 003.
- `npm run dev`: HMR React/CSS y supervisor con compilación previa y reinicio controlado de main/preload. Compilación fallida conserva la instancia existente.
- `electron-updater`: proveedor generic, canales stable/beta, manifiesto Ed25519, SHA-512 y Authenticode de producción, descarga/progreso, confirmación, mantenimiento y snapshot online previo. Cerrar normalmente nunca instala.
- Prueba real de actualización NSIS entre dos versiones aisladas, sin tocar instalación real ni publicar. Distribución comercial deshabilitada hasta configurar feeds y certificados.
- 36 pruebas unitarias/integración y 6 E2E; documentación de diseño, seguridad, desarrollo y distribución. POS, recuperación de propietario único y restauración general aún pendientes.

## 0.1.0 — 2026-11-17

Primera entrega de fundamentos. Ventana Electron aislada, interfaz React en español de México, configuración persistente, SQLite WAL, migraciones con checksum, auditoría/outbox transaccionales, diagnóstico, temas claro/oscuro, pruebas automatizadas y configuración NSIS. No incluye todavía funciones comerciales de un POS.
