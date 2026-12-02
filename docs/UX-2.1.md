# PC CONTROL 2.1 — Auditoría UX/UI y rediseño

Fecha: 2026-12-02 · Rama `claude/changes` · **No desplegado** (pendiente de autorización). Continúa `docs/AUDIT-2.0.md`.

## 1. Auditoría inicial

| Área | Estado antes |
|---|---|
| CSS | Tres capas apiladas (base, «2.0», «polish») que se pisaban; clases muertas (`.hero`, `.stats`, `.pc-row`, `.screen-shot`…); radios y espaciados improvisados. |
| Componentes | Solo `Header`, `Sheet`, `Bar`, `Toggle`, `Spark`. Cada pantalla montaba sus propios vacíos, cargas y errores. |
| Navegación | Sidebar plano sin secciones; en móvil, Monitorización y Automatizaciones solo por chips del panel. No existía página de control remoto. |
| Panel | Ocupaba media pantalla en escritorio; sin actividad reciente, sin salud de la flota ni acciones rápidas. |
| Equipos | Tarjetas en rejilla en escritorio (poco densas); sin versión del agente. |
| Ficha | Todo en una pantalla; sin historial ni datos de sistema; el menú «⋯» escondía renombrar, aula y desvincular. |
| Directo | Sin estado, sin fps ni resolución, sin reconectar; pantalla completa a medias (en un stash). |
| Automatizaciones | Lista sin próxima ejecución ni resultado; sin historial. |

## 2. Problemas encontrados
- Datos antiguos de un PC apagado podían verse como actuales (disco en la lista).
- Botón primario desactivado en verde turbio; dobles líneas al final de tarjetas.
- Sheets sin cerrar con Escape; sin enlace «Saltar al contenido».
- Desbordes horizontales en la tabla de equipos (encontrados y corregidos en esta tanda).

## 3. Cambios realizados
- **Sistema de diseño** (`ui.tsx`): `Header` con miga de pan y eyebrow, `MetricCard`, `StatusBadge`, `Panel`, `EmptyState`, `LoadingState`, `ErrorState`, `Tabs` (flechas del teclado), `ConfirmDialog`; `Sheet` cierra con Escape y tiene variante ancha; `Bar` en ámbar a partir del 90 %.
- **CSS** reescrito en un solo archivo ordenado (tokens · base · componentes · shell · pantallas · breakpoints). Tokens de espaciado, radios y altura táctil (44 px).
- **Navegación por permisos reales**: secciones Workspace / Centro (Profesores, solo administrador de centro) / Plataforma (Administración, solo propietario). Barra inferior de 5 entradas según el rol. Tarjeta con el tipo de cuenta real.
- **Panel**: saludo, 4 indicadores reales con denominador, «Necesitan atención», aulas, tabla de equipos, actividad reciente (órdenes reales), salud media de los conectados (dice cuántos informan cada dato; sin equipos conectados no muestra cifras), últimas alertas y acciones rápidas.
- **Equipos**: tabla en escritorio (CPU, RAM, disco, versión del agente, estado) y filas compactas en móvil; filtros segmentados y buscador.
- **Ficha con pestañas**: Resumen, Control remoto, Aplicaciones, Sistema, Monitorización, Historial, Configuración.
- **Control remoto**: página propia que distingue lo que existe (vídeo en directo, pantalla completa) de lo que no (ratón y teclado). El visor muestra estado, resolución y fps medidos de los fotogramas recibidos, botón Reconectar y pantalla completa (overlay en iPhone).
- **Monitorización**: rangos de 15 min a 7 días, gráficas más altas, «Sensor no disponible» en vez de 0, huecos sin rellenar.
- **Automatizaciones**: próxima ejecución y último resultado en cada fila, y bloque «Últimas ejecuciones».
- **Perfil**: dos columnas en escritorio; tipo de cuenta real.

## 4. Capturas
Antes y después generadas desde la vista previa de desarrollo con datos de muestra (marcados «(muestra)»). No se usaron credenciales ni datos reales.

## 5. Pruebas
- TypeScript web y API: sin errores.
- Tests: 9 web (incluye `fleetHealth`), 48 API.
- Build de la web: correcto.
- Responsive: 11 pantallas × 9 anchos (375, 390, 768, 1000, 1024, 1180, 1280, 1440, 1920) sin desbordes de página ni elementos fuera de su tarjeta (comprobación automática en el navegador).
- E2E contra producción: **no ejecutado** en esta tanda porque no se ha desplegado.

## 6. Pendiente
- Ratón y teclado remotos: no implementados (decisión del dueño: «solo ver»). Requiere cambios en agente y protocolo y una revisión de seguridad.
- Calidad y resolución del directo elegibles, latencia: el agente no lo expone.
- Pestaña «Procesos»: el agente solo lista aplicaciones con ventana.
- Red y uso por núcleo en monitorización: el agente no los recoge.
- Gravedad y «resuelta» en alertas: las notificaciones no guardan esos campos.
- Pantalla de aula y control parental: estilo nuevo heredado, sin rediseño de estructura en esta tanda.
- Revisión con la cuenta real y en un iPhone físico.

## 7. Responsive
- 960–1279 px (portátiles pequeños): panel a una columna y tabla sin barras ni columna de agente.
- Las capturas de móvil con Chrome sin ventana no son fiables por debajo de ~500 px; el móvil se revisó con emulación real (375 y 390).

## 8. Riesgos
- Cambio visual grande en una sola tanda: conviene revisarlo en producción con la cuenta real antes de anunciarlo.
- La ruta `#/devices/:id/:pestaña` es nueva; los enlaces antiguos siguen funcionando (abren Resumen).

## 9. Archivos modificados
`apps/web/src/{styles.css, ui.tsx, screens.tsx, App.tsx, Live.tsx, api.ts, health.test.ts}`, `apps/web/dev/preview.tsx`, `docs/UX-2.1.md`, `PROGRESS.md`.

## 10. Estado por pantalla
| Pantalla | Estado |
|---|---|
| Panel personal / centro | Rediseñado |
| Equipos | Rediseñado (tabla) |
| Ficha del ordenador | Rediseñada (7 pestañas) |
| Control remoto | Nuevo |
| Monitorización | Rediseñada |
| Automatizaciones | Rediseñada |
| Alertas | Estilo nuevo; estructura igual |
| Perfil / Profesores | Estilo nuevo; Profesores con entrada propia |
| Aulas, Control parental, Administración, Vincular, Bienvenida, Registro, Login | Estilo nuevo heredado; estructura igual |
