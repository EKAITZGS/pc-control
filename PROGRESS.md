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
| Flujo completo con Supabase real (vincular → conectar → orden) | ⏳ necesita credenciales |
| RLS con dos usuarios reales | ⏳ necesita proyecto Supabase |
| Apagar / reiniciar / suspender | ⏳ necesita agente + PC físico |

### Errores encontrados
- `connect` es un nombre reservado en `DurableObject` → renombrado a `acceptAgent`.
- `wrangler dev` falla con `SQLITE_CANTOPEN` en rutas de Windows muy largas → usar `npx wrangler dev --persist-to C:/tmp/pcc-state`.

### Pendiente (por orden)
1. **Tú**: configurar Supabase y Cloudflare (ver README → Configuración).
2. Prueba de integración real: dos usuarios, RLS y vinculación de extremo a extremo con un agente de prueba en Node.
3. **Fase 2**: agente .NET 10 (requiere instalar el SDK de .NET 10).
4. Fase 4: PWA (React + Vite, Workers Static Assets).
5. Aplazado a propósito: MFA obligatorio (`aal2`) para SHUTDOWN/RESTART, tablas `schedules` y `notification_settings`, histórico de métricas en el DO, Wake-on-LAN y entornos staging/producción en `wrangler.jsonc`.
