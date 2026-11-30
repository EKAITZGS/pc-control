# PROGRESS — PC CONTROL

## Fase actual: 1 (Fundamentos), backend terminado a falta de credenciales

### Entorno inspeccionado (2026-11-30)
| Herramienta | Estado |
|---|---|
| Node.js 24.16 / npm 11.13 | ✅ |
| Git 2.54 | ✅ (repo inicializado, sin commits) |
| Wrangler 4.169 | ✅ como devDependency local (no global) |
| pnpm | ❌ no instalado → se usan **npm workspaces** (no hace falta pnpm) |
| .NET SDK | ❌ solo runtime (`dotnet --list-sdks` vacío) → **bloquea la fase 2** |
| Supabase CLI | ❌ no instalado (opcional: el SQL se puede pegar en el SQL Editor) |
| Cuentas Cloudflare / Supabase | ❌ sin credenciales en este equipo |

### Terminado y comprobado
- `docs/ARCHITECTURE.md`: arquitectura, identidad del agente, protocolo v1, decisiones justificadas.
- `supabase/migrations/…_initial_schema.sql`: 8 tablas, RLS, privilegios por columna, RPC transaccionales `pair_device` / `unlink_device` y Realtime. **Sin ejecutar todavía contra un Postgres real.**
- `packages/protocol`: tipos, lista blanca de operaciones, validador de mensajes y transiciones de estado.
- `apps/api` (Worker + Durable Object `DeviceHub`):
  - `POST /api/pairing-codes`: código de un solo uso, SHA-256, 10 min.
  - `POST /api/agent/pair`: vinculación atómica y límite del plan.
  - `GET /api/agent/connect`: WebSocket con firma ECDSA, ±60 s, anti-replay de nonce y una sola conexión por dispositivo.
  - `POST /api/devices/:id/commands`: comprobación de propiedad, confirmación de SHUTDOWN/RESTART, `Idempotency-Key`, TTL de 60 s y FAILED inmediato si está offline.
  - `DELETE /api/devices/:id`: revoca credenciales y cierra el socket.
  - Heartbeat con auto-respuesta (sin despertar el DO), expiración de órdenes con alarmas y rate limiting.

### Pruebas realizadas
| Prueba | Resultado |
|---|---|
| `tsc` (strict) del Worker | ✅ |
| Vitest: 18 tests (validador, firma ECDSA, otra clave, otro device_id, ventana temporal, códigos) | ✅ |
| `wrangler deploy --dry-run` (bundle 54 KiB y bindings) | ✅ |
| `wrangler dev` (workerd local): `/health` 200, sin token 401, sin upgrade 426, device_id inválido 401, body inválido 400, CORS | ✅ |
| Migración aplicada en Supabase real (proyecto `pc-control`, Frankfurt, Postgres 17) | ✅ |
| E2E `npm run e2e` (Worker local + Supabase real + agente simulado ECDSA): 28 comprobaciones — vinculación, código de un solo uso, offline→FAILED, firma inválida, replay de nonce, heartbeat, métricas con `null`, ciclo completo de orden con sellos de tiempo, confirmación, lista blanca, idempotencia, aislamiento usuario B (API + RLS), credenciales ocultas, privilegios por columna, revocación (socket 4001) | ✅ |
| Rate limiting (429 al superar 10 conexiones/min) | ✅ observado en el E2E |
| Apagar / reiniciar / suspender | ⏳ necesita agente + PC físico |

### Errores encontrados
- `connect` es un nombre reservado en `DurableObject` → renombrado a `acceptAgent`.
- **Carrera en el DO** (encontrada por el E2E): los ACK del agente se procesaban en paralelo y COMPLETED llegaba antes que RECEIVED, perdiendo `received_at`/`executing_at`. Arreglado: cola por dispositivo y SENT se marca antes de enviar.
- Docker Desktop no arranca en este PC (sockets bloqueados del 21/09, error 1920 incluso como admin) → se usa Supabase en la nube en vez de local.
- `wrangler dev` falla con `SQLITE_CANTOPEN` en rutas de Windows muy largas → usar `npx wrangler dev --persist-to C:/tmp/pcc-state`.

### Pendiente (por orden)
1. Supabase ✅ configurado. Cloudflare: `wrangler login` + `wrangler secret put SUPABASE_SECRET_KEY` + deploy (solo cuando lo autorices).
2. **Fase 2**: agente .NET 10 (requiere instalar el SDK de .NET 10).
4. Fase 4: PWA (React + Vite, Workers Static Assets).
5. Aplazado a propósito: MFA obligatorio (`aal2`) para SHUTDOWN/RESTART, tablas `schedules` y `notification_settings`, histórico de métricas en el DO, Wake-on-LAN y entornos staging/producción en `wrangler.jsonc`.
