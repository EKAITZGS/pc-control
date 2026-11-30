# PC CONTROL — Arquitectura

## Componentes

```
 Móvil / navegador (PWA)                    Windows 11 (servicio .NET)
   │  Supabase Auth (JWT)                      │  WebSocket SALIENTE (wss)
   │  lectura directa con RLS ──► Supabase     │  handshake firmado ECDSA P-256
   │                                ▲          ▼
   └── HTTPS (JWT) ──► Cloudflare Worker ──► Durable Object DeviceHub (1 por dispositivo)
                           │  clave secreta Supabase (solo en el Worker)
                           └──► PostgREST / RPC
```

| Pieza | Responsabilidad |
|---|---|
| **Supabase** | Fuente de verdad: usuarios, dispositivos, credenciales, órdenes, historial. RLS en todas las tablas. Realtime para que la app vea los cambios de estado de las órdenes. |
| **Worker** (`apps/api`) | API HTTP: verifica JWT de usuario (JWKS), comprueba propiedad, crea órdenes, vinculación, rate limiting. |
| **Durable Object `DeviceHub`** | Un objeto por `device_id` (`idFromName`). Mantiene el WebSocket del agente con la *Hibernation API* (un socket inactivo no consume CPU ni facturación de duración), anti-replay de handshakes, expiración de órdenes con alarmas. |
| **Agente** (`agent/`, fase 2) | Servicio de Windows .NET 10. Solo conexiones salientes. Lista blanca de operaciones. |

### Por qué estas decisiones

- **Durable Objects + Hibernation**: un Worker normal no puede mantener un WebSocket de larga duración ni compartir estado entre peticiones. El DO sí, y con `ctx.acceptWebSocket()` el objeto se hiberna entre mensajes. Que el DO se reinicie (por despliegues, por ejemplo) desconecta el socket: el agente debe reconectar siempre con backoff.
- **Heartbeat sin despertar el DO**: el agente envía la cadena exacta `{"type":"HEARTBEAT"}` y el runtime responde `{"type":"HEARTBEAT_ACK"}` con `setWebSocketAutoResponse`, sin ejecutar código. Si no hay ACK en 2 intervalos, el agente reconecta.
- **Sin D1**: Supabase es la única base de datos persistente (como exige el requisito). El DO solo guarda nonces de handshake (efímeros).
- **Ni Queues ni Pages por ahora**: no aportan nada al MVP. La PWA se servirá con Workers Static Assets desde el mismo Worker (fase 4).
- **Lecturas directas a Supabase, escrituras por el Worker**: la app lee `devices`, `device_status` y `commands` con su JWT (RLS). Toda escritura con efectos (órdenes, vinculación, desvinculación) pasa por el Worker, que usa la clave secreta. Esa clave nunca llega al frontend ni al agente.
- **`command_results` fusionada en `commands`**: es una relación 1:1. Una columna `result jsonb` evita un JOIN y una tabla.
- **Tablas aplazadas** (`schedules`, `notification_settings`): se crean en su fase (6) para no tener esquema sin código.
- **Monorepo reducido**: `packages/protocol` reúne tipos y validación (las carpetas `shared`/`validation` no tendrían contenido propio). El DO vive dentro de `apps/api` porque tiene que estar en el mismo script del Worker.

## Identidad del agente

1. El agente genera un par **ECDSA P-256** (soportado de forma nativa por .NET y WebCrypto; Ed25519 no está en la BCL de .NET). La clave privada se guarda cifrada con DPAPI (ámbito máquina) en `%ProgramData%`.
2. **Vinculación**: el usuario pide un código (`POST /api/pairing-codes`): 8 caracteres, 40 bits, 10 minutos, un solo uso, guardado como SHA-256. Un hash lento (Argon2) no aporta nada con códigos aleatorios de vida corta y rate limit. El agente envía `POST /api/agent/pair {code, public_key}`. El RPC `pair_device` consume el código, comprueba el límite del plan y crea el dispositivo y la credencial en **una sola transacción**.
3. **Conexión**: `GET /api/agent/connect` (WebSocket) con las cabeceras `X-Device-Id`, `X-Timestamp` (ms), `X-Nonce` y `X-Signature` = firma P1363 en base64 de
   `PCCONTROL-AUTH-v1\n{device_id}\n{timestamp}\n{nonce}`.
   El Worker verifica la firma con la credencial activa (no revocada) y una ventana de ±60 s. El DO rechaza nonces repetidos. El `device_id` por sí solo nunca autentica.
4. **Revocación**: `DELETE /api/devices/:id` → RPC `unlink_device` (revoca el dispositivo y sus credenciales) y el DO cierra el socket.

## Protocolo v1

Sobre `wss`. Cada mensaje es JSON:

```json
{ "message_id": "uuid", "protocol_version": 1, "device_id": "uuid",
  "command_id": "uuid|null", "timestamp": "ISO-8601", "type": "…", "payload": {} }
```

La autenticación se hace una vez, en el handshake (TLS + firma). No se firma cada mensaje: el canal ya está autenticado y cifrado.

| Dirección | Tipo | Payload |
|---|---|---|
| Servidor → agente | `COMMAND_REQUEST` | `{operation, expires_at}` |
| Agente → servidor | `COMMAND_RECEIVED` / `COMMAND_EXECUTING` | `{}` |
| Agente → servidor | `COMMAND_COMPLETED` | `{result}` |
| Agente → servidor | `COMMAND_FAILED` | `{error}` |
| Agente → servidor | `STATUS_UPDATE` / `METRICS_UPDATE` | ver `packages/protocol` |
| Agente ↔ runtime | `HEARTBEAT` / `HEARTBEAT_ACK` | cadena exacta, sin campos |

`DEVICE_CONNECTED` y `DEVICE_DISCONNECTED` son eventos del servidor: el DO actualiza `device_status.online`/`last_seen_at` cuando se abre o se cierra el socket (no se escriben en `activity_logs` para no generar una fila por reconexión). El agente no los envía.

Reglas:
- Operaciones permitidas (lista blanca): `SHUTDOWN`, `RESTART`, `SLEEP`, `GET_STATUS`, `GET_METRICS`, `GET_SYSTEM_INFO`. No hay ejecución de comandos arbitrarios.
- `SHUTDOWN` y `RESTART` exigen `confirm: true` en la petición HTTP.
- Cada orden caduca a los 60 s. El agente **descarta** cualquier `COMMAND_REQUEST` caducado y cualquier `command_id` ya visto (idempotencia).
- Si el dispositivo no está conectado, la orden pasa a `FAILED` (`DEVICE_OFFLINE`) al instante: **no se encola** ni se ejecuta al reconectar.
- Estados: `PENDING → SENT → RECEIVED → EXECUTING → COMPLETED | FAILED`, o `EXPIRED`. Las transiciones solo avanzan (el filtro en base de datos impide retroceder) y solo el socket del propio dispositivo puede actualizar sus órdenes.
- Las peticiones HTTP admiten la cabecera `Idempotency-Key`: si se repite, se devuelve la orden ya existente sin reenviarla.
- `COMPLETED` en `SHUTDOWN`/`RESTART`/`SLEEP` significa «Windows aceptó la operación». El agente lo comunica antes de que se apague la máquina.

## Encendido (fase 7)

Wake-on-LAN no puede salir de Internet hacia un PC apagado sin un equipo encendido en su LAN. Diseño: un **gateway** (otro agente siempre encendido en la misma red, por ejemplo una Raspberry Pi u otro PC) recibe `WAKE {mac}` y emite el *magic packet* dentro de la red. La UI debe avisar de que el encendido desde S5 depende de la BIOS y la tarjeta de red.

## Métricas (fase 5)

`device_status` guarda solo la **última** lectura (una fila por dispositivo). El histórico reciente (24 h, una muestra por minuto) se guardará en el almacenamiento SQLite del DO, que se purga solo, de modo que PostgreSQL no crece con cada lectura. Un valor `null` significa «no disponible», no cero.
