# PC CONTROL
*Your PC. Your Control. Anywhere.*

Control remoto de PCs con Windows 10/11 o Linux (Ubuntu, Zorin, Mint, Debian, Fedora…) desde el móvil: Supabase (identidad y datos) + Cloudflare Workers / Durable Objects (conexiones en tiempo real) + un agente .NET que solo abre conexiones salientes.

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
3. En la app: **Añadir** → **Generar código**. En el PC, **doble clic** en el exe, acepta el permiso de administrador y escribe el código. Se instala como servicio; para actualizar, doble clic en el exe nuevo.
4. El PC aparece en la app. Desinstalar: primero **Desvincular** en la app (menú del ordenador); después, en un terminal de administrador: `& "C:\Program Files\PCControl\PCControl.Agent.exe" uninstall`.

Para usar otra API (desarrollo): `.\PCControl.Agent.exe setup --api http://localhost:8787`.

El exe no está firmado (no hay certificado de firma de código): Windows SmartScreen mostrará un aviso.

### Linux

En un terminal del PC: `curl -fsSL https://github.com/EKAITZGS/pc-control/releases/latest/download/install-linux.sh | sudo sh` (descarga `PCControl.Agent-linux-x64`, lo instala en `/opt/pccontrol` como servicio systemd `pccontrol-agent` y pide el código o muestra el QR). Instala ffmpeg si falta. Desinstalar: **Desvincular** en la app y luego `sudo /opt/pccontrol/PCControl.Agent uninstall`.

- Igual que en Windows: métricas, apps abiertas, accesos del menú, abrir enlaces, captura y vídeo en directo (ffmpeg), bloqueo (logind), filtro web (políticas de Chrome, Edge, Brave, Chromium y Firefox en `/etc`), juegos (Steam, Heroic, Lutris…), apagar/reiniciar/suspender y actualizaciones automáticas.
- Protección mientras está vinculado: `RefuseManualStop` + `Restart=always`, unidad y binario inmutables (`chattr +i`) y un temporizador `pccontrol-watchdog` que lo vuelve a activar cada minuto. Un usuario con sudo puede quitarlo (es su PC); queda la alerta «Posible manipulación». Para que un niño o alumno no pueda, su cuenta no debe tener sudo.
- **Pantalla y apps necesitan una sesión X11.** El instalador desactiva Wayland en GDM (Ubuntu/Zorin con GNOME) si hay sesión Xorg; Ubuntu 25.10 o posterior ya no trae X11, así que ahí la captura, el vídeo y la lista de apps no funcionan (el resto sí).

## Desarrollo

```powershell
npm install
npm run check        # tsc + tests + bundle del Worker
cd apps/api; npx wrangler dev --persist-to C:/tmp/pcc-state
```

## Muchos ordenadores (centros)

- **Límite de PCs:** cada cuenta empieza con 3. Para subir el de una cuenta, en el editor SQL de Supabase:

```sql
update public.user_subscriptions set max_devices = 500
where user_id = (select id from auth.users where email = 'CORREO_DE_LA_CUENTA');
```

- **Grupos (aulas):** pestaña «Grupos». Órdenes y ajustes comunes; un PC que entra toma los ajustes del grupo.
- **Código del aula:** dentro de un grupo, un código para hasta 100 PCs, válido 8 horas y anulable. Los PCs entran en el grupo con sus ajustes.
- **Cuenta de centro:** se solicita en Perfil y la acepta o rechaza el propietario (pestaña Alertas, con aviso en su móvil), que fija el límite de ordenadores. El propietario se da de alta una vez en SQL: `insert into public.app_admins select id from auth.users where email = 'CORREO';`
- **Agente protegido en los PCs del centro:** corre como servicio de Windows (SYSTEM) desde `Program Files`. Mientras el PC está vinculado, solo SYSTEM puede pararlo, desactivarlo o cambiar sus permisos; ni una cuenta estándar ni un administrador pueden con `sc`, Servicios o el desinstalador. Una tarea programada de SYSTEM lo vuelve a activar y arrancar cada minuto, y el propio agente vuelve a crear esa tarea si la borran. Cada minuto borra también cualquier regla del firewall que le bloquee la salida (la forma rápida de dejarlo mudo) y se repone el permiso para conectarse. Para quitarlo: Desvincular en la app (el agente devuelve el control a los administradores, aunque el PC estuviera apagado al desvincularlo) y luego `uninstall`. **Un administrador decidido puede pararlo igualmente** (es su PC); por eso, si el agente vuelve tras estar parado 3 min o sin conexión 10 min con el PC encendido (el reposo y los apagados no cuentan), el dueño recibe la alerta «Posible manipulación».
- **QR:** la invitación de profesor muestra un QR con un enlace que abre la app con el código ya escrito; el código del aula muestra un QR con el código en texto.
- **Profesores:** el centro aprobado crea una invitación en Perfil (un solo uso, 48 h); el profesor la escribe en su Perfil con una cuenta sin ordenadores. Ve los PCs, las aulas y las alertas, envía órdenes y cambia ajustes; no vincula, desvincula ni gestiona grupos.
- **Reposo:** desde el agente 0.13.0 el PC solo envía métricas mientras alguien lo tiene abierto, y actividad solo si tiene registro, horarios o aviso de noche.
- **Orden de actualización:** 1) migraciones `20261202000000_groups.sql` , `20261202100000_group_pairing.sql`, `20261202200000_teachers.sql` y `20261202300000_center_requests.sql` (en `supabase/migrations`), 2) `npm run deploy`, 3) agente 0.13.0 en cada PC. Un agente 0.13.0 contra el servidor antiguo no enviaría métricas.
