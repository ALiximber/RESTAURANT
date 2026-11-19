# Cambios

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
