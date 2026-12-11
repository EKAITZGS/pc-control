import { useState, type FormEvent } from "react";
import { ChevronRight, Globe, MessageSquare } from "lucide-react";
import { errText } from "./api";
import { Sheet } from "./ui";

export type Browser = "default" | "chrome" | "firefox" | "msedge";
const BROWSERS: [Browser, string][] = [["default", "El de siempre"], ["chrome", "Chrome"], ["firefox", "Firefox"], ["msedge", "Edge"]];

/** What people type ("poki.com") as a full link; anything that is not http(s) stays invalid for the server to refuse. */
export const asLink = (text: string) => { const t = text.trim(); return /^[a-z][\w+.-]*:/i.test(t) ? t : `https://${t}`; };

/** "Abrir enlace": a link opened in the PC's browser. `send` does the order and returns what to tell the user. */
export function OpenLink({ disabled, sub, send }: { disabled?: boolean; sub: string; send: (url: string, browser: Browser) => Promise<string> }) {
  const [open, setOpen] = useState(false), [url, setUrl] = useState(""), [browser, setBrowser] = useState<Browser>("default");
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState(""), [err, setErr] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(""); setMsg("");
    try { setMsg(await send(asLink(url), browser)); } catch (x) { setErr(errText((x as Error).message)); }
    setBusy(false);
  }
  return (
    <>
      <button className="card apps-entry" disabled={disabled} onClick={() => { setMsg(""); setErr(""); setOpen(true); }}>
        <Globe size={24} className="accent" />
        <span className="grow"><strong>Abrir enlace</strong><small className="muted">{sub}</small></span>
        <ChevronRight size={20} className="muted" />
      </button>
      {open && (
        <Sheet title="Abrir enlace" onClose={() => setOpen(false)}>
          <form className="sheet-form" onSubmit={submit}>
            <label>Enlace<input type="url" inputMode="url" autoCapitalize="none" autoCorrect="off" placeholder="https://…" maxLength={2000} required
              value={url} onChange={(e) => setUrl(e.target.value)} onBlur={() => url.trim() && setUrl(asLink(url))} /></label>
            <div className="segmented" role="group" aria-label="Navegador">{BROWSERS.map(([k, l]) => (
              <button type="button" key={k} aria-pressed={browser === k} className={browser === k ? "active" : ""} onClick={() => setBrowser(k)}>{l}</button>
            ))}</div>
            <p className="muted small">Se abre en una pestaña nueva de la persona que esté usando el PC. Si esa web está bloqueada, el navegador no la mostrará.</p>
            {msg && <p className="notice ok" role="status">{msg}</p>}
            {err && <p className="notice bad">{err}</p>}
            <button className="btn primary" disabled={busy || !url.trim()}>{busy ? <span className="spinner" /> : "Abrir"}</button>
          </form>
        </Sheet>
      )}
    </>
  );
}

/** "Enviar mensaje": a window with this text on the PC's screen. `send` does the order and returns what to tell the user. */
export function SendMessage({ disabled, sub, send }: { disabled?: boolean; sub: string; send: (text: string) => Promise<string> }) {
  const [open, setOpen] = useState(false), [text, setText] = useState("");
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState(""), [err, setErr] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(""); setMsg("");
    try { setMsg(await send(text.trim())); setText(""); } catch (x) { setErr(errText((x as Error).message)); }
    setBusy(false);
  }
  return (
    <>
      <button className="card apps-entry" disabled={disabled} onClick={() => { setMsg(""); setErr(""); setOpen(true); }}>
        <MessageSquare size={24} className="accent" />
        <span className="grow"><strong>Enviar mensaje</strong><small className="muted">{sub}</small></span>
        <ChevronRight size={20} className="muted" />
      </button>
      {open && (
        <Sheet title="Enviar mensaje" onClose={() => setOpen(false)}>
          <form className="sheet-form" onSubmit={submit}>
            <label>Mensaje<textarea rows={4} maxLength={500} required placeholder="¡Gracias por tu ayuda!" value={text} onChange={(e) => setText(e.target.value)} /></label>
            <p className="muted small">Aparece en una ventana delante de todo en la pantalla del PC, hasta que la cierren. {500 - text.length} caracteres libres.</p>
            {msg && <p className="notice ok" role="status">{msg}</p>}
            {err && <p className="notice bad">{err}</p>}
            <button className="btn primary" disabled={busy || !text.trim()}>{busy ? <span className="spinner" /> : "Enviar"}</button>
          </form>
        </Sheet>
      )}
    </>
  );
}