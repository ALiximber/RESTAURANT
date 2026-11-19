# MesaCloud Local

Aplicación local para restaurantes de México. La versión de revisión **0.3.0-alpha.2** incorpora el punto de venta y guarda los pedidos en SQLite.

## Entrega 3.2 · preparar y recuperar pedidos

1. Configura el establecimiento y sus impuestos. En **Catálogo**, registra al menos un producto disponible en una categoría activa. El impuesto propio de un producto es opcional.
2. En **Punto de venta**, busca por nombre o SKU, elige una categoría o marca favoritos con la estrella. Selecciona el producto, su variante y sus complementos. El primer artículo genera el folio. Cada cambio confirmado queda guardado.
3. Cambia las cantidades o abre **Editar** para añadir observaciones individuales. **Nota del pedido** guarda las indicaciones generales. **Nuevo pedido** deja el anterior en el historial.
4. **Suspender** conserva el pedido para otro momento. Tras volver a entrar, abre **Pedidos e historial**, selecciona el folio y pulsa **Reabrir**. **Preparar para cobro** lo deja pendiente de pago. Los cobros y la caja corresponden a la Entrega 3.3.

Propietarios y gerentes pueden autorizar descuentos, reabrir pedidos pendientes de pago y cancelar pedidos. Cajeros operan pedidos abiertos y meseros gestionan los propios. Los pedidos con descuento requieren supervisión para cambiar artículos. Cocina carece de acceso al POS. El backend comprueba el permiso y la versión del pedido en cada escritura.

La primera apertura de una base 3.1 crea y verifica un respaldo antes de aplicar el esquema 6. Usa un perfil de pruebas para revisar la entrega. Las reglas de impuestos y redondeo se describen en el [modelo de datos](docs/DATA_MODEL.md).

## Entrega 3.1 · catálogo local

La versión de revisión `0.3.0-alpha.1` incorpora **Catálogo** en el menú del propietario y del gerente. Crea una categoría y registra productos con SKU, imagen opcional, precios en pesos, variantes con precio propio y complementos con cargo adicional. La búsqueda y los filtros incluyen productos inactivos. El filtro de disponibilidad exige producto y categoría activos. Los cambios quedan en SQLite y en auditoría.

La primera apertura de una base anterior crea un respaldo verificado antes de aplicar el esquema 5. Usa un perfil de prueba para revisar la entrega. El instalador 0.2.1 citado más abajo corresponde a la entrega anterior.

## Qué funciona

- Electron + React/TypeScript, temas claro/oscuro, identidad verde, navegación lateral y tarjetas conservadas.
- Sistema de diseño: tokens de contraste, formularios, tablas, botones, diálogos, notificaciones y controles táctiles reutilizables. Banner compacto cuando existe configuración real.
- Alta local del propietario, acceso por contraseña, sesiones revocables, bloqueo de intentos, roles y permisos comprobados en backend.
- Gestión de usuarios, contraseñas temporales con cambio obligatorio y auditoría con actor.
- Configuración persistente de establecimiento, horarios, formato de fecha, impuesto y pie del ticket. El POS utiliza la configuración de impuestos al abrir pedidos. La impresión está prevista para una entrega posterior.
- SQLite con WAL, migraciones verificadas, concurrencia optimista y auditoría/outbox transaccionales. Conserva la base de 0.1.0.
- Desarrollo con HMR y reinicio controlado de main/preload sin instalar ejecutables.
- Actualizador NSIS con descarga manual, progreso, manifiesto firmado, respaldo y reinicio autorizado. **Deshabilitado en el paquete normal hasta configurar distribución y firma comercial.** Prueba real entre dos versiones locales realizada.

## Ejecutar

Windows x64, Node >=22.12 y npm. El programa instalado incorpora su runtime.

```powershell
npm.cmd ci
npm.cmd run dev
```

React/CSS se actualizan en la ventana. Main/preload se compilan y reinician automáticamente; un error de compilación conserva el proceso anterior. Un reinicio cierra la sesión y pierde borradores sin guardar. PowerShell puede bloquear `npm.ps1`; `npm.cmd` evita cambiar la política del equipo.

```powershell
npm.cmd run check
npm.cmd run test:dev
npm.cmd run dist:win
npm.cmd run test:packaged
```

Instalador de revisión 3.2 en `artifacts/pos-32-windows/MesaCloud-Local-0.3.0-alpha.2-Setup.exe`. El instalador histórico 0.2.1 se conserva en `release/`. Los comandos de empaquetado usan `--publish never`. No se publicó una versión ni se actualizó la instalación real del usuario.

## Datos y acceso

Producción: `%APPDATA%\MesaCloud Local\data\mesacloud.sqlite`.
Desarrollo: `%APPDATA%\MesaCloud Local Development`.
Pruebas: perfiles aislados. Nunca apuntar automatización al perfil del restaurante.

Al abrir por primera vez, crear el propietario; no hay credenciales predeterminadas. Una base de 0.1.0 conserva su información y solicita este alta. Guarda fuera del equipo la clave que aparece al crear al propietario. Para una cuenta migrada o para reemplazar una clave, entra como propietario y abre **Cambiar contraseña → Recuperación sin internet**. Desde el acceso, **Recuperar cuenta propietaria** acepta el usuario, la clave y una contraseña nueva cuando existe un único propietario activo. La operación consume la clave y cierra sus sesiones. Después de entrar, genera otra clave. Las sesiones no sobreviven al reinicio.

El renderer no hace peticiones remotas ni abre puertos. Vite escucha en loopback durante desarrollo. Solo el actualizador configurado consulta sus servidores; la operación local no depende de internet. No hay telemetría.

## Documentación

- [Desarrollo y comandos](DEVELOPMENT.md)
- [Actualizaciones, firmas y configuración pendiente](docs/UPDATES.md)
- [Sistema de diseño y análisis visual](docs/DESIGN_SYSTEM.md)
- [Arquitectura](ARCHITECTURE.md) y [modelo de datos](docs/DATA_MODEL.md)
- [Pruebas y evidencia](TESTING.md)
- [Instalación](docs/INSTALLATION.md) y [seguridad](docs/SECURITY.md)
- [Plan por fases](ROADMAP.md) y [cambios](CHANGELOG.md)

Cobros, caja, KDS, inventario, impresión, LAN, licencias y restauración operativa siguen pendientes. La autenticación local no cifra SQLite ni protege frente a un administrador de Windows que modifique los archivos.

Código privado, sin licencia de redistribución. Revisar licencias y requisitos de distribución antes de comercializar.
