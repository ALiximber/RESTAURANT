# Sistema de diseño MesaCloud Local

## Análisis de 0.1.0 y criterio de continuidad

Se conserva Segoe UI Variable/Segoe UI, verde #136d60, superficies claras y oscuras, iconografía Lucide, navegación lateral, bordes suaves y tarjetas. No se sustituyó la identidad por una plantilla distinta.

Los problemas observados eran textos secundarios de 8–11 px, contraste insuficiente de #74808c sobre blanco (4.03:1), botones de 32–40 px, estilos de formularios repetidos y un banner que ocupaba el mismo espacio aunque el restaurante ya estuviera configurado. Las pantallas nuevas usan componentes compartidos; los estilos de 0.1 siguen como base mientras `design-system.css` centraliza los tokens y las mejoras.

## Tokens

| Uso | Claro | Oscuro |
| --- | --- | --- |
| Lienzo | #f6f8fa | #141e21 |
| Superficie | #ffffff | #1b2629 |
| Texto principal | #25313c | #e6eeea |
| Texto secundario | #556571 | #b0c1c0 |
| Marca / enlaces | #136d60 | #81d1b6 |
| Fondo de marca | #eaf4ef | #243d36 |
| Borde de control | #7b898f | #748c8d |
| Error | #a32c36 | #ffb3bc |

Contrastes calculados: texto secundario claro sobre blanco **6.02:1**, sobre lienzo **5.66:1**; secundario oscuro sobre tarjeta **8.29:1**; blanco sobre botón verde **6.41:1**. El objetivo para texto normal es al menos 4.5:1 conforme a [WCAG](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html). Estos valores no equivalen a una certificación completa de accesibilidad.

- Texto operativo: 15 px; etiquetas 14 px; textos secundarios 13 px. Los rótulos cortos de sección conservan 11 px.
- Escala de espacio: 4, 8, 12, 16, 24 y 32 px.
- Radios: control 8 px, tarjeta 12 px y diálogo 16 px.
- Objetivo de interacción: mínimo 44 px; controles POS 56 px; ajuste a puntero táctil.
- Foco visible de 3 px; preferencias de movimiento reducido respetadas.

## Componentes reutilizables

| Componente | Uso y contrato |
| --- | --- |
| `Button` | Variantes principal, outline, ghost y danger; tamaños normal, icon y touch; `busy` bloquea doble activación y anuncia espera. Iconos sin texto requieren `aria-label`. |
| `Field`, `SelectField`, `TextAreaField` | Etiqueta asociada, ayuda y error enlazados, `aria-invalid`, IDs únicos y atributos nativos. Validar también en backend. |
| `DataTable<T>` | Columnas tipadas, caption, encabezados semánticos, claves estables, estado vacío y región desplazable con teclado. |
| `Dialog` | Modal HTML nativo, foco contenido, Escape, título/descripción y devolución del foco al control de origen. |
| `Notification` | Información/éxito/error con regiones vivas; no desaparece antes de poder leerla. |
| `QuantityStepper` | Botones ± de 56 px, límites min/max, valor anunciado y callback controlado. Preparado para POS, aún no conectado a pedidos. |
| `ProductTile` | Nombre, precio desde centavos y disponibilidad; área táctil amplia. No crea productos de ejemplo en la aplicación. |

Importar desde `src/renderer/components/ui`. No copiar HTML de formularios ni colores sueltos para nuevas pantallas. Usar tokens semánticos; `danger` solo para acciones destructivas o de acceso sensibles. Los errores del servicio se muestran en lenguaje de usuario, sin SQL ni stacks.

## Resoluciones y composición

La navegación se comprime a un riel de iconos a 900 px; formularios pasan a una columna a 600 px. Las tablas se desplazan dentro de su propia región, sin forzar ancho global. Se verificaron 390, 820, 1024 y 1440 px con Playwright y ambos temas. La ventana Windows conserva mínimo de 820 px; el tamaño de 390 prepara los componentes para clientes futuros, no habilita todavía acceso LAN.

El banner de bienvenida conserva la ilustración en el alta inicial. Una vez guardado un restaurante real, usa `hero-compact`: sin ilustración dominante, con información breve y acceso a configuración. Los indicadores actuales describen SQLite y conectividad local; no son métricas de ventas. Cuando exista actividad operativa, su resumen deberá reemplazar el espacio introductorio, calculado desde datos reales.

## Verificación

Pruebas de axe sobre acceso, inicio, formularios, usuarios, diálogo y sistema; sin infracciones detectadas en las reglas WCAG A/AA ejecutadas. Se usa el modo de análisis de una sola ventana porque Electron no permite crear el target auxiliar de axe. Se comprobó también foco tras Escape, ausencia de desbordamiento horizontal y las interacciones reales de guardado. Queda pendiente validar hardware táctil físico y lectores de pantalla con usuarios.
