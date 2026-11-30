import { useState, type FormEvent } from "react";
import { supabase } from "./api";
import { Header, Logo } from "./ui";

type Mode = "welcome" | "in" | "up" | "reset";

export function Auth() {
  const [mode, setMode] = useState<Mode>("welcome");
  if (mode === "welcome") {
    return (
      <main className="welcome">
        <div className="waves" aria-hidden>
          <svg viewBox="0 0 400 220" preserveAspectRatio="none">
            {Array.from({ length: 14 }, (_, i) => (
              <path key={i} d={`M0 ${120 + i * 3} C 90 ${40 + i * 7}, 170 ${200 - i * 4}, 260 ${110 + i * 2} S 380 ${60 + i * 6}, 400 ${90 + i * 4}`}
                fill="none" stroke="var(--green)" strokeOpacity={0.08 + i * 0.03} strokeWidth="1" />
            ))}
          </svg>
        </div>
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
  return <AuthForm mode={mode} setMode={setMode} />;
}

function AuthForm({ mode, setMode }: { mode: Exclude<Mode, "welcome">; setMode: (m: Mode) => void }) {
  const [email, setEmail] = useState(""), [password, setPassword] = useState(""), [name, setName] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null);
    const redirect = location.origin;
    const { error } = mode === "in" ? await supabase.auth.signInWithPassword({ email, password })
      : mode === "up" ? await supabase.auth.signUp({ email, password, options: { emailRedirectTo: redirect, data: { display_name: name.trim() || undefined } } })
      : await supabase.auth.resetPasswordForEmail(email, { redirectTo: redirect });
    setBusy(false);
    if (error) return setMsg({ ok: false, text: error.message === "Invalid login credentials" ? "Correo o contraseña incorrectos" : error.message });
    if (mode === "up") setMsg({ ok: true, text: "Te hemos enviado un correo para confirmar tu cuenta." });
    if (mode === "reset") setMsg({ ok: true, text: "Si la cuenta existe, recibirás un correo para cambiar la contraseña." });
  }

  const title = mode === "in" ? "Iniciar sesión" : mode === "up" ? "Crear cuenta" : "Recuperar contraseña";
  return (
    <main className="auth">
      <Header title={title} back={false} right={<button className="link" onClick={() => setMode("welcome")}>Volver</button>} />
      <form className="auth-form" onSubmit={submit}>
        {mode === "up" && <label>Nombre<input autoComplete="given-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="¿Cómo te llamas?" /></label>}
        <label>Correo<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        {mode !== "reset" && (
          <label>Contraseña<input type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === "in" ? "current-password" : "new-password"} /></label>
        )}
        <button className="btn primary" disabled={busy}>{busy ? "…" : mode === "in" ? "Entrar" : mode === "up" ? "Crear cuenta" : "Enviar correo"}</button>
        {msg && <p className={`notice ${msg.ok ? "ok" : "bad"}`} role="status">{msg.text}</p>}
        <div className="auth-links">
          {mode === "in" && <button type="button" className="link" onClick={() => setMode("reset")}>¿Olvidaste la contraseña?</button>}
          {mode === "in" && <button type="button" className="link" onClick={() => setMode("up")}>Crear cuenta</button>}
          {mode !== "in" && <button type="button" className="link" onClick={() => setMode("in")}>Ya tengo cuenta</button>}
        </div>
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
    <main className="auth">
      <Header title="Nueva contraseña" />
      <form className="auth-form" onSubmit={submit}>
        <label>Contraseña<input type="password" required minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <button className="btn primary">Guardar</button>
        {msg && <p className="notice bad">{msg}</p>}
      </form>
    </main>
  );
}
