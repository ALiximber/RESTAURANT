# Plan de implementación

Cada fase debe cerrar sus verificaciones antes de iniciar la siguiente. No se considera producto terminado por arrancar en desarrollo.

## Fase 1 — fundamentos

- [x] Repositorio Git, Electron + React + TypeScript + Vite.
- [x] UI inicial, componentes propios estilo shadcn, Tailwind, Lucide y temas.
- [x] SQLite, migración 001, configuración real y control de concurrencia optimista.
- [x] Seguridad de ventana, preload e IPC; auditoría/outbox iniciales.
- [x] Vitest y Playwright con perfiles temporales.
- [x] Scripts de construcción de ejecutable e instalador NSIS.
- [x] Instalador .exe generado, paquete y programa instalado probados; desinstalación y conservación de marcador AppData verificadas. Evidencia en TESTING.md.

## Fase 2 — aplicación base

- [x] Alta inicial del propietario sin credenciales predefinidas.
- [x] Scrypt parametrizado, limitación persistente de intentos y sesiones revocables.
- [x] Roles y permisos en backend; auditoría con actor y consulta.
- [x] Configuración ampliada y gestión de usuarios, con cambio de contraseña temporal obligatorio.
- [x] Pruebas de bootstrap único, sesión, cierre, permisos, migración y persistencia.
- [x] Sistema de diseño coherente, contraste, accesibilidad automatizada, componentes reutilizables y bases táctiles.
- [x] React HMR y reinicio controlado de main/preload comprobados mediante ediciones reales.
- [x] Arquitectura de actualizaciones y prueba real NSIS local con reinicio autorizado, respaldo y conservación de datos.
- [ ] Configuración comercial de distribución, certificados y pruebas en Windows limpio.
- [x] Corrección 0.2.1 de límites por fallos y revocación de accesos pendientes. Recuperación del propietario con clave offline rotatoria, migración 004 y auditoría histórica paginada.
- [ ] Cierre de Fase 2 sujeto a la prueba del instalador de distribución en un Windows limpio. La firma comercial continúa pendiente.

## Fase 3 — punto de venta

- 3.1 · Catálogo local implementado para revisión. Migración 005, categorías, productos, imágenes locales, variantes, complementos y permisos.
- 3.2 · POS offline y pedidos persistentes implementados para revisión en 0.3.0-alpha.2. Incluye recuperación, permisos, historial, auditoría y cálculo de descuentos e impuestos por línea.
- 3.3 · Cobros y caja disponibles para revisión en 0.3.0-alpha.3. Aperturas, pagos parciales y mixtos, saldo persistente, arqueos, ajustes y correcciones históricas.
- 3.4 · Flujo local de la Fase 3 integrado en 0.3.0 para revisión. Incluye comprobantes originales y correctivos, cola de impresión Windows, historial comercial y panel diario. Pendientes comerciales: pruebas en impresoras térmicas USB y de red, instalación en Windows limpio y firma.

Categorías, productos, variantes, pedidos con snapshots históricos, cantidades, descuentos autorizados, pagos parciales/divididos idempotentes y tickets de 58/80 mm por impresión Windows. Terminal externa solo registra un pago ya efectuado; nunca declara autorización bancaria.

El esquema 8 conserva la protección de las escrituras de caja, las sesiones abiertas y los pedidos abiertos o pendientes con OperationGate. Nunca reiniciar con operaciones activas sin autorización; no quitar la protección del esquema desconocido.

## Fase 4 — restaurante

- **4.1 · Servicio por mesa.** Disponible para revisión en `0.4.0-alpha.1`. Incluye áreas, cuadrícula ordenada, ocupación, asignación, solicitud de cuenta, traslado sencillo, historial e integración con el POS y caja.
- **4.2 · Comandas y seguimiento.** Implementado en `0.4.0-alpha.2`. Envíos incrementales, estados por línea, correcciones autorizadas, ubicación del servicio, historial y recuperación offline.
- **4.3 · Cocina digital.** Disponible para revisión en `0.4.0-alpha.3`. Incluye pantalla de cocina simultánea al POS en un mismo equipo, estaciones opcionales, avisos locales, tiempos persistidos y acciones individuales o agrupadas.
- **4.4 · División avanzada.** Implementada en la versión de desarrollo `0.4.0`. Incluye subcuentas por cantidades o por importe igual, pagos mixtos, comprobantes individuales y unión de dos servicios con cierre coordinado. Los resultados de recuperación, migración y conciliación están en [TESTING.md](TESTING.md).

## Fase 5 — red local e integración interna

- **5.1 · Infraestructura de red local segura.** Implementada para revisión en `0.5.0-alpha.1` (esquema 13). Servidor HTTPS/WSS deshabilitado por defecto, activación exclusiva del propietario por interfaz privada RFC 1918, PKI local verificable (`mesacloud-local-ca.crt` + certificado hoja SAN), emparejamiento autorizado en dos pasos, sesiones individuales por usuario, revocación inmediata, WebSockets autenticados post-commit, reconexión con recuperación de estado, reintentos idempotentes (`operationId` + `requestId`) y regla controlada de Firewall de Windows en perfil `Private` (`LocalSubnet`).
- [ ] Entregas posteriores (5.2+): experiencia dedicada multi-dispositivo ampliada y pruebas físicas en parque heterogéneo de tablets.

## Fase 6 — administración ampliada

Ingresos/retiros, corte verificable ampliado, inventario y movimientos, reportes sobre datos reales y recetas después de validar inventario manual.

## Fase 7 — producto distribuible

Licencias offline firmadas con clave pública empaquetada y generador privado separado. Respaldo SQLite online, agenda, historial, validación y restauración con confirmación y rollback seguro. Pruebas de restauración real. Firma de código, instalador final, migraciones de actualización, desinstalación sin pérdida de datos y pruebas en Windows limpio.

La construcción preliminar de instalador en fase 1 valida la arquitectura de distribución, no significa que esta fase 7 esté implementada.
