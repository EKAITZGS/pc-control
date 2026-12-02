import { useState, type FormEvent } from "react";
import { api, errText, supabase } from "./api";
import type { CenterRequest } from "./api";
import type { Data } from "./data";
import { Qr, joinLink } from "./Qr";
import { Header, Sheet } from "./ui";

/** Profile section: the administrator invites teachers; a new account joins a center with an invitation code. */
export function CenterCard({ data }: { data: Data }) {
  const [invite, setInvite] = useState<string | null>(null);
  const [code, setCode] = useState(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("code") ?? ""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const [remove, setRemove] = useState<{ id: string; text: string } | null>(null);

  async function run(task: () => Promise<void>) {
    setBusy(true); setErr("");
    try { await task(); data.reload(); } catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false);
  }
  const makeInvite = () => run(async () => setInvite((await api<{ code: string }>("/api/center/invite", { method: "POST" })).code));
  const join = (e: FormEvent) => { e.preventDefault(); run(async () => { await api("/api/center/join", { method: "POST", body: JSON.stringify({ code }) }); setCode(""); }); };
  const ask = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    run(() => api("/api/center/request", { method: "POST", body: JSON.stringify({ name: f.get("name"), pcs: Number(f.get("pcs")) }) }));
  };
  const drop = (id: string) => run(async () => { await api(`/api/center/members/${id}`, { method: "DELETE" }); setRemove(null); });
  const leave = async () => drop((await supabase.auth.getSession()).data.session!.user.id);

  return (
    <details className="card center-card fold" open={!!code || data.myRequest?.status === "pending"}>
      <summary>{data.pending ? "Profesores" : "Centro educativo"}</summary>
      {data.center ? (
        <>
          <p className="muted">Eres profesor en <b>{data.center.center_name}</b>. Ves sus ordenadores, aulas y alertas.</p>
          <button className="btn" disabled={busy} onClick={() => setRemove({ id: "", text: "¿Salir del centro?" })}>Salir del centro</button>
        </>
      ) : data.myRequest?.status !== "approved" && !data.pending ? (
        <>
          {data.myRequest?.status === "pending" ? (
            <p className="notice">Solicitud de <b>{data.myRequest.center_name}</b> enviada. Pendiente de aprobación.</p>
          ) : (
            <>
              <p className="muted">{data.myRequest ? "La solicitud no se aceptó. Puedes enviarla de nuevo." : "Para gestionar un centro (muchos ordenadores y profesores), solicítalo aquí."}</p>
              <form className="sheet-form" onSubmit={ask}>
                <label>Nombre del centro<input name="name" maxLength={80} required /></label>
                <label>Número de ordenadores<input name="pcs" type="number" inputMode="numeric" min={1} max={1000} required /></label>
                <button className="btn primary" disabled={busy}>Solicitar cuenta de centro</button>
              </form>
            </>
          )}
          {data.loaded && !data.devices.length && (
            <form className="sheet-form" onSubmit={join}>
              <label>¿Eres profesor? Código de invitación<input value={code} maxLength={12} autoCapitalize="characters" onChange={(e) => setCode(e.target.value)} /></label>
              <button className="btn" disabled={busy || !code.trim()}>Unirme al centro</button>
            </form>
          )}
        </>
      ) : (
        <>
          <p className="muted">Invita a profesores para que vean las aulas y las alertas. No pueden vincular, desvincular ni gestionar grupos.</p>
          {data.teachers.length > 0 && (
            <ul className="apps-list">
              {data.teachers.map((t) => (
                <li key={t.member_id}><span className="grow">{t.name}</span>
                  <button className="btn small" disabled={busy} onClick={() => setRemove({ id: t.member_id, text: `¿Quitar a ${t.name}?` })}>Quitar</button></li>
              ))}
            </ul>
          )}
          <button className="btn primary" disabled={busy} onClick={makeInvite}>Invitar profesor</button>
          {invite && <><div className="code-box"><span>{invite.slice(0, 4)}-{invite.slice(4)}</span></div>
            <Qr text={joinLink(location.origin, invite)} />
            <p className="muted small">Para un solo profesor, válido 48 horas. Que escanee el QR con la cámara (o escriba el código en Perfil) tras crear su cuenta.</p></>}
        </>
      )}
      {err && <p className="notice bad">{err}</p>}
      {remove && (
        <Sheet title={remove.text} onClose={() => setRemove(null)}>
          <p className="muted">Dejará de ver los ordenadores y las alertas del centro.</p>
          <button className="btn danger-fill" disabled={busy} onClick={() => (remove.id ? drop(remove.id) : leave())}>Aceptar</button>
          <button className="btn" onClick={() => setRemove(null)}>Cancelar</button>
        </Sheet>
      )}
    </details>
  );
}

/** Only the platform owner gets this: accept or reject the centers waiting. */
export function CenterRequests({ data }: { data: Data }) {
  if (!data.pending?.length) return null;
  return (
    <section className="requests">
      <h2>Solicitudes de centro</h2>
      {data.pending.map((r) => <RequestRow key={r.user_id} r={r} reload={data.reload} />)}
    </section>
  );
}

function RequestRow({ r, reload }: { r: CenterRequest; reload: () => void }) {
  const [max, setMax] = useState(String(r.pcs)), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  async function decide(approve: boolean) {
    setBusy(true); setErr("");
    try { await api(`/api/center/requests/${r.user_id}`, { method: "POST", body: JSON.stringify({ approve, max_devices: Number(max) }) }); reload(); }
    catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false);
  }
  return (
    <div className="card center-card">
      <div><strong>{r.center_name}</strong><small className="muted block">{r.email}</small></div>
      <label className="sheet-form">Límite de ordenadores (pide {r.pcs})<input type="number" inputMode="numeric" min={1} max={1000} value={max} onChange={(e) => setMax(e.target.value)} /></label>
      <div className="two-buttons">
        <button className="btn primary" disabled={busy} onClick={() => decide(true)}>Aceptar</button>
        <button className="btn danger-outline" disabled={busy} onClick={() => decide(false)}>Rechazar</button>
      </div>
      {err && <p className="notice bad">{err}</p>}
    </div>
  );
}

const STATE = { pending: "Pendiente", approved: "Aprobado", rejected: "Rechazado" };

/** Owner-only screen: always reachable, even with nothing to decide. */
export function Admin({ data }: { data: Data }) {
  const done = data.requests.filter((r) => r.status !== "pending");
  return (
    <>
      <Header title="Administración" sub="Cuentas de centro" />
      {data.pending?.length ? <CenterRequests data={data} /> : <p className="muted">No hay solicitudes pendientes. Cuando un centro la envíe, te llegará un aviso y aparecerá aquí.</p>}
      {done.length > 0 && (
        <section className="card center-card">
          <h2>Resueltas</h2>
          <ul className="apps-list">
            {done.map((r) => (
              <li key={r.user_id}><span className="grow">{r.center_name}<small className="muted block">{r.email} · {r.pcs} PCs</small></span><small className={r.status === "approved" ? "accent" : "muted"}>{STATE[r.status]}</small></li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
