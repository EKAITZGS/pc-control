import { useState, type FormEvent, type ReactNode } from "react";
import { Activity, CalendarClock, MonitorPlay, ShieldCheck } from "lucide-react";
import { supabase, TERMS, type OrgKind } from "./api";
import { Header, Logo } from "./ui";

type Mode = "welcome" | "in" | "up" | "reset";
const desktop = () => typeof window !== "undefined" && window.matchMedia("(min-width: 960px)").matches;

/** Google's "G" mark (their brand guidelines ask for the official colours on sign-in buttons). */
function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.2l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.7 6c4.5-4.2 6.9-10.3 6.9-17.7z" />
      <path fill="#FBBC05" d="M10.6 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.2.8-4.7l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.8l7.9-6.1z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.1 1.4-4.9 2.3-8.2 2.3-6.2 0-11.5-4.2-13.4-9.8l-7.9 6.1C6.6 42.6 14.6 48 24 48z" />
    </svg>
  );
}

function Waves() {
  return (
    <div className="waves" aria-hidden>
      <svg viewBox="0 0 400 220" preserveAspectRatio="none">
        {Array.from({ length: 14 }, (_, i) => (
          <path key={i} d={`M0 ${120 + i * 3} C 90 ${40 + i * 7}, 170 ${200 - i * 4}, 260 ${110 + i * 2} S 380 ${60 + i * 6}, 400 ${90 + i * 4}`}
            fill="none" stroke="var(--green)" strokeOpacity={0.08 + i * 0.03} strokeWidth="1" />
        ))}
      </svg>
    </div>
  );
}

/** What the app really does today; nothing here is a promise of something unbuilt. */
const FEATURES = [
  { icon: MonitorPlay, text: "Ve la pantalla de tus PCs en directo" },
  { icon: Activity, text: "CPU, memoria, temperatura y discos al momento" },
  { icon: CalendarClock, text: "Apaga, reinicia o suspende, ahora o programado" },
  { icon: ShieldCheck, text: "Control para empresas, centros educativos y familias" },
];

/** Computer: brand panel on the left, form on the right. Phone: only the form. */
function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="auth-shell">
      <aside className="auth-hero">
        <Logo size={20} />
        <div className="auth-hero-copy">
          <h1>Tus ordenadores, bajo control desde cualquier lugar.</h1>
          <p className="muted">Your PC. Your Control. Anywhere.</p>
          <ul className="auth-features">
            {FEATURES.map((f) => <li key={f.text}><span className="tool-icon accent"><f.icon size={18} aria-hidden /></span>{f.text}</li>)}
          </ul>
        </div>
        <small className="muted">Agente para Windows 11 · Funciona en el móvil y en el navegador · <a href="/privacidad.html">Privacidad</a></small>
        <Waves />
      </aside>
      <div className="auth-main">{children}</div>
    </div>
  );
}

export function Auth() {
  // On a computer there is room for the form right away; the phone keeps its welcome screen.
  const [mode, setMode] = useState<Mode>(() => (desktop() ? "in" : "welcome"));
  if (mode === "welcome") {
    return (
      <main className="welcome">
        <Waves />
        <div className="welcome-brand">
          <Logo size={34} />
          <p>Your PC. Your Control. Anywhere.</p>
        </div>
        <div className="welcome-actions">
          <button className="btn primary" onClick={() => setMode("in")}>Iniciar sesión</button>
          <button className="btn" onClick={() => setMode("up")}>Crear cuenta</button>
        </div>
      </main>
    );
  }
  return <AuthShell><AuthForm mode={mode} setMode={setMode} /></AuthShell>;
}

function AuthForm({ mode, setMode }: { mode: Exclude<Mode, "welcome">; setMode: (m: Mode) => void }) {
  const [email, setEmail] = useState(""), [password, setPassword] = useState(""), [name, setName] = useState("");
  const [kind, setKind] = useState<"personal" | OrgKind>("personal"), [org, setOrg] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null);
    const redirect = location.origin;
    // The organization is only a wish until the platform owner approves it; the app sends the request on first sign-in.
    const wish = kind === "personal" ? {} : { requested_kind: kind, org_name: org.trim() };
    const { error } = mode === "in" ? await supabase.auth.signInWithPassword({ email, password })
      : mode === "up" ? await supabase.auth.signUp({ email, password, options: { emailRedirectTo: redirect, data: { display_name: name.trim() || undefined, ...wish } } })
      : await supabase.auth.resetPasswordForEmail(email, { redirectTo: redirect });
    setBusy(false);
    if (error) return setMsg({ ok: false, text: error.message === "Invalid login credentials" ? "Correo o contraseña incorrectos" : error.message });
    if (mode === "up") setMsg({ ok: true, text: kind === "personal" ? "Te hemos enviado un correo para confirmar tu cuenta."
      : `Te hemos enviado un correo para confirmar tu cuenta. Al entrar, tu solicitud de ${TERMS[kind].org.toLowerCase()} llegará al administrador; mientras, la cuenta funciona como personal.` });
    if (mode === "reset") setMsg({ ok: true, text: "Si la cuenta existe, recibirás un correo para cambiar la contraseña." });
  }

  // Google sign-in goes through Supabase and comes back here with a session. Same account rules as email accounts.
  async function google() {
    setBusy(true); setMsg(null);
    const { error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin } });
    if (error) { setBusy(false); setMsg({ ok: false, text: error.message }); }
  }

  const title = mode === "in" ? "Iniciar sesión" : mode === "up" ? "Crear cuenta" : "Recuperar contraseña";
  const sub = mode === "in" ? "Entra para ver y controlar tus equipos." : mode === "up" ? "Gratis. Después vinculas tus PCs con un código o un QR." : "Te enviaremos un enlace para elegir otra contraseña.";
  return (
    <main className="auth">
      <Header title={title} sub={sub} right={<button className="link auth-back" onClick={() => setMode(desktop() ? "in" : "welcome")}>Volver</button>} />
      <form className="auth-form" onSubmit={submit}>
        {mode === "up" && <>
          <span className="field-label">Tipo de cuenta</span>
          <div className="segmented account-kind" role="group" aria-label="Tipo de cuenta">
            {(["personal", "company", "center"] as const).map((k) => (
              <button type="button" key={k} aria-pressed={kind === k} className={kind === k ? "active" : ""} onClick={() => setKind(k)}>{k === "personal" ? "Personal" : TERMS[k].org}</button>
            ))}
          </div>
          <p className="muted small">{kind === "personal" ? "Para tus propios ordenadores y los de casa." : kind === "company"
            ? "Departamentos y responsables: cada uno controla solo los equipos de su departamento. Requiere aprobación."
            : "Aulas y profesores: cada profesor controla solo sus aulas. Requiere aprobación."}</p>
          {kind !== "personal" && <label>Nombre {kind === "company" ? "de la empresa" : "del centro"}<input required maxLength={80} value={org} onChange={(e) => setOrg(e.target.value)} /></label>}
          <label>Tu nombre<input autoComplete="given-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="¿Cómo te llamas?" /></label>
        </>}
        <label>Correo<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus={desktop()} /></label>
        {mode !== "reset" && (
          <label>Contraseña<input type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === "in" ? "current-password" : "new-password"} /></label>
        )}
        <button className="btn primary" disabled={busy}>{busy ? "…" : mode === "in" ? "Entrar" : mode === "up" ? "Crear cuenta" : "Enviar correo"}</button>
        {msg && <p className={`notice ${msg.ok ? "ok" : "bad"}`} role="status">{msg.text}</p>}
        {mode !== "reset" && <>
          <div className="auth-or"><span>o</span></div>
          <button type="button" className="btn" disabled={busy} onClick={google}><GoogleMark />Continuar con Google</button>
          {mode === "up" && kind !== "personal" && <p className="muted small">Con Google la cuenta empieza como personal; luego pide ser {TERMS[kind].org.toLowerCase()} desde Perfil.</p>}
        </>}
        <div className="auth-links">
          {mode === "in" && <button type="button" className="link" onClick={() => setMode("reset")}>¿Olvidaste la contraseña?</button>}
          {mode === "in" && <button type="button" className="link" onClick={() => setMode("up")}>Crear cuenta</button>}
          {mode !== "in" && <button type="button" className="link" onClick={() => setMode("in")}>Ya tengo cuenta</button>}
        </div>
        <p className="muted small center-text"><a className="link" href="/privacidad.html">Política de privacidad</a></p>
      </form>
    </main>
  );
}

export function NewPassword({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState(""), [msg, setMsg] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    const { error } = await supabase.auth.updateUser({ password });
    error ? setMsg(error.message) : onDone();
  }
  return (
    <AuthShell>
      <main className="auth">
        <Header title="Nueva contraseña" sub="Elige una de al menos 8 caracteres." />
        <form className="auth-form" onSubmit={submit}>
          <label>Contraseña<input type="password" required minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <button className="btn primary">Guardar</button>
          {msg && <p className="notice bad">{msg}</p>}
        </form>
      </main>
    </AuthShell>
  );
}
