import { Fragment, useCallback, useEffect, useState, type FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { api, supabase, type Command, type Device, type Status } from "./api";

const OP_LABEL: Record<string, string> = {
  SHUTDOWN: "Apagar", RESTART: "Reiniciar", SLEEP: "Suspender", GET_STATUS: "Estado", GET_METRICS: "Métricas", GET_SYSTEM_INFO: "Info",
};
const STATUS_LABEL: Record<string, string> = {
  PENDING: "Pendiente", SENT: "Enviada", RECEIVED: "Recibida", EXECUTING: "Ejecutando", COMPLETED: "Completada", FAILED: "Fallida", EXPIRED: "Caducada",
};
const ERROR_LABEL: Record<string, string> = {
  DEVICE_OFFLINE: "el ordenador no está conectado", TIMEOUT: "el ordenador no respondió a tiempo", RATE_LIMITED: "demasiadas peticiones, espera un minuto",
  DEVICE_LIMIT: "has llegado al límite de ordenadores de tu plan", SLEEP_NOT_SUPPORTED: "este equipo no admite suspensión",
};

const gb = (b: number | null) => (b == null ? "—" : `${(b / 1024 ** 3).toFixed(1)} GB`);
const ago = (iso: string | null) => {
  if (!iso) return "nunca";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return s < 60 ? "hace un momento" : s < 3600 ? `hace ${Math.floor(s / 60)} min` : s < 86400 ? `hace ${Math.floor(s / 3600)} h` : new Date(iso).toLocaleString();
};
const errText = (e: string | null) => (e ? ERROR_LABEL[e] ?? e : "");

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [recovery, setRecovery] = useState(false);
  const online = useOnline();

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === "PASSWORD_RECOVERY") setRecovery(true);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  return (
    <>
      {!online && <div className="banner">Sin conexión a Internet. Los datos pueden no estar actualizados.</div>}
      {session === undefined ? <div className="center muted">Cargando…</div>
        : recovery && session ? <NewPassword onDone={() => setRecovery(false)} />
        : session ? <Home session={session} /> : <Auth />}
    </>
  );
}

function useOnline() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    addEventListener("online", on); addEventListener("offline", off);
    return () => { removeEventListener("online", on); removeEventListener("offline", off); };
  }, []);
  return online;
}

// ---------------------------------------------------------------- auth
function Auth() {
  const [mode, setMode] = useState<"in" | "up" | "reset">("in");
  const [email, setEmail] = useState(""), [password, setPassword] = useState("");
  const [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setMsg("");
    const redirect = location.origin;
    const { error } = mode === "in" ? await supabase.auth.signInWithPassword({ email, password })
      : mode === "up" ? await supabase.auth.signUp({ email, password, options: { emailRedirectTo: redirect } })
      : await supabase.auth.resetPasswordForEmail(email, { redirectTo: redirect });
    setBusy(false);
    if (error) return setMsg(error.message);
    if (mode === "up") setMsg("Te hemos enviado un correo para confirmar tu cuenta.");
    if (mode === "reset") setMsg("Si la cuenta existe, recibirás un correo para cambiar la contraseña.");
  }

  return (
    <main className="auth">
      <h1 className="brand">PC CONTROL</h1>
      <p className="muted">Your PC. Your Control. Anywhere.</p>
      <form className="card" onSubmit={submit}>
        <h2>{mode === "in" ? "Iniciar sesión" : mode === "up" ? "Crear cuenta" : "Recuperar contraseña"}</h2>
        <label>Correo<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        {mode !== "reset" && <label>Contraseña<input type="password" required minLength={8}
          autoComplete={mode === "in" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} /></label>}
        <button className="primary" disabled={busy}>{busy ? "…" : mode === "in" ? "Entrar" : mode === "up" ? "Registrarme" : "Enviar correo"}</button>
        {msg && <p className="note" role="status">{msg}</p>}
        <div className="row links">
          {mode !== "in" && <button type="button" className="link" onClick={() => setMode("in")}>Ya tengo cuenta</button>}
          {mode !== "up" && <button type="button" className="link" onClick={() => setMode("up")}>Crear cuenta</button>}
          {mode !== "reset" && <button type="button" className="link" onClick={() => setMode("reset")}>¿Olvidaste la contraseña?</button>}
        </div>
      </form>
    </main>
  );
}

function NewPassword({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState(""), [msg, setMsg] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    const { error } = await supabase.auth.updateUser({ password });
    error ? setMsg(error.message) : onDone();
  }
  return (
    <main className="auth">
      <form className="card" onSubmit={submit}>
        <h2>Nueva contraseña</h2>
        <label>Contraseña<input type="password" required minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <button className="primary">Guardar</button>
        {msg && <p className="note">{msg}</p>}
      </form>
    </main>
  );
}

// ---------------------------------------------------------------- home
type Tab = "home" | "add" | "profile";

function Home({ session }: { session: Session }) {
  const [tab, setTab] = useState<Tab>("home");
  const [devices, setDevices] = useState<Device[]>([]);
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [commands, setCommands] = useState<Command[]>([]);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [d, s, c] = await Promise.all([
      supabase.from("devices").select("id,name,os_version,created_at").is("revoked_at", null).order("created_at"),
      supabase.from("device_status").select("*"),
      supabase.from("commands").select("id,device_id,operation,status,created_at,finished_at,error,result").order("created_at", { ascending: false }).limit(30),
    ]);
    setDevices(d.data ?? []);
    setStatus(Object.fromEntries((s.data ?? []).map((x: Status) => [x.device_id, x])));
    setCommands(c.data ?? []);
  }, []);

  useEffect(() => {
    load();
    // Realtime (RLS applies): any change to my orders or my PCs' status refreshes the view.
    const ch = supabase.channel("me")
      .on("postgres_changes", { event: "*", schema: "public", table: "commands" }, load)
      .on("postgres_changes", { event: "*", schema: "public", table: "device_status" }, load)
      .subscribe();
    const t = setInterval(load, 30_000); // relative times + fallback if realtime drops
    return () => { supabase.removeChannel(ch); clearInterval(t); };
  }, [load]);

  const onlineCount = devices.filter((d) => status[d.id]?.online).length;
  const name = (session.user.email ?? "").split("@")[0];

  return (
    <div className="shell">
      <nav className="nav">
        <span className="brand small">PC CONTROL</span>
        {([["home", "Ordenadores"], ["add", "Añadir"], ["profile", "Perfil"]] as [Tab, string][]).map(([t, label]) => (
          <button key={t} className={tab === t ? "active" : ""} onClick={() => setTab(t)} aria-current={tab === t ? "page" : undefined}>
            <Icon name={t} /><span>{label}</span>
          </button>
        ))}
      </nav>
      <main className="content">
        {tab === "home" && (
          <>
            <h1>Hola, {name}</h1>
            <div className="stats">
              <Stat label="Ordenadores" value={devices.length} />
              <Stat label="Conectados" value={onlineCount} accent />
              <Stat label="Desconectados" value={devices.length - onlineCount} />
            </div>
            {devices.length === 0 && (
              <div className="card empty">
                <p>Todavía no has vinculado ningún ordenador.</p>
                <button className="primary" onClick={() => setTab("add")}>Añadir ordenador</button>
              </div>
            )}
            {devices.map((d) => (
              <DeviceCard key={d.id} device={d} status={status[d.id]} open={open === d.id}
                commands={commands.filter((c) => c.device_id === d.id)}
                onToggle={() => setOpen(open === d.id ? null : d.id)} onChanged={load} />
            ))}
            {commands.length > 0 && (
              <section>
                <h2>Últimas operaciones</h2>
                <ul className="history card">
                  {commands.slice(0, 8).map((c) => (
                    <li key={c.id}><span>{OP_LABEL[c.operation]} · {devices.find((d) => d.id === c.device_id)?.name ?? "—"}</span>
                      <span className={`pill ${c.status}`}>{STATUS_LABEL[c.status]}</span></li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
        {tab === "add" && <AddDevice devices={devices} onBack={() => setTab("home")} />}
        {tab === "profile" && (
          <>
            <h1>Perfil</h1>
            <div className="card">
              <p className="muted">Sesión iniciada como</p>
              <p>{session.user.email}</p>
              <button className="ghost" onClick={() => supabase.auth.signOut()}>Cerrar sesión</button>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function Stat({ label, value, accent }: { label: string; value: number; accent?: boolean }) {
  return <div className="card stat"><span className={accent ? "big accent" : "big"}>{value}</span><span className="muted">{label}</span></div>;
}

function DeviceCard({ device, status, commands, open, onToggle, onChanged }: {
  device: Device; status?: Status; commands: Command[]; open: boolean; onToggle: () => void; onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const on = !!status?.online;
  const ram = status?.ram_total_bytes ? Math.round((status.ram_used_bytes! / status.ram_total_bytes) * 100) : null;
  const latest = commands[0];

  async function run(operation: string) {
    const dangerous = operation === "SHUTDOWN" || operation === "RESTART";
    if (dangerous && !confirm(`¿Seguro que quieres ${OP_LABEL[operation].toLowerCase()} "${device.name}"? Los programas abiertos pueden perder datos sin guardar.`)) return;
    setBusy(operation); setMsg("");
    try {
      const c = await api<Command>(`/api/devices/${device.id}/commands`, {
        method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({ operation, confirm: dangerous }),
      });
      if (c.status === "FAILED") setMsg(`No se pudo: ${errText(c.error)}`);
    } catch (e) { setMsg(`Error: ${errText((e as Error).message)}`); }
    setBusy(null); onChanged();
  }

  async function unlink() {
    if (!confirm(`¿Desvincular "${device.name}"? El agente perderá el acceso y habrá que vincularlo de nuevo.`)) return;
    try { await api(`/api/devices/${device.id}`, { method: "DELETE" }); onChanged(); } catch (e) { setMsg(`Error: ${(e as Error).message}`); }
  }

  return (
    <article className="card device">
      <button className="device-head" onClick={onToggle} aria-expanded={open}>
        <span className={`dot ${on ? "on" : ""}`} aria-hidden />
        <span className="grow">
          <strong>{device.name}</strong>
          <span className="muted small">{on ? "Conectado" : `Desconectado · ${ago(status?.last_seen_at ?? null)}`}</span>
        </span>
        <span className="metrics small">
          <span>CPU {status?.cpu_percent != null ? `${Math.round(status.cpu_percent)}%` : "—"}</span>
          <span>RAM {ram != null ? `${ram}%` : "—"}</span>
        </span>
      </button>
      <div className="actions">
        <button disabled={!on || !!busy} onClick={() => run("SHUTDOWN")}>{busy === "SHUTDOWN" ? "…" : "Apagar"}</button>
        <button disabled={!on || !!busy} onClick={() => run("RESTART")}>{busy === "RESTART" ? "…" : "Reiniciar"}</button>
        <button disabled={!on || !!busy} onClick={() => run("SLEEP")}>{busy === "SLEEP" ? "…" : "Suspender"}</button>
        <button disabled={!on || !!busy} onClick={() => run("GET_STATUS")}>{busy === "GET_STATUS" ? "…" : "Actualizar"}</button>
      </div>
      {msg && <p className="note">{msg}</p>}
      {latest && !msg && (
        <p className="muted small">Última: {OP_LABEL[latest.operation]} — <span className={`pill ${latest.status}`}>{STATUS_LABEL[latest.status]}</span>
          {latest.error ? ` (${errText(latest.error)})` : ""}</p>
      )}
      {open && (
        <div className="detail">
          <dl>
            <dt>Sistema</dt><dd>{(status?.system_info?.os as string) ?? device.os_version ?? "—"}</dd>
            <dt>Procesador</dt><dd>{(status?.system_info?.cpu_model as string) ?? "—"}</dd>
            <dt>RAM</dt><dd>{gb(status?.ram_used_bytes ?? null)} / {gb(status?.ram_total_bytes ?? null)}</dd>
            <dt>Temperatura</dt><dd>{status?.temperature_c != null ? `${status.temperature_c} °C` : "Sensor no disponible"}</dd>
            <dt>Encendido desde</dt><dd>{status?.uptime_seconds != null && on ? `${Math.floor(status.uptime_seconds / 3600)} h ${Math.floor((status.uptime_seconds % 3600) / 60)} min` : "—"}</dd>
            {status?.disks?.map((d) => <Fragment key={d.name}><dt>Disco {d.name}</dt><dd>{gb(d.free_bytes)} libres de {gb(d.total_bytes)}</dd></Fragment>)}
            <dt>Actualizado</dt><dd>{ago(status?.last_seen_at ?? null)}</dd>
          </dl>
          <p className="muted small">Encender a distancia (Wake-on-LAN) llegará en una próxima versión; depende de la BIOS y la tarjeta de red del equipo.</p>
          <h3>Historial</h3>
          <ul className="history">
            {commands.length === 0 && <li className="muted">Sin operaciones todavía.</li>}
            {commands.slice(0, 10).map((c) => (
              <li key={c.id}><span>{OP_LABEL[c.operation]} <span className="muted small">{ago(c.created_at)}</span></span>
                <span className={`pill ${c.status}`}>{STATUS_LABEL[c.status]}</span></li>
            ))}
          </ul>
          <button className="danger" onClick={unlink}>Desvincular</button>
        </div>
      )}
    </article>
  );
}

function AddDevice({ devices, onBack }: { devices: Device[]; onBack: () => void }) {
  const [code, setCode] = useState<{ code: string; expires_at: string } | null>(null);
  const [err, setErr] = useState(""), [left, setLeft] = useState(0);
  const [initialCount] = useState(devices.length);

  useEffect(() => {
    if (!code) return;
    const t = setInterval(() => setLeft(Math.max(0, Math.round((Date.parse(code.expires_at) - Date.now()) / 1000))), 1000);
    return () => clearInterval(t);
  }, [code]);

  async function generate() {
    setErr("");
    try { const c = await api<{ code: string; expires_at: string }>("/api/pairing-codes", { method: "POST" }); setCode(c); setLeft(600); }
    catch (e) { setErr(errText((e as Error).message)); }
  }

  const pretty = code ? `${code.code.slice(0, 4)}-${code.code.slice(4)}` : "";
  const paired = code && devices.length > initialCount;

  return (
    <>
      <h1>Añadir ordenador</h1>
      <ol className="card steps">
        <li>Descarga <strong>PCControl.Agent.exe</strong> en el ordenador con Windows 11.</li>
        <li>Abre una terminal <strong>como administrador</strong> en la carpeta de descarga.</li>
        <li>Genera un código y ejecuta los comandos que aparecen abajo.</li>
      </ol>
      {!code || left === 0 ? (
        <div className="card">
          {code && <p className="note">El código ha caducado. Genera otro.</p>}
          <button className="primary" onClick={generate}>Generar código</button>
          {err && <p className="note">{err}</p>}
        </div>
      ) : paired ? (
        <div className="card"><p className="accent">✓ Ordenador vinculado.</p><button className="primary" onClick={onBack}>Ver mis ordenadores</button></div>
      ) : (
        <div className="card">
          <p className="muted">Tu código (caduca en {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")})</p>
          <p className="code">{pretty}</p>
          <pre>{`.\\PCControl.Agent.exe install\n.\\PCControl.Agent.exe pair ${pretty} --api ${location.origin}`}</pre>
          <p className="muted small">Esperando a que el ordenador se vincule…</p>
        </div>
      )}
    </>
  );
}

function Icon({ name }: { name: Tab }) {
  const d = name === "home" ? "M4 5h16v10H4zM8 19h8M12 15v4" : name === "add" ? "M12 5v14M5 12h14" : "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20a8 8 0 0 1 16 0";
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;
}
