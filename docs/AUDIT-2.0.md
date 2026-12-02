# PC CONTROL 2.0 — Auditoría inicial (2026-12-02)

Base auditada: `main` en `a8d46a9`. Todo lo marcado «probado» se ha ejecutado de verdad en esta auditoría
(salvo donde se indica que lo probó el usuario).

## Línea base ejecutada

| Comprobación | Resultado |
|---|---|
| Protocolo (`packages/protocol`, vitest) | 15/15 |
| API (`apps/api`, tsc + vitest) | tsc OK, 48/48 |
| Web (`apps/web`, tsc + vitest + build) | tsc OK, 2/2, build OK |
| Agente (.NET 10, `dotnet build -c Release`) | compila sin errores |
| E2E contra producción (`tests/e2e/flow.mjs`, agente simulado) | 52/52 en la última ejecución (2026-12-01) |
| RLS en producción (consulta de solo lectura a `pg_class`/`pg_policies`) | RLS activo en las 18 tablas de `public` |

## Matriz de funcionalidades

| Funcionalidad | Estado real | Problema | Acción |
|---|---|---|---|
| Autenticación (Supabase, JWT verificado con JWKS en el Worker) | Implementada y probada (E2E) | — | Mantener |
| Registro de equipos (código / QR, firma ECDSA P-256) | Implementada y probada | — | Mantener |
| Conexión WebSocket agente ↔ DO (hibernación, anti-replay, backoff) | Implementada y probada | — | Mantener |
| Órdenes tipadas (apagar, reiniciar, suspender, apps, abrir del menú Inicio) | Implementada y probada | Lista blanca correcta: no hay ejecución de comandos libres | Mantener |
| Pantalla en directo (H.264 de Windows → DO → WebCodecs) | Implementada y probada (el usuario en iPhone) | Solo monitor principal, 15 fps fijos, sin calidad ajustable | Mejorar |
| Ratón y teclado remotos | **Pendiente** (decisión de producto anterior: «solo ver») | El prompt 2.0 lo pide; cambia el modelo de riesgo | **Requiere decisión del dueño** |
| Monitorización CPU/RAM/GPU/temperaturas/discos + gráficas 15 min–30 días | Implementada y probada | Sin red, sin uso por núcleo, sin procesos con CPU/RAM | Ampliar |
| Automatizaciones (programaciones semanales de órdenes) | Implementada y probada (E2E) | Solo órdenes de energía | Ampliar |
| Alertas (push sin payload, deduplicadas) | Implementada; push en iPhone probado por el usuario | Sin alertas de umbral (temperatura, CPU, disco) | Ampliar |
| Control parental (bloqueo, juegos, webs, modo estudio, horarios) | Implementada y probada en PC real | — | Mantener |
| Centros, aulas, profesores, solicitudes | Implementada (E2E parcial) | **Profesores ven y mandan sobre TODOS los PCs del centro** (no hay asignación por aula) | Corregir (seguridad) |
| Instalador (exe único, doble clic, servicio con reinicio automático) | Implementada y probada en PC real | Sin firma Authenticode (SmartScreen avisa); sin autoactualización | Documentar; la firma requiere un certificado de pago |
| App Android (envoltorio de la PWA) | Implementada, no verificada aquí | — | — |
| Archivos y portapapeles | **Pendiente** | Superficie de riesgo grande | Diseñar con rutas limitadas |
| Auditoría de acciones | **Parcial** | `activity_logs` solo registra vinculación, revocación y programaciones; no órdenes, cambios de control parental ni sesiones en directo; no se muestra en la app | Corregir |
| Cabeceras de seguridad de la web | **Pendiente** | Sin CSP, sin `frame-ancestors` (clickjacking en una app que apaga PCs), sin `nosniff` | Corregir |
| Diseño visual | Funcional, coherente a medias | `screens.tsx` (746 líneas) mezcla 10 pantallas; estilos sin tokens completos | Rediseño por fases |

## Diagnóstico crítico (de más a menos importante)

1. **Profesores con acceso total al centro (importante).** `account_id()` y `accountOf()` hacen que un profesor actúe
   sobre la cuenta del centro entero y `adminOnly()` es una *lista negra* de rutas. Consecuencia: un profesor puede ver
   en directo o apagar los PCs de cualquier aula, y cualquier ruta nueva queda abierta a profesores por defecto.
   Arreglo: asignación profesor ↔ aulas en base de datos, comprobada en el Worker y en RLS.
2. **Sin cabeceras de seguridad (medio, barato).** La app se puede incrustar en un `<iframe>` ajeno (clickjacking sobre
   «Apagar»). Arreglo: `_headers` de Workers Static Assets con CSP, `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy`.
3. **Auditoría incompleta (medio).** En un centro, quién apagó qué y quién miró qué pantalla debe quedar registrado y
   visible para el administrador.
4. **Privilegios sobrantes (bajo).** `push_subscriptions` concede todo a `anon` y `authenticated` (RLS sin políticas lo
   bloquea igualmente) y `device_settings`/`notifications` conceden `select` a `anon`. Arreglo: revocar, por defensa en
   profundidad.
5. **Distribución sin firma (bajo técnico, alto comercial).** SmartScreen avisará en cada PC nuevo hasta firmar con un
   certificado de editor. No se resuelve desde el código.

Lo que está **bien y no se toca**: clave del agente con DPAPI de máquina + ACL de carpeta solo SYSTEM/Administradores,
TLS con validación estándar, CORS de un único origen, rate limiting por usuario e IP, operaciones tipadas validadas en
servidor y agente, tickets de un solo uso para el directo, sin `innerHTML`/`eval` en la web, clave secreta de Supabase
solo en el Worker.

## Decisiones técnicas

- **Streaming:** se mantiene WebSocket + H.264 por el Durable Object. Funciona, atraviesa CG-NAT y no necesita
  STUN/TURN. WebRTC solo aportaría algo menos de latencia a cambio de un servidor TURN: hoy no hay mejora demostrable.
- **Sin dependencias nuevas** (TanStack Query, Zustand, Zod, Recharts…): el estado remoto ya es Supabase Realtime +
  recarga y las gráficas ya existen. Se añadirán solo si un problema concreto lo justifica.

## Corregido en esta tanda (rama `claude/changes`, desplegado y probado en producción)

| Punto | Cambio | Prueba |
|---|---|---|
| 1. Profesores con acceso total | `center_member_groups` + `all_groups`; RLS con `sees()` en dispositivos, estado, órdenes, programaciones, ajustes, avisos y aulas; Worker con una sola puerta (`can_access_device`) para todas las rutas de PC, programaciones y aulas; avisos push solo a profesores del aula; pantalla «Aulas» por profesor en Perfil. Los profesores existentes conservan «todas las aulas». | E2E: 10 comprobaciones con RLS real (sin aulas no ve nada, con aula sí, fuera del aula no, no puede asignarse aulas) |
| 2. Cabeceras | `_headers`: CSP, `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy`, `Permissions-Policy` (cámara solo para el escáner QR propio) | `curl -I` en producción; la app carga sin errores de consola |
| 3. Auditoría | `commands.actor_id` (quién mandó cada orden) y `activity_logs` para ver en directo, control parental y aulas de profesores; «Registro de actividad» en Alertas, solo para el titular | E2E: 3 comprobaciones (el titular ve quién miró y quién mandó; un profesor no lee el registro) |
| 4. Privilegios sobrantes | `revoke` en `push_subscriptions`, `device_settings`, `notifications` | Migración aplicada; E2E 65/65 |

Decisión del dueño (2026-12-02): el directo sigue siendo **solo ver** (sin ratón ni teclado remotos).
