# PC CONTROL
*Your PC. Your Control. Anywhere.*

Control remoto de PCs con Windows 11 desde el móvil: Supabase (identidad y datos) + Cloudflare Workers / Durable Objects (conexiones en tiempo real) + un agente .NET que solo abre conexiones salientes.

- Arquitectura y protocolo: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Estado: [PROGRESS.md](PROGRESS.md)

```
apps/api/            Worker + Durable Object DeviceHub
packages/protocol/   Protocolo v1 compartido (tipos y validación)
supabase/migrations/ Esquema SQL con RLS
agent/               (fase 2) servicio .NET 10
apps/web/            (fase 4) PWA
```

## Usar PC CONTROL

1. Abre https://pc-control-api.ekaitzmartinezm.workers.dev en el móvil, crea tu cuenta y confirma el correo. En el navegador: *Añadir a pantalla de inicio*.
2. Descarga `PCControl.Agent.exe` (GitHub → Releases) en el PC con Windows 11.
3. En la app: **Añadir** → **Generar código**, y en una terminal **como administrador**, en la carpeta del exe:
   ```powershell
   .\PCControl.Agent.exe install
   .\PCControl.Agent.exe pair ABCD-2345 --api https://pc-control-api.ekaitzmartinezm.workers.dev
   ```
4. El PC aparece en la app. Desinstalar: `& "C:\Program Files\PCControl\PCControl.Agent.exe" uninstall`.

El exe no está firmado (no hay certificado de firma de código): Windows SmartScreen mostrará un aviso.

## Desarrollo

```powershell
npm install
npm run check        # tsc + tests + bundle del Worker
cd apps/api; npx wrangler dev --persist-to C:/tmp/pcc-state
```

## Configuración (lo que tienes que hacer tú)

### 1. Supabase
1. Crea un proyecto en https://supabase.com/dashboard.
2. **SQL Editor** → pega y ejecuta `supabase/migrations/20261130000000_initial_schema.sql`.
3. **Authentication → Sign In / Providers → Email**: activa *Confirm email*.
4. **Project Settings → JWT Keys**: comprueba que usa claves de firma **asimétricas** (ECC/RSA). El Worker verifica los tokens con el JWKS; si el proyecto sigue con el secreto HS256 heredado, pulsa *Migrate* o *Rotate*.
5. Necesito de ti: la **Project URL** (`https://xxxx.supabase.co`). La **secret key** (`sb_secret_…`) no me la pegues en el chat: la guardas tú en el paso 2.3.

### 2. Cloudflare
1. `cd apps/api; npx wrangler login`
2. Pon tu Project URL en `apps/api/wrangler.jsonc` → `vars.SUPABASE_URL`.
3. `npx wrangler secret put SUPABASE_SECRET_KEY` (pega la secret key cuando te la pida).
4. En local: copia `apps/api/.dev.vars.example` como `.dev.vars` y pon la clave allí (está en `.gitignore`).
5. `npx wrangler deploy`: solo cuando lo decidas. El CI no despliega.

### 3. .NET (para la fase 2)
Instala el SDK de .NET 10: `winget install Microsoft.DotNet.SDK.10`
