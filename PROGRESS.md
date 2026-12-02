# PROGRESS — PC CONTROL

## Estado: MVP funcionando de extremo a extremo (2026-11-30)

**Producción:** https://pc-control-api.ekaitzmartinezm.workers.dev (Worker + Durable Objects + PWA) · Supabase `pc-control` (Frankfurt).

### Entorno
| Herramienta | Estado |
|---|---|
| Node.js 24.16 / npm 11.13 | ✅ (npm workspaces; no hace falta pnpm) |
| .NET SDK 10.0.404 | ✅ instalado con winget |
| Wrangler 4.169 / Supabase CLI 3.4 | ✅ como devDependencies locales |
| Cloudflare | ✅ desplegado (`npm run deploy`) |
| Supabase | ✅ proyecto creado, migración aplicada, URLs de Auth configuradas |
| Docker Desktop | ❌ no arranca en este PC (sockets bloqueados del 21/09, error 1920 incluso como admin) → se usa Supabase en la nube |

### Terminado y comprobado
- **Base de datos** (`supabase/migrations`): 8 tablas, RLS, privilegios por columna, RPC transaccionales `pair_device` / `unlink_device`, Realtime.
- **API** (`apps/api`): vinculación, conexión WebSocket firmada (ECDSA P-256, ±60 s, anti-replay), órdenes con TTL, confirmación, idempotencia, cola ordenada por dispositivo, expiración por alarmas, revocación, rate limiting. Sirve también la PWA (mismo origen).
- **Agente Windows** (`agent/PCControl.Agent`, .NET 10, un solo exe autocontenido): servicio de Windows (`install` / `uninstall` / `pair` / `status`), clave privada con DPAPI + ACL SYSTEM/Administradores, heartbeat, reconexión con backoff, lista blanca de operaciones, métricas reales (CPU, RAM, discos, uptime; temperatura = `null`), se detiene y borra su identidad si lo desvinculan. Logs en el Visor de eventos de Windows (rotación gestionada por Windows).
- **Web/PWA** (`apps/web`, React + Vite): registro, login, recuperación de contraseña, lista de PCs con estado en tiempo real, añadir PC con código, apagar/reiniciar/suspender/actualizar con confirmación, historial, desvincular, aviso de «sin Internet», manifest y service worker.

- **Rediseño (v0.2)** según el diseño elegido por el usuario: bienvenida, dashboard, dispositivos, ficha de PC, monitorización con gráficas (Ahora / 1 h / 6 h / 24 h / 7 d), automatizaciones (apagar en X minutos, a una hora diaria, semanal; activar/desactivar/eliminar), perfil, vincular PC; barra inferior en móvil y lateral en escritorio. «Últimas operaciones» eliminado a petición del usuario.
- **Monitorización**: histórico en el SQLite del Durable Object (1 muestra/min 24 h + media horaria 30 días, se purga solo). `null` = sensor no disponible.
- **Automatizaciones**: tabla `schedules` (RLS), Cron Trigger cada minuto con reclamación atómica, zona horaria IANA con cambio de horario (tests), ejecuciones con más de 10 min de retraso se omiten (nunca un apagado tardío), si el PC está desconectado la orden falla y queda registrada.

### Pruebas realizadas
| Rediseño revisado en local con datos de demo (móvil 375×812 y escritorio 1280×800): dashboard, ficha, botón Estado → toast, monitorización, automatizaciones | ✅ |
| Cron local: automatización a +35 s → orden SLEEP entregada al PC simulado, automatización desactivada (una vez) | ✅ |
| Unit: 26/26 (incluye 8 de zona horaria / cambio de horario) · E2E producción 28/28 tras el despliegue · tu PC reconectó solo tras el despliegue | ✅ |
| Prueba | Resultado |
|---|---|
| Unit (Vitest): validador del protocolo, firma ECDSA, códigos | ✅ 18/18 |
| E2E con agente simulado contra **producción** (`npm run e2e -- <url>`): 28 comprobaciones (vinculación, firma, replay, offline, ciclo de orden, idempotencia, aislamiento entre usuarios con RLS, revocación) | ✅ 28/28 |
| **PC físico** (`tests/e2e/real-agent.mjs`): agente real como servicio en Windows 11 25H2 (Ryzen 9 5900X) → vinculación, conexión saliente a Cloudflare, GET_SYSTEM_INFO / GET_METRICS / GET_STATUS con datos reales (~1 s ida y vuelta), desvinculación → el servicio se detiene y borra su clave | ✅ 6/6 |
| PWA en viewport móvil (375×812): pantalla de login, sin errores de consola | ✅ |
| **Apagar / reiniciar / suspender en un PC real** | ⏳ no ejecutado por mí (apagaría el equipo del usuario); el código usa `shutdown.exe /s|/r /t 0` (sin forzar) y `SetSuspendState` |
| Pantallas con sesión iniciada en el navegador | ⏳ no comprobadas visualmente (no introduzco credenciales en producción) |

### Errores encontrados y arreglados
- Carrera en el DO: los ACK del agente se procesaban en paralelo (COMPLETED antes que RECEIVED). Arreglado con una cola por dispositivo.
- `connect` es un nombre reservado en `DurableObject` → `acceptAgent`.
- La CLI de Supabase enmascara la secret key sin `--reveal`.
- `supabase config push` habría desactivado la confirmación de email y el MFA en producción (la plantilla local trae otros valores) → se alineó `config.jsonc` con producción antes de aplicar.
- `wrangler dev` falla con `SQLITE_CANTOPEN` en rutas largas → `--persist-to C:/tmp/pcc-state`.

### Pendiente
1. Que el usuario cree su cuenta en la PWA y vincule su PC (ver README).
2. Instalador `.exe` con interfaz (hoy: exe + comandos en terminal de administrador) y firma de código (no hay certificado; Windows SmartScreen avisará).
3. Iconos PNG para iOS (hoy solo SVG: Android/escritorio instalan bien; iOS usa una captura).
4. Fase 5-8: histórico de métricas, temperatura (LibreHardwareMonitor), automatizaciones, Wake-on-LAN con gateway, MFA obligatorio para apagar, actualizaciones firmadas del agente, entornos staging/producción.

### 2026-12-01 — Agente 0.4.0 (instalación con doble clic)
- Doble clic en el exe: pide administrador (UAC), instala o actualiza el servicio y pide solo el código. `--api` es opcional (por defecto, producción). La consola de depuración pasa a ser `run`.
- La ruta del servicio se guarda entre comillas (también al actualizar).
- Probado con API simulada y sin permisos reales. Sin probar: UAC, instalación real del servicio y actualización desde 0.3.0.
- Publicar la release 0.4.0 **antes** de desplegar la web (los textos nuevos no valen para el exe 0.3.0).

### 2026-11-30 — Agente 0.3.0 (iconos, temperaturas, logo)
- Hecho y probado en el PC real: el servicio (SYSTEM) informa la GPU a 48 °C con agente 0.3.0; la CPU sale `null` (Ryzen: LibreHardwareMonitor necesita el controlador PawnIO, no instalado). E2E en producción 28/28, unitarias 29/29.
- iCUE no expone sus sensores a programas externos (su SDK es de luces/dispositivos): no se leen las temperaturas de Corsair.
- CPU: media desde la lectura anterior (antes 500 ms por minuto, perdía los picos).
- Iconos de apps abiertas (PNG 32 px en LIST_APPS); mensajes del agente hasta 256 KB.
- Iconos PNG del logo (iPhone 180, manifest 192/512, favicon) y `app.ico` del agente → punto 3 de Pendiente resuelto. Sin probar en el iPhone (hay que reinstalar la app de inicio para que iOS coja el icono).

### 2026-12-01 — Ver pantalla (agente 0.5.0)
- Solo ver, sin control: operación SCREENSHOT (monitor principal, JPEG ≤180 KB, 1600×900 en el PC real ≈100 KB).
- La imagen no pasa por Postgres: el Durable Object guarda solo la última (`GET /api/devices/:id/screen`, solo el dueño) y se borra al desvincular.
- E2E 31/31 en producción (incluye captura simulada, descarga del dueño y 404 para otro usuario). El PC real está en 0.5.0 y conectado.
- Sin probar: la captura pedida desde el móvil a través del servicio (solo el usuario puede, con su cuenta). Con el PC bloqueado da SCREEN_UNAVAILABLE.
- Se juntó con el 0.4.0 de otra sesión (instalación con doble clic): por eso esta versión es la 0.5.0.

### 2026-12-01 — Abrir aplicaciones (agente 0.6.0)
- Solo accesos del menú Inicio (87 en el PC real, sin desinstaladores ni herramientas de administración de Windows), con icono.
- LAUNCH_APP lleva solo un id (16 hex) de esa lista; el agente vuelve a leer el menú y abre el que coincide. Rutas y comandos se rechazan (prueba unitaria + E2E).
- Mensajes del agente hasta 512 KB (la lista con iconos son ~210 KB). E2E 32/32 en producción; el PC real está en 0.6.0.
- Sin probar: abrir una app desde el móvil a través del servicio (solo el usuario). Las apps de la Microsoft Store que no tienen acceso .lnk no salen.

### 2026-12-01 — Control parental (agente 0.7.0)
- Bloqueo desde el móvil que se rehace solo (si se desbloquea Windows estando bloqueado, se vuelve a bloquear en 1 s y avisa). Persiste en disco (reinicios y sin conexión).
- Registro por minuto de la app en primer plano (solo nombre y exe, nunca títulos), detección de juegos por carpeta de tienda / juego de Steam en curso / pantalla completa 3D, y marcado manual.
- Normas: límite diario de juegos (bloquea hasta el día siguiente), horario permitido. Avisos push: empezar a jugar, tiempo jugando, uso de noche, intento de desbloqueo, límite alcanzado.
- Cada cambio pide confirmación Aceptar/Cancelar; «Desactivar todo». Multiusuario: cada cuenta sus PCs y ajustes (RLS).
- Pruebas: 39 unitarias, E2E 41/41 en producción (agente simulado). PC real en 0.7.0 y conectado.
- Sin probar en real: el bloqueo y el re-bloqueo en el PC físico, los avisos en el iPhone y la detección de juegos con un juego abierto.
- Requisito: la cuenta de Windows del niño debe ser estándar (con administrador puede parar el servicio).
- Pendiente (Fase B): pantalla en directo por vídeo.

### 2026-12-01 — Juegos y encendido (agente 0.8.0)
- «Bloquear juegos» (el PC se puede usar, el juego en primer plano se cierra cada 3 s: primero como su X, si no responde se fuerza), «Horario de juegos», y el límite diario ahora cierra juegos en vez de bloquear el PC. Aviso «Juego cerrado».
- Avisos de encendido (al conectar con <10 min de uptime) y apagado (3 min sin conexión).
- Quitada la señal de «juego de Steam en curso»: podía cerrar el navegador. Navegadores, Discord, Spotify, OBS y reproductores nunca cuentan como juego.
- E2E 43/43 en producción. PC real en 0.8.0 y conectado. Sin probar en real: el cierre de un juego de verdad y los avisos en el iPhone.

### 2026-12-01 — Webs y modo estudio (agente 0.9.0)
- «Bloquear webs» (lista editable; por defecto twitch.tv, youtube.com, kick.com, tiktok.com, instagram.com) y «Modo estudio» (solo la lista de webs de clase: Google/Drive/Docs/Classroom, Office/Microsoft 365/Teams, Wikipedia).
- El agente (SYSTEM) escribe las políticas oficiales de navegador en HKLM: Chrome, Edge y Brave `URLBlocklist`/`URLAllowlist`; Firefox `WebsiteFilter`. Al quitarlo borra solo esas claves. Una cuenta estándar no las puede cambiar.
- Firefox lee las políticas al arrancar (se aplica al volver a abrirlo). Otros navegadores (Opera, portables) no se cubren.
- Dominios validados en el servidor y en el agente (sin `*`, rutas ni esquemas). 33 unitarias API + 15 protocolo; E2E 45/45 en producción.
- Sin probar en real: la instalación del 0.9.0 en el PC (UAC cancelado) y el bloqueo en Chrome/Edge/Firefox de verdad.

### 2026-12-01 — Cualquier navegador (agente 0.10.0)
- Con «Bloquear webs» o «Modo estudio» activo, cualquier navegador que no sea Chrome, Edge, Brave o Firefox (comprobado también por fabricante, así que renombrar el exe no sirve) se cierra al ponerse delante, cada 3 s, con aviso «Navegador cerrado».
- Navegador = registrado en Windows (HKLM/HKCU `Clients\StartMenuInternet`, se lee en cada comprobación, así que los que se instalen después también), nombre conocido (Opera, Vivaldi, LibreWolf, Waterfox, Tor no…), o carga el motor Chromium/Firefox (`chrome.dll`, `msedge.dll`, `xul.dll`: pilla los portables).
- Probado en el PC real con el helper: Chrome, Edge y Firefox → `filtered`; Bloc de notas y la app Claude (Electron, como Discord/Spotify) → no es navegador. Sin probar con Opera u otro navegador de verdad (no hay ninguno instalado).
- E2E 46/46 en producción.

### 2026-12-01 — Modo estudio por lista negra, horas de estudio y Firefox (agente 0.11.0)
- Prueba real: con el modo estudio activo, Kick seguía abierto en **Firefox** (Firefox solo lee políticas al arrancar). Chrome sí bloqueaba (kick.com sin respuesta, Docs abre) y las claves HKLM estaban bien.
- Arreglo: tras un cambio de webs (o al arrancar el servicio con filtro activo), el agente cierra el Firefox abierto de antes (como su X; forzado a los 8 s si pregunta por las pestañas). Firefox restaura la sesión ya con las políticas. Deja una línea Warning en el visor de eventos.
- Modo estudio ya no es lista blanca (rompía cosas de clase): bloquea la lista del padre + ~75 webs conocidas de juegos, redes, vídeo y streaming (`STUDY_BLOCK` en `apps/api/src/parental.ts`); lo demás abre. El servidor lo manda al agente como bloqueo normal. La columna `web_allow` queda sin uso.
- «Horas de estudio» (`study_from/study_to`): el modo estudio se activa solo dentro del horario, cada día.
- Arreglado: `Empty` se declaraba después de `current = Load()` en `Parental.cs` (un `policy.json` ilegible dejaba la política a null → "Object reference" en el bucle).
- 32 unitarias API; E2E 46/46 en producción. PC real en 0.11.0. Sin confirmar en real: el reinicio de Firefox (el usuario quitó el modo estudio antes de comprobarlo).

### 2026-12-02 — Pantalla en directo (agente 0.12.0)
- Vídeo H.264 real con el codificador de Windows (Media Foundation, `Microsoft H264 Encoder MFT`), sin ffmpeg ni descargas: 1280×720, 15 fps, ~1,5 Mbps, Constrained Baseline, keyframe cada 2 s. Captura GDI del monitor principal con el puntero. Helper `live` en la sesión del usuario → stdout → servicio → WebSocket binario del agente.
- Servidor: `POST /api/devices/:id/live` (dueño) da un ticket de un solo uso (30 s); el móvil abre `wss://…/api/live/:id?t=…` (los WebSocket del navegador no llevan cabeceras). El Durable Object etiqueta los sockets (`agent` / `viewer`, máx. 3), reenvía los frames sin tocarlos y avisa al PC con `LIVE {on, restart}`; el PC para si se cierra el último visor o tras 60 s sin keep-alive.
- Móvil: «Ver pantalla» abre en directo (WebCodecs; Annex B → AVCC + avcC) con pestaña «Captura» de reserva; si el móvil no tiene WebCodecs, solo captura.
- Probado: grabación local de 45 frames en 3,5 s, ffmpeg la decodifica sin errores; las funciones reales de `Live.tsx` decodifican 45/45 en Chromium. E2E 52/52 en producción.
- Probado por el usuario en su iPhone: funciona. Sin medir: la latencia por datos móviles.

### 2026-12-02 — PC CONTROL 2.0, tanda 1: auditoría y seguridad
- Auditoría completa en `docs/AUDIT-2.0.md` (matriz real, diagnóstico, decisiones).
- Profesores solo con sus aulas (RLS + Worker + avisos), cabeceras de seguridad, registro de actividad con autor de cada orden, privilegios sobrantes revocados. Migraciones `20261202600000_teacher_groups` y `20261202700000_audit` (reversibles).
- «Dispositivos» solo lista ordenadores sin aula.
- Pruebas: 15 protocolo, 48 API, 2 web, agente compila; E2E 65/65 en producción. El directo sigue siendo solo ver (decisión del dueño).

### 2026-12-02 — PC CONTROL 2.0, tanda 2: rediseño
- Tokens de diseño en `styles.css` (paleta del documento 2.0, Inter + Manrope, radios, sombras, transiciones) y `prefers-reduced-motion`.
- Panel: 4 indicadores reales (conectados, desconectados, con avisos, alertas nuevas) que filtran la lista; «Necesitan atención» (CPU/GPU ≥ 85 °C o disco < 10 % libre; nunca con sensores ausentes ni PCs apagados).
- Mis ordenadores: filtros, buscador y una línea de datos reales por PC (CPU, RAM, temperatura, tiempo encendido / «visto hace…»).
- Ficha del PC: «Ver pantalla» como acción principal, bloque Energía, hardware completo (GPU, cada disco). Quitado el botón «Encender (WoL)», que nunca funcionaba.
- Aula: «Eliminar aula» separado de los controles. Títulos alineados a la izquierda en escritorio. Errores HTTP/red con mensajes comprensibles. Registro de actividad distingue «error» de «vacío».
- Vista previa solo de desarrollo (`apps/web/dev/preview.html`, no se publica) para revisar pantallas en móvil y escritorio.
- Pruebas: 7 web, 48 API, 15 protocolo; E2E 65/65 en producción. Sin revisar con la cuenta real del dueño.

### 2026-12-02 — PC CONTROL 2.1: rediseño profesional (ver `docs/UX-2.1.md`)
- La cuenta del propietario ya no es centro: sin Aulas ni invitar profesores; mantiene Administración.
- Sistema de diseño (componentes en `ui.tsx`, CSS en un solo archivo), navegación por permisos, panel nuevo, tabla de equipos, ficha con 7 pestañas, página de control remoto (solo ver, con estado/fps/pantalla completa/reconectar), monitorización y automatizaciones con próxima ejecución y resultados.
- Pruebas: 9 web, 48 API, build correcto, 99 combinaciones pantalla × ancho sin desbordes. **Sin desplegar.**
