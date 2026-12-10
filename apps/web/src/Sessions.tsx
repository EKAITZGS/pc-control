import { useEffect, useState } from "react";
import { LogOut, Monitor, Smartphone } from "lucide-react";
import { ago, supabase } from "./api";
import { ConfirmDialog, Panel } from "./ui";

type Row = { id: string; user_agent: string | null; ip: string | null; created_at: string; last_active: string; current: boolean };

/** "Chrome · Android" from a user agent; enough to tell your phone from the school computer. */
export function uaLabel(ua: string | null): { text: string; phone: boolean } {
  if (!ua) return { text: "Dispositivo desconocido", phone: false };
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iPhone/iPad" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  const br = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return { text: [br, os].filter(Boolean).join(" · ") || "Dispositivo desconocido", phone: os === "Android" || os === "iPhone/iPad" };
}

/** Where this account is signed in; close one, all the others, or everywhere. */
export function Sessions() {
  const [rows, setRows] = useState<Row[] | null>(null), [err, setErr] = useState(""), [ask, setAsk] = useState<"others" | "global" | null>(null);
  const load = () => supabase.rpc("my_sessions").then(({ data, error }) => { if (error) setErr(error.message); else setRows(data as Row[]); });
  useEffect(() => { load(); }, []);

  async function end(id: string) {
    const { error } = await supabase.rpc("end_session", { p_id: id });
    if (error) setErr(error.message); else load();
  }
  async function signOut(scope: "others" | "global") {
    const { error } = await supabase.auth.signOut({ scope });
    if (error) setErr(error.message); else load();
    setAsk(null);
  }

  const others = (rows ?? []).filter((r) => !r.current);
  return (
    <Panel title="Sesiones abiertas" sub="Dónde está iniciada tu cuenta. Al cerrar una, ese dispositivo sale en menos de una hora.">
      <div className="menu-list">
        {(rows ?? []).map((r) => {
          const ua = uaLabel(r.user_agent);
          return (
            <div key={r.id} className="session-row">
              {ua.phone ? <Smartphone size={20} aria-hidden /> : <Monitor size={20} aria-hidden />}
              <div className="grow"><strong>{ua.text}{r.current && " · este dispositivo"}</strong>
                <small className="muted">{r.ip ? `${r.ip} · ` : ""}activa {ago(r.last_active)}</small></div>
              {!r.current && <button className="btn small" onClick={() => end(r.id)}>Cerrar</button>}
            </div>
          );
        })}
      </div>
      {rows && others.length > 0 && <button className="btn" onClick={() => setAsk("others")}><LogOut size={18} /> Cerrar las demás ({others.length})</button>}
      {rows && <button className="btn danger-outline" onClick={() => setAsk("global")}><LogOut size={18} /> Cerrar en todos los dispositivos</button>}
      {err && <p className="notice bad">{err}</p>}
      {ask && <ConfirmDialog title={ask === "global" ? "¿Cerrar sesión en todos?" : "¿Cerrar las demás sesiones?"} danger={ask === "global"}
        confirm={ask === "global" ? "Sí, en todos" : "Sí, cerrar las demás"}
        text={ask === "global" ? "Saldrás también aquí y tendrás que volver a iniciar sesión en cada dispositivo." : "Este dispositivo sigue dentro; los demás tendrán que volver a iniciar sesión."}
        onConfirm={() => signOut(ask)} onClose={() => setAsk(null)} />}
    </Panel>
  );
}
