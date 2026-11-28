# MesaCloud Local

Aplicación local para restaurantes de México. La versión de desarrollo **0.5.0-alpha.1** incorpora infraestructura de red local segura (Fase 5.1) sobre los módulos de mesas, comandas, cocina, división de cuentas y caja en Windows, permitiendo conectar dispositivos secundarios internos sin depender de internet y manteniendo SQLite exclusivamente en el equipo principal.

## Entrega 5.1 · red local segura (LAN)

1. Por defecto el servidor LAN está **Deshabilitado**. Entra como **Propietario** en el equipo principal y abre **Administración → Red local**.
2. Marca **Habilitar servidor LAN en este equipo principal**, confirma el puerto HTTPS (por defecto `8443`), elige únicamente la interfaz privada del restaurante y pulsa **Guardar configuración LAN**. Si Windows bloquea las conexiones entrantes, usa **Autorizar regla en Firewall (red privada)** (alcance exclusivo `Private` y `LocalSubnet`, nunca público).
3. Pulsa **Exportar certificado raíz (.crt)**, instala `mesacloud-local-ca.crt` en el almacén de confianza de cada tablet o pantalla secundaria y **comprueba que la huella SHA-256 coincida** con la mostrada en el equipo principal. Sin esa verificación la conexión no es confiable; nunca desactives la validación TLS.
4. Pulsa **Generar código de emparejamiento**, abre la dirección `https://<IP-local>:<puerto>` desde el dispositivo secundario, captura su nombre y el código temporal, verifica en el equipo principal el código de 6 caracteres y pulsa **Autorizar equipo**.
5. Cada empleado inicia su propia sesión en el dispositivo autorizado. Los pedidos, mesas, comandas y avisos de cocina se propagan en tiempo real tras confirmarse en SQLite. Si se pierde la conexión local o se apaga el equipo principal, el dispositivo secundario muestra el aviso de desconexión y nunca declara guardada una operación sin confirmación del servidor. Desde **Dispositivos conocidos** puedes **Revocar acceso** en cualquier momento.

[Guía de instalación, tablets, firewall y diagnóstico LAN](docs/LAN_SETUP.md) · [Decisiones de seguridad LAN](docs/decisions/003-lan-security.md) · [Resultados de pruebas](TESTING.md)

## Entrega 4.4 · dividir y cobrar una mesa

1. Prepara el folio para cobro. En **Cobrar pedido** puedes cobrar el total o abrir **Dividir cuenta** antes del primer movimiento financiero. El mesero puede solicitar la división desde su mesa.
2. Elige entre 2 y 32 subcuentas. **Partes iguales** asigna los centavos sobrantes en orden. **Por productos** permite repartir las unidades de una línea entre varias personas. Revisa el total de cada persona antes de pulsar **Confirmar división**. Las asignaciones quedan fijas.
3. Selecciona una subcuenta y aplica el importe con efectivo, tarjeta externa confirmada o transferencia. Para un pago mixto registra un abono por cada medio. Cada subcuenta muestra su saldo, sus movimientos y los comprobantes de liquidación. El historial de la venta permite recuperar e imprimir copias.
4. Desde **Mesas**, gerencia y propietario pueden trasladar un servicio abierto a una mesa disponible o unir dos servicios abiertos sin movimientos. La unión mantiene ocupadas ambas mesas y conserva dos folios independientes. Caja liquida cada folio por separado. Para liberar las mesas deben terminar todos los folios y todas sus comandas.

Las pruebas usan perfiles temporales. [Resultados y evidencia de Windows](TESTING.md)

## Entrega 4.3 · cocina digital

1. Con una cuenta de cocina, gerencia o propietario, abre **Cocina**. Para trabajar junto al POS en otro monitor del mismo equipo, selecciona **Abrir segunda pantalla** e inicia sesión en esa ventana con la cuenta de cocina. Puedes moverla al monitor y activar **Pantalla completa**.
2. Envía una comanda desde el POS. Cocina muestra la mesa actual o mostrador, el folio y el número de envío. Cada tarjeta incluye las unidades, variantes, extras e instrucciones de esa ronda. En **En servicio** aparecen primero las comandas activas más antiguas.
3. Pulsa **Iniciar preparación** o **Iniciar pendientes** para comenzar juntas las líneas pendientes visibles de una comanda. Pulsa **Marcar listo** en cada línea al terminar. El mesero ve el resultado en el POS y en el detalle de su mesa, y puede confirmar la entrega. **Estado** permite recuperar líneas entregadas, canceladas o el historial completo.
4. El propietario puede abrir **Configurar cocina** para crear o renombrar estaciones y asociar categorías o productos. La regla del producto prevalece sobre la categoría. La asignación se fija en el envío. **Sin estación** incluye los artículos sin regla y los enviados en la 4.2.
5. La tarjeta mide el tiempo de servicio desde la recepción hasta que todas sus líneas quedan entregadas o canceladas. Las líneas pendientes y en preparación muestran también la duración del estado actual. Los umbrales iniciales son 10 y 20 minutos. El propietario puede cambiarlos. El reloj visual se actualiza en memoria.
6. **Activar sonido** reproduce una muestra del aviso local. **Silenciar sonido** y **Aviso visual** permiten elegir las alertas del equipo. Los ajustes de alertas se guardan en SQLite. El primer listado después de abrir la vista, reiniciar o cambiar de estación se toma como referencia. Las alertas posteriores corresponden a nuevos envíos.

[Informe de pruebas](TESTING.md) · [Arquitectura del KDS](ARCHITECTURE.md)

## Entrega 4.2 · comandas

1. Abre el pedido y agrega los artículos. En **Editar** puedes indicar la cantidad y las instrucciones antes del envío. El POS guarda cada cambio en SQLite.
2. En **Comandas del pedido**, revisa las cantidades pendientes y pulsa **Enviar comanda**. El aviso confirma el registro. Si agregas productos o aumentas una cantidad, el siguiente envío incluye solo las unidades nuevas. Para dar instrucciones diferentes a las unidades nuevas, agrega otra línea del producto.
3. En **Comandas**, cocina puede iniciar la preparación y marcar una línea lista. El mesero asignado puede marcarla entregada. Los filtros muestran las comandas activas o el historial. En un traslado se muestran la mesa de origen y la ubicación actual.
4. Usa **Modificar artículo** para solicitar un cambio con motivo. Propietario y gerente pueden corregir una instrucción antes de que el artículo esté listo, cancelar su preparación o rechazar la solicitud. Una solicitud pendiente detiene el avance de esa línea. **Historial de cambios** conserva autor, fecha y correcciones.
5. Cancelar la preparación conserva por defecto el importe de la cuenta. La opción **Descontar estas unidades** exige autorización, pedido abierto y ausencia de movimientos de cobro. Las líneas entregadas y canceladas quedan cerradas.

El cocinero trabaja con cantidades, productos e instrucciones. El cajero utiliza el detalle comercial y los cobros habituales. La vista operativa se actualiza cada cinco segundos mientras está abierta. El paquete Windows de revisión se genera en `artifacts/prep-42-windows/`. Los resultados de verificación están en [TESTING.md](TESTING.md).

## Entrega 4.1 · servicio por mesa

1. Configura el establecimiento y registra al menos un empleado activo con rol **Mesero**. En **Mesas → Administrar plano**, el propietario o gerente crea las áreas y asigna a cada mesa su nombre, capacidad y posición en la cuadrícula. Se pueden reorganizar y desactivar áreas y mesas.
2. Vuelve al servicio, selecciona una mesa disponible, indica los comensales y confirma el mesero. Para continuar un pedido abierto de mostrador, introduce su folio en **Vincular pedido abierto de mostrador**.
3. Selecciona la mesa ocupada y pulsa **Abrir pedido en POS**. Los artículos se guardan en el mismo folio. Tras reiniciar, el mesero puede volver a su mesa desde el plano.
4. **Confirmar solicitud de cuenta** marca la mesa para atención. Para cobrar, prepara el pedido en el POS y usa la caja habitual. Un abono conserva la ocupación. La mesa se libera tras la liquidación o cancelación autorizada y la resolución de sus comandas. En una unión se revisan ambos folios.
5. El propietario y el gerente pueden reasignar al mesero y trasladar el servicio abierto a una mesa libre con capacidad suficiente, antes de solicitar la cuenta o registrar pagos. El traslado conserva los artículos, el folio y la hora de apertura.

El paquete histórico de la 4.1 y su instalador se encuentran en `artifacts/floor-41-windows/`. Los resultados están en [TESTING.md](TESTING.md).

## Entrega 3.4 · tickets, ventas y panel del día

1. El propietario configura los datos comerciales y el pie de ticket en **Establecimiento**. En **Tickets e impresión**, puede cargar un PNG de hasta 512 × 512 y 256 KiB, detectar impresoras instaladas, elegir el controlador y el ancho, guardar las preferencias y enviar una prueba. Selecciona también el rollo correcto en las preferencias del controlador de Windows.
2. El último pago guarda el comprobante original. La confirmación muestra folio, total, efectivo y cambio. **Consultar comprobante** abre la vista de papel. **Imprimir ticket** solicita de una a tres copias. Se puede activar el envío automático y seguir con **Nueva venta**.
3. En **Historial de ventas** busca el folio o filtra por fechas, empleado, método y tipo de operación. Desde el detalle puedes consultar envíos, errores y reimprimir. Un envío interrumpido exige confirmar el reintento. Una impresora desconectada permite seguir cobrando y consultar el ticket más tarde.
4. **Inicio** muestra las ventas del día local del establecimiento. Los cajeros consultan sus propias ventas. Gerencia y propietario supervisan todas las cajas. Las devoluciones y anulaciones tienen comprobantes vinculados y conservan el folio y los importes históricos.

## Entrega 3.3 · cobrar y cerrar un turno

1. En **Caja → Abrir caja**, elige la caja principal o auxiliar. Introduce el efectivo que hay físicamente y confirma la apertura. El turno queda a nombre del usuario conectado.
2. En el POS, prepara un pedido para cobro y selecciona **Cobrar pedido**. Para recuperarlo, usa **Pedidos e historial**. El modal muestra el detalle, impuestos, descuento, pagos y saldo.
3. En efectivo, introduce el importe que deseas aplicar y el dinero entregado. Comprueba el cambio antes de confirmar. Para pago mixto, confirma cada parte con su método. Para tarjeta o transferencia, confirma primero la operación por el medio externo y luego regístrala en MesaCloud. La referencia es opcional.
4. El primer abono asigna el pedido a ese turno. Tras un cierre inesperado, recupera el folio y consulta los pagos antes de continuar. El último abono que cubre el saldo marca el pedido como **Pagado**.
5. En **Caja**, el historial permite consultar cada movimiento. Propietarios y gerentes pueden registrar ingresos, retiros, anulaciones y devoluciones manuales con motivo. Una corrección compensa el movimiento íntegro. Para reemplazar un importe erróneo, anula primero el registro y captura el correcto.
6. Para cerrar, resuelve los pedidos con abonos pendientes en ese turno. Introduce el efectivo contado, revisa la diferencia y confirma. Los pedidos sin abonos pueden cobrarse en un turno posterior. El corte conserva los importes y el responsable.

Los cajeros operan sus propias sesiones. Propietarios y gerentes también supervisan las de otros empleados. Los meseros pueden preparar sus pedidos para cobro. El módulo financiero exige permisos propios.

## Entrega 3.2 · preparar y recuperar pedidos

1. Configura el establecimiento y sus impuestos. En **Catálogo**, registra al menos un producto disponible en una categoría activa. El impuesto propio de un producto es opcional.
2. En **Punto de venta**, busca por nombre o SKU, elige una categoría o marca favoritos con la estrella. Selecciona el producto, su variante y sus complementos. El primer artículo genera el folio. Cada cambio confirmado queda guardado.
3. Cambia las cantidades o abre **Editar** para añadir observaciones individuales. **Nota del pedido** guarda las indicaciones generales. **Nuevo pedido** deja el anterior en el historial.
4. **Suspender** conserva el pedido para otro momento. Tras volver a entrar, abre **Pedidos e historial**, selecciona el folio y pulsa **Reabrir**. **Preparar para cobro** lo deja pendiente de pago. El personal de caja puede continuar desde ese estado.

Propietarios y gerentes pueden autorizar descuentos, reabrir pedidos pendientes de pago y cancelar pedidos. Cajeros operan pedidos abiertos y meseros gestionan los propios. Los pedidos con descuento requieren supervisión para cambiar artículos. Cocina carece de acceso al POS. El backend comprueba el permiso y la versión del pedido en cada escritura.

La primera apertura de una base 3.1 crea y verifica un respaldo antes de aplicar el esquema 6. Usa un perfil de pruebas para revisar la entrega. Las reglas de impuestos y redondeo se describen en el [modelo de datos](docs/DATA_MODEL.md).

## Entrega 3.1 · catálogo local

La versión de revisión `0.3.0-alpha.1` incorpora **Catálogo** en el menú del propietario y del gerente. Crea una categoría y registra productos con SKU, imagen opcional, precios en pesos, variantes con precio propio y complementos con cargo adicional. La búsqueda y los filtros incluyen productos inactivos. El filtro de disponibilidad exige producto y categoría activos. Los cambios quedan en SQLite y en auditoría.

La primera apertura de una base anterior crea un respaldo verificado antes de aplicar el esquema 5. Usa un perfil de prueba para revisar la entrega. El instalador 0.2.1 citado más abajo corresponde a la entrega anterior.

## Qué funciona

- Electron + React/TypeScript, temas claro/oscuro, identidad verde, navegación lateral y tarjetas conservadas.
- Sistema de diseño: tokens de contraste, formularios, tablas, botones, diálogos, notificaciones y controles táctiles reutilizables. Panel del día para el personal de caja del establecimiento configurado.
- Alta local del propietario, acceso por contraseña, sesiones revocables, bloqueo de intentos, roles y permisos comprobados en backend.
- Gestión de usuarios, contraseñas temporales con cambio obligatorio y auditoría con actor.
- Configuración persistente de establecimiento, horarios, formato de fecha, impuesto y pie del ticket. El POS utiliza la configuración de impuestos al abrir pedidos. Cada ticket guarda los datos comerciales de la venta.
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

Instalador de revisión 5.1 en [MesaCloud Local 0.5.0-alpha.1](artifacts/lan-51-review/MesaCloud-Local-0.5.0-alpha.1-Setup.exe). Instalador histórico 4.4 en [MesaCloud Local 0.4.0](artifacts/restaurant-44-review/MesaCloud-Local-0.4.0-Setup.exe). Instalador histórico 3.4 en `artifacts/receipt-34-windows/MesaCloud-Local-0.3.0-Setup.exe`. El instalador histórico 0.2.1 se conserva en `release/`. Los comandos de empaquetado usan `--publish never`. No se publicó una versión ni se actualizó la instalación real del usuario.

## Datos y acceso

Producción: `%APPDATA%\MesaCloud Local\data\mesacloud.sqlite`.
Desarrollo: `%APPDATA%\MesaCloud Local Development`.
Pruebas: perfiles aislados. Nunca apuntar automatización al perfil del restaurante.

Al abrir por primera vez, crear el propietario; no hay credenciales predeterminadas. Una base de 0.1.0 conserva su información y solicita este alta. Guarda fuera del equipo la clave que aparece al crear al propietario. Para una cuenta migrada o para reemplazar una clave, entra como propietario y abre **Cambiar contraseña → Recuperación sin internet**. Desde el acceso, **Recuperar cuenta propietaria** acepta el usuario, la clave y una contraseña nueva cuando existe un único propietario activo. La operación consume la clave y cierra sus sesiones. Después de entrar, genera otra clave. Las sesiones no sobreviven al reinicio.

El renderer de escritorio no hace peticiones a internet ni abre puertos por sí mismo: el servidor HTTPS/WSS de red local permanece deshabilitado hasta que el propietario lo autoriza explícitamente sobre interfaces privadas internas. Vite escucha en loopback durante desarrollo. Solo el actualizador configurado consulta sus servidores; la operación local y LAN no dependen de internet. No hay telemetría.

## Documentación

- [Desarrollo y comandos](DEVELOPMENT.md)
- [Guía de red local, tablets, certificados y firewall](docs/LAN_SETUP.md)
- [Actualizaciones, firmas y configuración pendiente](docs/UPDATES.md)
- [Sistema de diseño y análisis visual](docs/DESIGN_SYSTEM.md)
- [Arquitectura](ARCHITECTURE.md), [decisiones LAN](docs/decisions/003-lan-security.md) y [modelo de datos](docs/DATA_MODEL.md)
- [Pruebas y evidencia](TESTING.md)
- [Instalación](docs/INSTALLATION.md) y [seguridad](docs/SECURITY.md)
- [Plan por fases](ROADMAP.md) y [cambios](CHANGELOG.md)

Entregas posteriores multi-dispositivo (5.2+), inventario, licencias y restauración operativa siguen pendientes. La autenticación local no cifra SQLite ni protege frente a un administrador de Windows que modifique los archivos.

Código privado, sin licencia de redistribución. Revisar licencias y requisitos de distribución antes de comercializar.
