# Informe de revisión · Entrega 5.1 · 0.5.0-alpha.1

La revisión partió del commit `54ddd7f` (`0.4.0`, esquema 12) con el árbol de Git limpio y 99/99 pruebas de Vitest aprobadas como línea base. Se diseñó e implementó la infraestructura de red local segura (esquema 13) manteniendo SQLite exclusivamente en el equipo principal.

**Dictamen.** La Entrega 5.1 cumple los criterios de aceptación para `0.5.0-alpha.1` en Windows x64: servidor LAN deshabilitado por defecto, activación exclusiva del propietario sobre interfaces privadas autorizadas, PKI local con validación TLS activa, emparejamiento y revocación de dispositivos, sesiones y permisos por rol, propagación en tiempo real por WebSockets autenticados después del commit, reconexión e idempotencia sin depender de internet.

| Verificación final | Resultado |
| --- | --- |
| TypeScript, Vite y NSIS Windows x64 (`--publish never`) | Aprobados. [Registro de compilación](artifacts/lan-51-build.log) |
| Vitest con SQLite y runtime de Electron | **106 pruebas aprobadas** en 9 archivos, 0 fallidas. [Registro](artifacts/lan-51-check.log) |
| Electron desde la compilación (Playwright) | **17 escenarios aprobados**, 0 fallidos. Incluye navegador secundario conectado por HTTPS/WSS. [Registro](artifacts/lan-51-e2e.log) |
| Ejecutable empaquetado Windows (`MesaCloud Local.exe`) | **17 escenarios aprobados**, 0 fallidos. Verifica TLS, emparejamiento, tiempo real sin internet y revocación sobre el binario final. [Registro](artifacts/lan-51-packaged.log) |
| Dependencias de producción (`npm.cmd audit --omit=dev`) | **0 vulnerabilidades** reportadas. |

### Cobertura de los 20 requisitos de prueba LAN

| Área probada | Evidencia reproducible |
| --- | --- |
| 1–2. Deshabilitada por defecto, activación del propietario e interfaces | `lan_config.enabled = 0` en bases nuevas y migradas desde esquema 12. Anónimo, mesero, cajero, cocinero y gerente reciben rechazo (`UNAUTHENTICATED` / `FORBIDDEN`). Se bloquean `0.0.0.0`, IPs públicas, CGNAT y APIPA. Al escuchar solo en `127.0.0.1`, la interfaz no autorizada `127.0.0.2` rechaza la conexión en el socket del sistema operativo. [Pruebas LAN](tests/unit/lan.test.ts) |
| 3–4. Emparejamiento, límites y revocación | Ventana temporal de 10 min con código almacenado solo como SHA-256; 5 intentos inválidos activan `RATE_LIMIT` (`429`). Dispositivo `pending` no opera hasta autorización del propietario; el token de enrolamiento se consume una sola vez. Revocar el dispositivo o desactivar LAN cierra al instante sesiones y WebSockets (`4003`). |
| 5–7 y 19. Autenticación, permisos, origen, CSRF y aislamiento SQLite | Sesiones individuales por empleado (`lan:<sessionId>`). Cocina carece de acceso a POS, pedidos y caja; un mesero no lee ni recibe eventos de pedidos de otro mesero; operaciones administrativas y rutas arbitrarias (`/../data/mesacloud.sqlite`, `sqlite:raw`, `lanConfigure`, `saveUser`) devuelven `403`/`404`. `Origin` inválido, `Sec-Fetch-Site: cross-site` y ausencia de `X-MesaCloud-CSRF` en cookies son rechazados y auditados en `lan_access_log`. |
| 8–9. Cifrado TLS y validación estricta de certificados | HTTP plano es rechazado. Conectar con `rejectUnauthorized: true` sin la CA de la instalación, con una CA ajena o hacia un nombre fuera de `subjectAltName` falla en el handshake TLS. Conectar con `mesacloud-local-ca.crt` a la IP SAN autorizada aprueba, incluso tras rotar el certificado hoja. |
| 10–11. WebSockets autenticados post-commit y reconexión | El handshake `WSS` rechaza clientes sin dispositivo o sin sesión válida. Un trigger que aborta la transacción SQLite demuestra que no se emiten eventos en rollbacks. Tras desconectar y reconectar, el cliente detecta saltos en `seq` / `serverBootId` y reconcilia el estado. |
| 12–15. Reintentos idempotentes, sin internet, reinicio y concurrencia | Reenviar el mismo `operationId` y `requestId` no duplica líneas, comandas, aperturas ni cobros; reutilizar `operationId` con otro contenido devuelve `CONFLICT`. Con el servidor detenido, el cliente declara operación no confirmada (`confirmed: false`) y conserva `operationId` para recuperarse al reiniciar el servidor principal (`restoreIfEnabled()`). Dos tablets compitiendo por abrir la misma mesa producen exactamente un éxito y un conflicto. |
| 16–18 y Firewall. Pedidos, comandas, cobros y Firewall privado | Flujo completo por LAN: apertura de mesa, alta de productos, dos comandas incrementales, avance en KDS a `Listo`, entrega por mesero, división de cuenta en 2 partes iguales, liquidación en caja y liberación automática de mesa. `WindowsFirewallManager` restringe la regla a `-Profile Private` y `-RemoteAddress LocalSubnet` sin desactivar el firewall, y la migración 12 → 13 genera y verifica el respaldo previo. |
| 20. Escenario integral sobre ejecutable Windows | El propietario activa LAN desde la interfaz, exporta la CA raíz y genera el código. Un navegador Microsoft Edge independiente (con red externa bloqueada) valida el pin SPKI TLS, solicita emparejamiento, es autorizado en el equipo principal, obliga el cambio de contraseña temporal de `elena.sala`, abre `T-01`, agrega `Taco LAN` y envía comanda; **Cocina** en el equipo principal la marca **Listo**, la tablet recibe el cambio en tiempo real por `WSS`, marca **Entregado** y al revocar el equipo vuelve de inmediato a la pantalla de emparejamiento. [Escenario E2E](tests/e2e/desktop.spec.ts) |

### Instalador de revisión Windows x64

- Archivo: `artifacts/lan-51-review/MesaCloud-Local-0.5.0-alpha.1-Setup.exe`
- Tamaño: `125477429` bytes
- SHA-256: `D207C44A241E4987FFDDC6002878C11FE025C4B3B5260A73A2FB7AEBFCF7EB0A`
- Generado con `--publish never`; sin publicación comercial ni modificación de la instalación real del usuario.

```powershell
npm.cmd run check
npm.cmd run dist:win -- --config.directories.output=artifacts/lan-51-review
$env:MESACLOUD_PACKAGED_EXE = (Resolve-Path "artifacts/lan-51-review/win-unpacked/MesaCloud Local.exe").Path
node scripts/test-packaged.mjs
```

## Informe histórico · Entrega 4.4 · 0.4.0

La revisión partió de `e25d8e1` con el esquema 11. La línea base tuvo 86 pruebas de unidad e integración aprobadas y 13 de 14 escenarios de escritorio aprobados. En el escenario fallido, el formulario de corrección de cocina se abrió con la versión anterior de una línea que estaba pasando a preparación. La vista ahora recupera el estado confirmado al finalizar la escritura. El escenario espera el indicador **En preparación** antes de editar. [Registro de partida](artifacts/split-baseline.log)

**Dictamen.** La Fase 4 cumple los criterios para la versión estable de desarrollo 0.4.0 en un equipo Windows. Se verificaron las operaciones anteriores y las de la entrega 4.4 con perfiles aislados.

| Verificación final | Resultado |
| --- | --- |
| TypeScript, Vite y NSIS Windows x64 | Aprobados. [Registro](artifacts/split-release-build.log) |
| Vitest con SQLite de Electron | 99 pruebas aprobadas en 8 archivos, 0 fallidas. [Ejecución final](artifacts/split-vitest-final.log) |
| Electron desde la compilación | 16 escenarios aprobados, 0 fallidos. [Registro](artifacts/split-release-desktop.log) |
| Ejecutable extraído del instalador | 16 escenarios aprobados, 0 fallidos. Incluye cola de impresión nativa y recuperación después de cierre forzado. [Registro](artifacts/split-packaged-final.log) |
| Desarrollo y actualización | 5 comprobaciones de arranque y HMR aprobadas, y 9 comprobaciones del actualizador de laboratorio aprobadas. |

**Incidencias de verificación.** Una ejecución de Vitest simultánea al empaquetado agotó dos tiempos límite de autenticación. Ambos casos pasaron al repetir la suite de forma aislada con sus límites originales. En esa repetición, la prueba de migración encontró `ENOTEMPTY` al retirar su directorio temporal en Windows después de cerrar las bases. El cierre de la prueba ahora reintenta la limpieza de ese directorio. [Ejecución concurrente](artifacts/split-release-unit.log) · [Primera repetición aislada](artifacts/split-unit-isolated.log)

### Qué se comprueba

| Área | Evidencia reproducible |
| --- | --- |
| Asignación | La suite de dominio divide cantidades de una línea con variante y complemento, y distribuye partes iguales con residuo. Comprueba por separado total, base, descuento e impuestos con dos tasas, impuestos incluidos o añadidos y tres descuentos. También prueba el rechazo de unidades sobrantes y subcuentas vacías. [Pruebas de reparto](tests/unit/split.test.ts) |
| Caja y concurrencia | Dos procesos con cajeros y sesiones distintos intentan cobrar la misma subcuenta. Se exige un éxito, un conflicto y un solo comprobante. Se ejercitan abono, transferencia, pago mixto, cambio, repetición de solicitud, reversión y nueva liquidación. El comprobante anterior se recupera con su contenido original. [Pruebas de integración](tests/unit/floor.test.ts) |
| Sala y cocina | Se comprueban el permiso de unión, las versiones de los dos servicios, el rechazo tras movimientos financieros, el mantenimiento de los dos folios, el origen de las comandas y la ubicación actual en el KDS. El pago antes de la entrega mantiene la mesa ocupada. |
| Autorización y persistencia | El mesero consulta sus propias subcuentas y puede solicitar la división. Cocina carece de permiso financiero. Un fallo inducido en la escritura de auditoría revierte toda la división. La prueba de migración abre una base del esquema 11 con movimientos y comprobante, compara los registros en el esquema 12 y vuelve a abrir el respaldo con el esquema anterior. |

### Prueba integral sin conexión

La mesa Sol se abrió para tres comensales. Dos menús de $150 y un especial de $180 generaron una comanda. La prueba preparó y entregó las líneas, repartió los productos desde el diálogo de cobro y registró $150 en efectivo con $50 de cambio, seguidos de $180 en tarjeta externa. Terminó Electron a la fuerza. Después del reinicio recuperó el mismo folio desde la mesa ocupada, las dos subcuentas liquidadas y los $150 pendientes. [Escenarios de escritorio](tests/e2e/desktop.spec.ts)

El tercer pago, de $150 en efectivo, dejó saldo cero. Se compararon los tres comprobantes con sus importes, mesa y medios de pago. El reporte reconoció una venta de $480. Caja registró $300 en efectivo y $180 en tarjeta. La mesa quedó libre, el corte tuvo diferencia de $0 y la auditoría conservó la división, los tres cobros, el cierre de visita y el cierre de caja.

El controlador de Windows emitió dos PDF para la tercera subcuenta. La prueba espera a que Windows termine de escribir cada archivo antes de recogerlo. Al revisar las páginas se leyó **ORIGINAL** en la primera y **COPIA · REIMPRESIÓN** en la segunda. Ambas muestran el mismo identificador de comprobante, folio P-000001, mesa Patio · Sol, subcuenta 3, un menú de $150, efectivo aplicado de $150 y cambio de $0. [Original](artifacts/print-check-7988bdeb-ee2b-4b96-afcf-247ac36aed99/desktop-divide-480-por-pro-e66ca-line-y-cuadra-venta-y-corte/subcuenta-3-original.pdf) · [Copia](artifacts/print-check-7988bdeb-ee2b-4b96-afcf-247ac36aed99/desktop-divide-480-por-pro-e66ca-line-y-cuadra-venta-y-corte/subcuenta-3-controlador.pdf)

### Windows y actualizaciones

Se construyó el instalador NSIS x64 de revisión con Electron 45.3.4. Se extrajo el programa del instalador y se compararon por SHA-256 tanto el ejecutable como `resources/app.asar` con la compilación previa al empaquetado. El instalador mide 125411963 bytes y su SHA-256 es `2398BBD6C3FB71BCA8615FC46B6D16BF1BF2C970AD33F13B1100A7093E4D16CD`. [Instalador](artifacts/restaurant-44-review/MesaCloud-Local-0.4.0-Setup.exe) · [Compilación](artifacts/split-release-build.log)

La prueba del actualizador usó dos instaladores del producto de laboratorio, una clave efímera y un servidor en loopback. Comprobó el rechazo de una firma inválida, metadatos discordantes y una descarga alterada. El reinicio autorizado migró el esquema 3 al 12 y conservó la identidad de instalación y los datos del restaurante. Se recalculó el SHA-256 de las copias previas a la instalación y a la migración. Ambas coincidieron con sus manifiestos. Tras apagar el servidor siguió funcionando el guardado local. La desinstalación del producto de laboratorio conservó su base. [Prueba del actualizador](artifacts/split-update-live.log)

La prueba de desarrollo verificó la ventana nativa visible, React, preload e IPC, conservación del formulario con HMR y reinicio controlado al editar main y preload. Se ejecutó sobre una copia temporal del código. [Registro de HMR](artifacts/split-hmr-final.log)

**Alcance.** Los perfiles y datos utilizados son de prueba. La impresión nativa utiliza Microsoft Print to PDF. La prueba en impresora térmica física, la instalación del producto de distribución en una VM Windows limpia y la firma comercial quedan pendientes.

Para reproducir las suites desde la raíz en PowerShell, con las dependencias del proyecto disponibles, ejecuta los comandos en orden. La última prueba crea una cola temporal del controlador Microsoft Print to PDF y requiere permiso para administrar esa cola.

```powershell
npm.cmd run check
npm.cmd run dist:win -- --config.directories.output=artifacts/restaurant-44-review
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File scripts/test-print-windows.ps1 -Executable "artifacts/restaurant-44-review/win-unpacked/MesaCloud Local.exe" -FullSuite
```

## Informe histórico · Entrega 4.3 · 0.4.0-alpha.3

Se partió del commit `f88bc60` con Git limpio. Antes de editar pasaron las 79 pruebas Vitest y los 13 escenarios Electron de la 4.2. Las ejecuciones posteriores usaron perfiles temporales independientes del restaurante de desarrollo. [Registro de partida](artifacts/kds-baseline.log)

| Área | Comprobación |
| --- | --- |
| Recepción y permisos | Un mesero envió el pedido desde el POS. Otra ventana, con una sesión de cocinero independiente y sin internet, recibió la comanda. Se verificó la denegación de consultas sin sesión y el rechazo de un canal de caja desde esa ventana. El cajero recibe un resumen por estados del pedido. |
| Estados y concurrencia | Dos procesos enviaron la misma transición sobre la misma versión. Hubo un éxito, un conflicto y un solo evento de avance. Una versión obsoleta en la segunda línea revirtió el grupo completo. Un fallo de auditoría inducido revirtió el envío y la notificación. Repetir la clave de un envío confirmado conservó un solo lote y un solo aviso interno. |
| Estaciones y servicio | Se comprobaron la asignación por categoría, la prioridad por producto, el retorno a la regla de categoría y la conservación de la ruta histórica. La vista general incluyó también las líneas sin estación. El traslado mantuvo la comanda, la mesa de origen y el mesero, y mostró la mesa actual. |
| Tiempos y alertas | Las pruebas ejercitaron los límites de advertencia y retraso y el rechazo de umbrales inválidos. Se comprobó el evento de reproducción del recurso WAV local, el silencio al cambiar estados o filtros y la opción de silenciar un envío nuevo. |
| Migración y recuperación | Se migró una base del esquema 10 con una línea en preparación. Se recuperaron identificador, estado, versión, hora de inicio y ambos eventos en dos aperturas. El respaldo se abrió por separado con el esquema 10. |
| Integridad financiera | La mesa Sol recibió dos hamburguesas de $90 y un refresco de $30. Cocina inició las dos líneas juntas y marcó primero el refresco listo. El mesero consultó las tres unidades listas en la mesa y confirmó la entrega. Un flan de $50 produjo una segunda comanda. Después de terminar Electron a la fuerza, se compararon ambas comandas con las originales y se cobró el folio de $260 hasta dejar el saldo en cero. |

Los casos específicos están en `tests/unit/kitchen.test.ts` y en el escenario **KDS offline entre dos ventanas** de `tests/e2e/desktop.spec.ts`. El catálogo y las cuentas de prueba se preparan mediante el preload. El envío, la preparación, la entrega y el cobro se realizan sobre los controles de la aplicación.

### Resultados finales

| Ejecución | Resultado |
| --- | --- |
| TypeScript, compilación y generación de NSIS | Aprobados. [Registro de compilación](artifacts/kds-review-build.log) |
| Vitest con el SQLite de Electron | 86 aprobadas, 0 fallidas. [Registro de Vitest](artifacts/kds-review-vitest.log) |
| Playwright sobre la aplicación compilada | 14 aprobadas, 0 fallidas. [Registro de escritorio](artifacts/kds-review-electron.log) |
| Playwright sobre el ejecutable empaquetado Windows x64 | 14 aprobadas, 0 fallidas. Incluye impresión mediante una cola temporal de Microsoft Print to PDF. [Registro del paquete](artifacts/kds-review-packaged.log) · [Capturas de las ventanas](artifacts/print-check-67df7a8d-142b-41b4-8ed5-53cd39a3b4b6/) |

En el escenario de dos ventanas se activó la pantalla completa. Con umbrales de 4 y 9 minutos se avanzó el reloj del renderer de prueba y se comprobaron los indicadores **Advertencia** y **Retraso**. Se verificaron accesibilidad y ancho de 800 px en tema oscuro. Tras el cierre forzado se recuperó el sonido activado y el audio permaneció en tiempo cero al cargar las comandas históricas.

El instalador de revisión pesa 125399179 bytes. SHA-256 `C41481BDB0C63DFE71AB1806F1AF22B7A6A4C08D726475B1E602B4C2304B2F03`.

**Incidencias corregidas.** La prueba inicial encontró que el selector de estación no tenía un nombre accesible inequívoco. Se añadió el nombre y se repitió el filtrado. Una segunda prueba activó el sonido inmediatamente antes de terminar Electron a la fuerza. El almacenamiento del navegador podía perder esa preferencia. La versión final confirma sonido y aviso visual en SQLite, con control de versión y auditoría independiente de las transiciones de preparación.

Quedan pendientes la firma comercial y la instalación en una máquina Windows limpia. La reproducción se comprueba en el motor de audio de Electron. La audibilidad en una cocina física depende del dispositivo y del volumen del equipo. [Instalador de revisión](artifacts/kds-43-review/MesaCloud-Local-0.4.0-alpha.3-Setup.exe)

## Informe histórico · Entrega 4.2 · 0.4.0-alpha.2

La revisión comenzó en el commit `8174321`, con el árbol de Git limpio. Antes de editar pasaron TypeScript, las 74 pruebas Vitest y los 12 escenarios Electron existentes. Las pruebas crearon sus propias bases y perfiles temporales.

| Verificación | Comprobación |
| --- | --- |
| Mostrador y mesa | El envío conserva producto, variante, extras, instrucciones, autor, hora, pedido y origen. Un lote admite varias líneas. Aumentar la cantidad de una línea de dos a tres produjo una segunda comanda de una unidad. |
| Concurrencia y reintentos | Dos procesos independientes enviaron el mismo pedido con solicitudes distintas. Solo uno creó el lote. El reintento con la clave original tuvo éxito y el uso de esa clave con otro contenido o actor fue rechazado. Un fallo de auditoría provocado revirtió la operación. |
| Estados e historial | Se verificaron los cuatro pasos desde pendiente hasta entregado, los saltos inválidos, versiones obsoletas, solicitudes, rechazo, corrección en preparación y cancelación por supervisor. Los cambios conservan la instrucción original. |
| Autorización | Se comprobaron las restricciones del cocinero, cajero y mesero, incluida la pérdida de acceso del mesero anterior tras una reasignación. Cocina recibe datos de preparación. El descuento de unidades y las correcciones requieren supervisión. |
| Mesas y recuperación | El traslado conservó el folio y la comanda de origen. La consulta mostró la nueva mesa. Se verificó la recuperación del pedido suspendido y la conservación de una visita cerrada. |
| Caja y comprobantes | En un pedido de $232 se registró un abono de $5. El intento de descontar unidades fue rechazado. Se canceló la preparación, se liquidaron los $227 restantes y se verificó que otra cancelación operativa posterior conservaba los mismos movimientos y comprobantes. |
| Migración 9 → 10 | Una base del esquema 9 contenía una mesa ocupada y un pedido con variante y extra. Tras la migración se comparó el pedido completo y se abrió el respaldo con el esquema antiguo. Un segundo arranque conservó el envío y la comprobación de claves foráneas pasó. |
| Flujo de escritorio offline | En la mesa Sol se registró la primera comanda con doble clic, se corrigió la instrucción en preparación y se marcó listo el café. Se envió el segundo café en otro lote. Tras terminar el proceso de Electron a la fuerza, se compararon las dos comandas completas, se confirmó la entrega y se cobró la cuenta de $90 hasta dejar el saldo en cero. |

Los casos de dominio están en `tests/unit/floor.test.ts`. El flujo de escritorio y la comprobación de accesibilidad están en `tests/e2e/desktop.spec.ts`. La prueba de escritorio usa el preload para crear los datos iniciales y la interfaz para enviar, corregir, entregar y cobrar.

### Resultados finales en Windows x64

| Ejecución | Resultado |
| --- | --- |
| TypeScript y compilación de producción | Aprobados con `npm.cmd run dist:win -- --config.directories.output=artifacts/prep-42-windows`. |
| Vitest sobre SQLite de Electron | 79 aprobadas, 0 fallidas. [Registro de dominio e integración](artifacts/prep-domain-final.log) |
| Playwright sobre la aplicación compilada | 13 aprobadas, 0 fallidas. [Registro de Electron](artifacts/prep-electron-final.log) |
| Playwright sobre el ejecutable Windows x64 empaquetado | Los mismos 13 escenarios aprobados, 0 fallidos. La regresión de impresión usó Microsoft Print to PDF mediante una cola temporal. [Registro del ejecutable](artifacts/prep-packaged.log) · [Capturas](artifacts/print-check-e2a2f05f-1f77-4c4d-9635-5921637fddba/) |

El instalador NSIS de revisión pesa 125371927 bytes. SHA-256 `94413827CE81DCB58DC5424D9A205F0A81C1764DDA751DBD4D4FEC6C074B5844`. La distribución comercial, la firma y la instalación en un Windows limpio quedan pendientes. El sistema funciona en un equipo local. La pantalla KDS de la 4.3 y la operación entre dispositivos por LAN requieren entregas posteriores. [Instalador de revisión](artifacts/prep-42-windows/MesaCloud-Local-0.4.0-alpha.2-Setup.exe)

## Informe histórico · Entrega 4.1 · 0.4.0-alpha.1

La revisión partió de `23e67d2` con Git limpio. La base 0.3.0 pasó 68 pruebas de dominio e integración y 11 escenarios Electron antes de editar. Se usaron bases y perfiles aislados.

| Verificación | Resultado |
| --- | --- |
| Suite final | TypeScript y compilación aprobados. Pasaron 74/74 pruebas Vitest y 12/12 escenarios Electron, incluidas las regresiones de la Fase 3. Los mismos 12 escenarios pasaron sobre el ejecutable x64 empaquetado. |
| Configuración y permisos | Alta, edición, orden, desactivación, duplicados por área, capacidad y mesa fuera de servicio. Se comprobó la restricción de caja y cocina, la reasignación por gerente y el acceso directo al pedido según el mesero asignado. |
| Concurrencia e historial | Dos procesos compitieron por la misma mesa. Hubo una apertura, un conflicto y un solo pedido. Un fallo inducido de auditoría revirtió tanto ocupación como pedido. Se conservaron los nombres históricos después de desactivar la mesa. |
| Traslado, venta y caja | Se rechazaron destino ocupado, fuera de servicio o sin capacidad, versión obsoleta, mesero sin permiso y cuenta solicitada. El traslado autorizado conservó folio y artículos. Un abono mantuvo la mesa ocupada. La liquidación la liberó y una devolución posterior respetó al siguiente grupo. |
| Migración 8 → 9 | Se abrió una base de esquema 8 con un pedido suspendido. Se recuperaron folio, estado, nota y versión como venta de mostrador. Se verificaron claves foráneas y se abrió el respaldo por separado con el esquema 8. |
| Servicio offline en la interfaz | Terraza, mesas T-01 y T-02, tres comensales y Luz Sala. Se agregó un café de $45 y se trasladó el servicio. Tras reiniciar, Luz recuperó el mismo folio en T-02, agregó otro café y solicitó la cuenta por $90. Se comprobó accesibilidad en temas claro y oscuro y ancho de 390 px. |

**Evidencia.** En `artifacts/` se conservan `floor-baseline.log`, `floor-domain.log`, `floor-check.log`, `floor-windows.log` y `floor-packaged.log`. Las capturas del ejecutable y la prueba de impresión están en `artifacts/print-check-6e37d1ab-f4ab-4da7-9ff8-07997cc29985/`. El instalador NSIS x64 de revisión pesa 125360944 bytes. SHA-256 `AFC7F63139EF2F9E301280E8577D38E9B039ECC86E1C3488BB0530660568B53C`.

**Incidencia de pruebas.** Después de los 12 escenarios empaquetados, el sistema de impresión todavía retenía el puerto virtual durante su retirada. Se retiró el puerto de prueba y se añadió un reintento acotado para ese error. La repetición del escenario de impresión y su limpieza está en `artifacts/floor-print-cleanup.log`.

**Archivos principales.** `src/infrastructure/database/migrations/009_floor.sql`, el servicio `src/infrastructure/database/floor.ts`, el contrato `src/shared/floor.ts` y la integración en `orders.ts` y `cash-repository.ts`. La autorización y el transporte pasan por los servicios de aplicación, main y preload. El plano está en `src/renderer/features/floor.tsx` y `floor.css`, conectado a `app.tsx` y `pos.tsx`. Las pruebas específicas están en `tests/unit/floor.test.ts` y `tests/e2e/desktop.spec.ts`.

**Límites.** La posición se edita mediante el orden de la cuadrícula. Arrastrar mesas, unir o separar cuentas y enviar comandas quedan para entregas posteriores. El instalador de revisión carece de firma comercial. La instalación en Windows limpio y la validación física con impresoras térmicas continúan pendientes.

## Informe histórico · Entrega 3.4 · 0.3.0

La revisión partió del commit `791900a`. Antes de editar pasaron TypeScript, 63 pruebas de dominio/integración y 10 escenarios Electron. El diario utiliza centavos y compensaciones por turno. La auditoría identificó que una reversión total liberaba el bloqueo de edición de los artículos. La 3.4 protege los artículos de todo pedido que ya tenga un original emitido, incluso después de esa reversión.

| Comprobación | Evidencia |
| --- | --- |
| Transacción e idempotencia | Un fallo inducido al insertar el ticket revierte el cobro. Repetir la solicitud conserva un original. Se cubren abonos sin liquidación, dos procesos sobre un mismo saldo, pago mixto, redondeo, descuento total y cambio. |
| Historia y correcciones | Cambiar comercio, precio o nombre del producto conserva el documento original. Una devolución crea su correctivo, mantiene el corte del turno cerrado y reduce el neto. Recuperar el saldo conserva el número de ventas. |
| Consultas y autorización | Local, empleado, método, folio, estado, página y fecha del negocio. Una venta a las 03:00 UTC corresponde al día local anterior en Ciudad de México. Se verifica el acceso propio del cajero y el rechazo de consultas financieras a cocina y mesero. |
| Cola | Solicitud repetida, impresión automática a 58 mm, reimpresión manual, auditoría por actor, error tras confirmar venta y recuperación desde SQLite de un envío interrumpido. Los resultados desconocidos requieren autorización explícita para repetir el trabajo. |
| Migración | Una base creada con las siete migraciones de alpha.3 y un cobro anterior se abrió con el esquema 8. Se recuperaron el cobro y el comprobante, y el respaldo se abrió por separado con el esquema 7. |
| Prueba integral offline | Restaurante, categoría y producto, usuario cajero y cambio de contraseña. Fondo $500.00, venta $350.00, recibido $400.00, cambio $50.00. Tras un fallo de impresión y un reinicio se recuperó el original y se solicitó una copia. Caja mostró un movimiento y un corte de $850.00 con diferencia $0.00. |
| Pago mixto | El escenario de $150 en efectivo y $200 en tarjeta manual incluye terminación forzada después del abono, devolución posterior, nueva liquidación y comprobaciones del original y los documentos correctivos. |

**Impresión comprobada en Windows.** Electron produjo PDF con páginas de 165.12 y 227.04 puntos, correspondientes a 58 y 80 mm con el redondeo de Chromium. Además se instaló temporalmente una cola de prueba con el controlador existente Microsoft Print To PDF y un puerto local dirigido a un archivo exclusivo de la prueba. La ruta real de reimpresión pasó por `webContents.print`, Windows aceptó el trabajo y el controlador produjo un PDF. Este controlador escogió Carta (612 × 792 puntos) para la salida de la cola. El ancho efectivo y el corte de papel en una térmica dependen del modelo y sus formularios instalados.

Los intentos anteriores con el puerto interactivo `PORTPROMPT:` no produjeron un archivo verificable. El controlador con puerto local permitió comprobar la salida de Windows. No se envió el ticket a OneNote, Fax ni a impresoras de producción. La prueba de rollo físico USB/red y la instalación en un Windows limpio quedan pendientes. La sesión de revisión utilizó perfiles aislados y datos de prueba.

**Reproducción.** `npm.cmd run check` ejecuta TypeScript, Vitest y Playwright. `npm.cmd run test:dev` comprueba ventana y HMR con cambios reales. En Windows, después de compilar, `scripts/test-print-windows.ps1` crea una cola transitoria con el controlador existente y la retira al finalizar. Acepta `-Executable` para verificar el binario empaquetado y `-FullSuite` para ejecutar todos los escenarios. Las capturas, la copia de Windows y los PDF de ambos anchos quedan en el directorio indicado por el script.

**Resultado final.** TypeScript y compilación aprobados. Pasaron 68/68 pruebas de Vitest y 11/11 escenarios Electron. Los mismos 11/11 pasaron sobre el ejecutable x64 empaquetado, incluyendo el envío de la copia a la cola de Windows. Las cinco comprobaciones de desarrollo y HMR aprobaron. El instalador NSIS de revisión pesa 125348650 bytes, tiene SHA-256 `2B991B1CCD1C1EE29299815B8FB420B66DF8F9D186E989E2CD6D1CDE4CFB7FCF` y carece de firma Authenticode. Se extrajeron del instalador el ejecutable y `resources/app.asar` y sus hashes coincidieron con el paquete probado.

Los registros de línea base, suite final, desarrollo, empaquetado y Playwright del ejecutable se encuentran respectivamente en `artifacts/receipt-baseline.log`, `receipt-check.log`, `receipt-dev.log`, `receipt-windows.log` y `receipt-packaged.log` dentro de `artifacts/`. La verificación del instalador está en `artifacts/receipt-installer.json`. Las capturas del flujo y archivos PDF del ejecutable están en `artifacts/print-check-c08700f3-2d8b-4feb-8c7a-78def6213d28/`. Tras la verificación adicional de permisos de impresión se repitieron las 13 pruebas de caja y el chequeo de tipos.

**Archivos principales.** La migración 008, `receipt-capture.ts`, `sales.ts` y `print-queue.ts` están en `src/infrastructure/database/`. El adaptador nativo es `src/electron/printing.ts`. Los contratos y el formato están en `src/shared/receipts.ts` y `thermal.ts`. La confirmación, la configuración y el historial utilizan `checkout.tsx`, `receipts.tsx` y `sales.tsx` bajo `src/renderer/features/`. Las pruebas están en `tests/unit/cash.test.ts` y `tests/e2e/desktop.spec.ts`.

## Informe histórico · Entrega 3.3 · 0.3.0-alpha.3

La revisión partió de `e585f05`, descendiente directo de `edb6d60`. Ese commit añadía un archivo vacío y se conservó. Los perfiles, empleados, importes y referencias utilizados en las pruebas son de prueba.

| Verificación | Resultado observado |
| --- | --- |
| Base 3.2 antes de editar | TypeScript, 55 pruebas unitarias y de integración y 9 E2E aprobadas. |
| Importes y fiscalidad | Centavos, límite de captura y de efectivo esperado, descuentos, cero, tasas mixtas, impuestos incluidos y adicionales y redondeo por línea. Se comprueba el total del pedido en el backend antes de aplicar cada abono. |
| Apertura, efectivo y corte | Una sola sesión activa por terminal. El efectivo esperado incluye fondo, efectivo aplicado y movimientos manuales. El corte conserva el contado, la diferencia, los totales por medio y el responsable. |
| Pago parcial y mixto | Pedido de $350.00, efectivo recibido $200.00, aplicado $150.00, cambio $50.00. Tras matar Electron y volver a iniciar sesión, se recuperó el saldo de $200.00. Un registro de tarjeta externa completó el pedido. |
| Arqueo y reinicio | Con fondo de $100.00, el efectivo esperado fue $250.00. Contar $249.50 produjo una diferencia de −$0.50 que permaneció visible tras cerrar y reabrir la aplicación. |
| Concurrencia e idempotencia | Dos procesos con conexiones independientes intentaron cobrar el mismo saldo y la misma versión con claves distintas. Una operación confirmó y la otra recibió conflicto. Una repetición con la misma clave devolvió el identificador ya registrado. |
| Autorización y correcciones | Acceso anónimo, mesero y cocina rechazados por los canales financieros. Cajeros limitados a sus sesiones. Ingresos, retiros, anulaciones y devoluciones requieren supervisión y motivo. Revertir íntegramente un pago cerrado crea un movimiento contrario en el turno abierto y preserva el corte anterior. |
| Atomicidad y mantenimiento | Provocar un error de auditoría revirtió el pago y el estado del pedido. Una caja abierta bloqueó el mantenimiento y el bloqueo activo rechazó una apertura. El cierre rechazó saldos parciales asignados. |
| Migración y restauración | Se migró del esquema 6 al 7 una base con folio 27 y una solicitud existente. Se restauró el respaldo en otro archivo, se abrió con el esquema 6 y se verificaron integridad, relaciones, pedido y solicitud. |

| Prueba adicional de distribución | Resultado |
| --- | --- |
| Ejecutable Windows x64 | Los 10 escenarios E2E aprobaron también sobre el paquete final, con perfiles temporales y el PATH del proceso restringido a System32. Incluyeron el registro de una devolución manual por tarjeta en el turno siguiente y el cobro en efectivo del saldo resultante. |
| Actualizador NSIS con identidad de prueba | El instalador aislado migró del esquema 3 al 7 con respaldo y conservó la identidad, el propietario, el establecimiento y la base después de desinstalar el producto de prueba. La operación local continuó con el servidor de actualización apagado. |

El arranque y HMR aprobaron las cinco comprobaciones de `artifacts/finance-dev-final.log`, incluida la regresión de los reportes temporales. Tras restaurar las ediciones que hace la prueba, los 15 archivos de `dist/` de la compilación final coincidieron byte por byte con el contenido del paquete Windows verificado.

**Resultados de compilación.** TypeScript y la compilación de Electron/Vite aprobaron. Vitest ejecutó 63 pruebas en cinco archivos y Playwright ejecutó 10 escenarios en Electron. La prueba de dos procesos usa el runtime de Electron y el repositorio de caja contra un archivo SQLite compartido.

**Instalador de revisión.** `artifacts/cash-33-windows/MesaCloud-Local-0.3.0-alpha.3-Setup.exe`, NSIS x64, 125320566 bytes. SHA-256 `E83086182701F24E4B9EEF1966EF826A5AE351D690E27C18E346DF47F55BFCE0`. Authenticode informa sin firma. Se extrajeron el ejecutable y `resources/app.asar` del instalador y sus hashes coincidieron con los del paquete probado. El resultado está en `artifacts/finance-installer.json`.

**Evidencia local.** La ejecución inicial se conserva en `artifacts/finance-baseline.log`. El conjunto integrado está en `artifacts/finance-check.log`, la última corrida específica de caja en `artifacts/finance-domain-final.log` y la construcción final en `artifacts/finance-win-final.log`. Los resultados del paquete y el actualizador están en `artifacts/finance-packaged-final.log` y `artifacts/finance-update-live.log`. En `artifacts/finance-packaged-tests/` están las capturas `pago-mixto.png` y `corte.png` del ejecutable.

**Archivos de implementación.** La migración `src/infrastructure/database/migrations/007_cash.sql` y `cash-repository.ts` en el directorio de base de datos gestionan turnos, diario y cortes. `src/shared/cash.ts` define las operaciones admitidas. La autorización está en `src/application/local-api.ts` y la integración del bloqueo en `src/electron/main.ts`. Las pantallas están en `src/renderer/features/cash-panel.tsx` y `checkout.tsx`. Las pruebas nuevas están en `tests/unit/cash.test.ts` y `tests/e2e/desktop.spec.ts`.

La primera prueba incremental reveló que una prueba histórica usaba el número 7 para simular un esquema futuro. Se cambió a la última versión conocida más uno. La prueba volvió a verificar el rechazo de una base incompatible. En una corrida de desarrollo coincidieron el arranque de Vite y la desinstalación del producto NSIS de prueba. Vite intentó leer un HTML de licencia que acababa de desaparecer y recargó la ventana. Se limitó la entrada a `index.html` y se excluyeron de la vigilancia los paquetes, compilaciones y reportes generados. La regresión crea y retira un HTML durante una sesión visible y comprueba que conserva el formulario.

**Alcance de revisión.** Tarjeta y transferencia registran una confirmación externa del operador. Las correcciones abarcan un movimiento completo y los ajustes posteriores al cierre corresponden al turno abierto. Quedan pendientes la distribución firmada, la instalación comercial en Windows limpio y la impresión de la Entrega 3.4. La recuperación se probó terminando Electron y con el renderer sin red. Un corte eléctrico físico queda fuera de esta prueba.

## Historial de validación de la Entrega 3.2 · 0.3.0-alpha.2

Pruebas en Windows x64 con perfiles aislados, catálogo de prueba y SQLite real. El instalador de revisión está en `artifacts/pos-32-windows/MesaCloud-Local-0.3.0-alpha.2-Setup.exe`. El archivo tiene 125304912 bytes y SHA-256 `E4B9E21CA8F171252F15B2BEF9FBCA515D6EDA974FB955AF2BBBCCA3B82F298E`. Authenticode informa **sin firma**.

| Verificación | Evidencia |
| --- | --- |
| Pruebas automatizadas | TypeScript aprobado, 55 pruebas unitarias e integración aprobadas en 4 archivos y 9 E2E aprobadas en Electron. |
| Inicio en desarrollo | Se comprobó la ventana nativa visible, el formulario conservó su contenido después de editar React y CSS, y solo los cambios de main o preload reiniciaron Electron. |
| Catálogo de 3.1 → esquema 6 | Se abrió una copia de esquema 5 con producto y categoría. El respaldo conservó el esquema y el SKU anteriores. El POS pudo agregar el producto con su precio original y la tasa heredada. |
| Integridad | Dos conexiones al mismo archivo intentaron modificar la misma versión. Solo prevaleció la primera edición. La repetición de una misma solicitud conservó un único folio. Un error de auditoría revirtió la creación. |
| Finanzas y permisos | Tasas mixtas, precios con impuesto incluido o adicional, medios centavos, descuentos y precios históricos. Pruebas de sesión, acceso por rol, propiedad del pedido y cancelación autorizada. |
| Escritorio offline | Un pedido con variante y complemento, dos unidades, 10 % de descuento e impuesto adicional del 16 % conservó el total de $35.50, el folio y la nota tras terminar Electron por la fuerza. Tras recuperar el folio, el operador lo dejó pendiente de pago. |
| Operación táctil | El doble clic sobre un producto simple generó una sola línea. La edición cambió cantidad y observación individual. Se verificaron eliminación, cancelación y controles de accesibilidad en ambos temas. |
| Paquete Windows x64 | Las 9 pruebas E2E aprobaron sobre el ejecutable con PATH restringido a System32. El ejecutable y `resources/app.asar` extraídos del instalador coincidieron por SHA-256 con los probados. |
| Actualización | El producto NSIS de pruebas migró del esquema 3 al 6 con respaldo, conservó identidad, propietario y establecimiento, y mantuvo el último cambio después de desinstalarlo. |

Antes del desarrollo se aprobaron 49 de las 50 pruebas unitarias y las 8 E2E anteriores. La prueba de catálogo con autenticación superó el límite de 5 segundos. Durante la validación integrada, la prueba de rotación de la clave offline también superó ese límite. Se ampliaron los plazos de esas dos pruebas manteniendo scrypt y las aserciones originales. La prueba de HMR excedió el plazo al ejecutarse en copias bajo `artifacts/`. La repetición desde el proyecto con su script habitual y un perfil temporal aprobó las cuatro comprobaciones.

Los registros de la revisión están en `artifacts/pos-check-final.log`, `pos-e2e-final.log`, `pos-packaged.log`, `pos-dev-workspace.log`, `pos-build.log`, `pos-installer-payload.json` y `pos-update-live.log` bajo `artifacts/`. Las capturas del ejecutable están en `artifacts/pos-packaged-tests/`. La pérdida de internet se simuló en el contexto del renderer. La recuperación se comprobó terminando el proceso. Quedan pendientes el reinicio físico de Windows y la instalación del paquete de distribución en Windows limpio.

## Historial de validación de la Entrega 3.1 · 0.3.0-alpha.1

| Verificación | Resultado |
| --- | --- |
| Base 0.2.1 previa a los cambios | 46 pruebas unitarias y de integración y 7 E2E aprobadas |
| TypeScript y compilación Electron/Vite | Aprobados |
| Vitest con SQLite y el runtime de Electron | 50 aprobadas |
| Playwright sobre los bundles de producción | 8 aprobadas |
| Playwright sobre el ejecutable Windows x64 | Las mismas 8 aprobadas |
| Actualización NSIS con identidad de pruebas | Migración de esquema 3 a 5 y conservación de los datos tras reinicio y desinstalación |

La prueba E2E creó una categoría y un producto con imagen, precio y variante sin conexión. Después de reiniciar Electron, encontró el producto por SKU, recuperó la variante y confirmó la desactivación. Las pruebas de integración comprobaron permisos, conflictos por versión y SKU duplicado, importes de variantes y complementos, paginación y reversión ante fallo de auditoría. Otra prueba migró una base de esquema 4 al 5 y verificó el respaldo. Al forzar un fallo de respaldo, el esquema original permaneció en versión 4.

La rotación de recuperación se verificó con credenciales de prueba. Los registros están bajo `artifacts/` en `catalog-check.log`, `catalog-unit-final.log`, `catalog-packaged.log` y `catalog-updater-live.log`. El instalador local de revisión se encuentra en `artifacts/catalog-31-windows/MesaCloud-Local-0.3.0-alpha.1-Setup.exe`. SHA-256 `63B6B5F1B7626D946E483F90299B36C3A62FA482993337EBB50B4BD984B46243`.

La entrega queda en revisión antes de implementar pedidos o cobros. La firma comercial y la instalación de distribución en Windows limpio siguen pendientes.

## Historial de validación de MesaCloud Local 0.2.1

Pruebas ejecutadas el 18 de noviembre de 2026 en Windows 10 Pro x64, compilación 19045. Se utilizaron perfiles temporales y la instalación de pruebas con identidad NSIS propia.

| Prueba | Resultado |
| --- | --- |
| TypeScript y compilación Electron/Vite | Aprobados |
| Vitest con el runtime de Electron | 46 aprobadas en 3 archivos |
| Playwright sobre los bundles de producción | 7 aprobadas |
| Playwright sobre el ejecutable Windows empaquetado | Las mismas 7 aprobadas con el PATH del proceso limitado a System32 |
| HMR y reinicio de main/preload | Aprobados en una copia independiente |
| Construcción de NSIS x64 | Instalador 0.2.1 generado, Authenticode sin firma |

Las regresiones ejecutaron 100 accesos consecutivos con scrypt real, saturación y expiración de los límites, revocación durante autenticación, cancelación de alta y recuperación, rotación y consumo de claves, conservación del nombre del actor y paginación con fechas iguales. La suite E2E recuperó al propietario sin conexión y verificó los flujos de empleados, permisos, configuración y persistencia de la fase anterior.

La compilación produjo `release/MesaCloud-Local-0.2.1-Setup.exe` (125280027 bytes). SHA-256 `793CBF4E3B3FCA5594D16E41081FB0D6CECB5C34F532BF64F28C5B24DF6FFD30`. La evidencia local está en `artifacts/unit-0.2.1.log`, `e2e-0.2.1.log`, `packaged-0.2.1.log`, `dev-0.2.1.log`, `build-windows-0.2.1.log` y `release-0.2.1.json`, todos bajo `artifacts/`.

## Actualización y persistencia

El producto NSIS de pruebas se instaló con esquema 3 y se actualizó al esquema 4. Se verificaron la identidad de instalación, el acceso del propietario, los ajustes del restaurante y la creación del respaldo previo. Se apagó el servidor, se guardó otro cambio y se desinstaló el producto de prueba. Al abrir la base preservada en modo de solo lectura se recuperó el último nombre guardado.

Dos intentos expusieron problemas en el verificador. El primero conservó en caché la cabecera ASAR tras reemplazar el archivo. El segundo reutilizó una descarga válida de la corrida anterior. La repetición con relectura de cabecera y directorio de caché exclusivo aprobó todas las comprobaciones. Evidencia en `artifacts/update-live-I0KJ9o/results.json` y `artifacts/update-0.2.1-isolated.log`. Para probar la migración, conservar el instalador de pruebas anterior con esquema 3 y ejecutar `node scripts/build-update-fixtures.mjs --target-only` después de compilar la versión nueva.

También se extrajeron del instalador de distribución su ejecutable y `resources/app.asar`. Ambos hashes coinciden con el paquete que aprobó las 7 E2E. Comparación en `artifacts/installer-payload-0.2.1.json`.

## Criterio abierto para Windows limpio

Hyper-V denegó el acceso a la sesión de pruebas y Windows Sandbox no estuvo disponible. El equipo anfitrión tiene Node y Docker instalados. La validación del instalador de distribución requiere una VM o una instalación limpia de Windows. En una VM desechable sin esas dependencias, instalar 0.2.1 y guardar un restaurante, reiniciar y comprobar los datos. Desde otro snapshot limpio, instalar 0.2.0, crear datos, actualizar con el instalador 0.2.1 y comprobar la misma identidad y configuración. Tras desinstalar y reinstalar, confirmar el último guardado y el acceso del propietario.

## Evidencia histórica de 0.2.0

Ejecución: 2026-11-18, Windows 10 x64 build 19045, Node de desarrollo 26.13.0, Electron 45.3.4 / Node 24.22.3. No es una certificación de todos los Windows.

## Resultados

| Comprobación | Resultado |
| --- | --- |
| TypeScript estricto | Sin errores |
| Vitest | 36 pruebas aprobadas |
| Playwright sobre Electron con bundles de producción | 6 pruebas aprobadas |
| Ejecutable empaquetado Windows 0.2.0 | Las mismas 6 E2E aprobadas, sin Vite y con perfiles aislados |
| Construcción NSIS 0.2.0 | Instalador generado localmente, sin publicar y sin firma comercial |
| Desarrollo real React/CSS/main/preload | HMR y reinicios con persistencia aprobados; error de compilación conserva proceso anterior |
| Accesibilidad automatizada | Sin infracciones axe en estados examinados, ambos temas |
| Resoluciones renderer | 390, 820, 1024 y 1440 px sin desbordamiento horizontal de página |
| Auditoría de dependencias de producción | 0 vulnerabilidades reportadas |
| Actualización real NSIS | test.1 → test.2, firma de manifiesto, progreso, confirmación y conservación de SQLite comprobados |

El diseño a 390 px es preparación responsive del renderer; el mínimo actual de ventana Electron sigue en 820 px. Axe no sustituye revisión completa con lectores de pantalla, usuarios ni dispositivos táctiles físicos.

## Cobertura

- SQLite real: WAL, claves foráneas, integridad, identidad, auditoría/outbox, conflictos optimistas, SQL parametrizado, migraciones, corrupción y rollback. Migración desde 001 conserva identidad/configuración.
- Autenticación: bootstrap único, hash seguro, bloqueo persistente, expiración, permisos, revocación, protección del último propietario, cambio obligatorio de contraseña y rechazo de escalamiento de roles.
- E2E: guardar offline, cerrar/reabrir, crash del proceso, sandbox, payloads inválidos, alta y desactivación de usuario real, acceso con contraseña temporal, permisos backend, formulario de solo lectura, auditoría, temas, foco/teclado/Escape y pantalla de actualizaciones deshabilitadas.
- Supervisor dev: edición real y temporal de React/CSS conserva el formulario y PID; cambios main/preload reinician y conservan datos; sintaxis inválida conserva la instancia anterior. Archivos restaurados al terminar.
- Confianza: firma Ed25519 inválida, canal/versión mínima/downgrade, SHA-512, archivo sin Authenticode, HTTP público y uso no autorizado de local-test.
- Mantenimiento: rechazo de operaciones pendientes y bloqueo de ventas inyectado en prueba unitaria; respaldo fallido y error del motor durante respaldo no instalan. No hay POS real en esta fase.
- Snapshot: copia online de SQLite abierta, integridad/FKs y reapertura con recuperación de un registro real.

Las pruebas del adaptador de orquestación usan un motor de prueba y están identificadas como tales. La prueba adicional NSIS instala y actualiza binarios reales de un producto separado con AppId propio.

## Actualización real aislada

Se instalaron las versiones `0.2.1-test.1` y `0.2.1-test.2` de MesaCloud Update Test en artifacts, con perfil exclusivo y servidor loopback. La aplicación instalada rechazó firma, metadatos y archivo alterados; descargó la versión válida mostrando progreso. Cerrar normalmente y cancelar el diálogo no instalaron. La confirmación explícita actualizó a test.2 y conservó identidad, propietario y configuración, con snapshot previo. Al apagar el servidor, el guardado local siguió funcionando. El producto de prueba se desinstala al terminar.

No se usó certificado comercial válido. Local-test omite Authenticode bajo restricciones de versión/perfil/loopback y mantiene Ed25519. Producción exige ambas firmas. No se verificó infraestructura pública, SmartScreen ni redes corporativas.

## Reproducir

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd run test:dev
npm.cmd run dist:win
npm.cmd run test:packaged
npm.cmd run test:updates:build
npm.cmd run test:updates:live
```

No ejecutar test:dev mientras se editan los mismos archivos. No compartir perfiles de automatización con datos reales. El test offline de UI corta el contexto Chromium; el de actualizaciones apaga el servidor real. No se desconectó físicamente el equipo. Terminar un proceso no reproduce un corte eléctrico.

## Evidencia local

- `artifacts/check-0.2.0.log`: tipos, 36 pruebas y 6 E2E.
- `artifacts/build-windows-0.2.0.log`, `artifacts/packaged-tests-0.2.0.log` y `artifacts/release-0.2.0.json`: build final, 6 E2E del paquete y checksum del instalador.
- `artifacts/dev-live-final.log` y `artifacts/dev-live.log`: HMR y reinicio real.
- `artifacts/update-fixtures-build.log`: instaladores de prueba.
- `artifacts/update-live-final.log` y `artifacts/update-live-*/results.json`: actualización real y perfil/snapshot de evidencia.
- `artifacts/dependency-production-0.2.0.json`, `artifacts/dependency-audit.json`: auditorías.
- `test-results/` y `playwright-report/index.html`: capturas reales y reporte de la última corrida E2E.

La última repetición con el código definitivo guardó sus resultados en `artifacts/update-live-mOyK5f/results.json`.

Artefactos excluidos de Git. No contienen datos del restaurante real. La clave de prueba es efímera, está fuera del feed y de los paquetes, y no sirve para distribución comercial.

## Instalador final

`release/MesaCloud-Local-0.2.0-Setup.exe`, 125277801 bytes, sin firma comercial.

SHA-256: `212454A954F0E7692EC25EBE4B73390A48C3C2DB4AFA651D6DDE7BFB0E00A2E3`.

## Historial y límites

0.1.0 tuvo 14 pruebas unitarias y 3 E2E; estas últimas también pasaron sobre su paquete y su instalación NSIS, con desinstalación y preservación de marcador AppData. Esa evidencia histórica no se presenta como instalación de 0.2.0 sobre datos del usuario.

`scripts/test-installer.ps1` rechaza ejecutarse cuando existe instalación/perfil/acceso directo del producto real. No se repitió sobre el perfil existente del usuario. La actualización automatizada usa exclusivamente MesaCloud Update Test.

No implementado/probado: ventas, pagos, caja, impresión física, LAN, licencias, restauración operativa general o recuperación eléctrica. No hay rollback automático. API SQLite experimental y 12 avisos altos en herramientas de desarrollo: [seguridad](docs/SECURITY.md).
