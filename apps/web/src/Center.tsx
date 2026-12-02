import { useEffect, useState, type FormEvent } from "react";
import { ago, api, errText, supabase } from "./api";
import type { CenterRequest, Member } from "./api";
import type { Data } from "./data";
import { Qr, joinLink } from "./Qr";
import { Header, Sheet } from "./ui";

/** Profile section: the administrator invites teachers; a new account joins a center with an invitation code. */
export function CenterCard({ data }: { data: Data }) {
  const [invite, setInvite] = useState<string | null>(null);
  const [code, setCode] = useState(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("code") ?? ""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const [remove, setRemove] = useState<{ id: string; text: string } | null>(null);
  const [rooms, setRooms] = useState<{ t: Member; all: boolean; ids: Set<string> } | null>(null);
  const roomsOf = (t: Member) => t.all_groups ? "Todas las aulas" : t.center_member_groups.length
    ? t.center_member_groups.map((g) => data.groups.find((x) => x.id === g.group_id)?.name).filter(Boolean).join(", ") : "Sin aulas: no ve ningún ordenador";
  const saveRooms = () => run(async () => {
    await api(`/api/center/members/${rooms!.t.member_id}`, { method: "PATCH", body: JSON.stringify({ all_groups: rooms!.all, group_ids: [...rooms!.ids] }) });
    setRooms(null);
  });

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
    run(() => api("/api/center/request", { method: "POST", body: JSON.stringify({ name: f.get("name"), }) }));
  };
  const drop = (id: string) => run(async () => { await api(`/api/center/members/${id}`, { method: "DELETE" }); setRemove(null); });
  const leave = async () => drop((await supabase.auth.getSession()).data.session!.user.id);

  // The platform owner approves centers in Admin but is not one: no center card unless they really are a center.
  if (data.pending !== null && !data.center && data.myRequest?.status !== "approved") return null;
  return (
    <details className="card center-card fold" open={!!code || data.myRequest?.status === "pending"}>
      <summary>{data.myRequest?.status === "approved" ? "Profesores" : "Centro educativo"}</summary>
      {data.center ? (
        <>
          <p className="muted">Eres profesor en <b>{data.center.center_name}</b>. Ves los ordenadores, aulas y alertas que el centro te ha asignado.</p>
          <button className="btn" disabled={busy} onClick={() => setRemove({ id: "", text: "¿Salir del centro?" })}>Salir del centro</button>
        </>
      ) : data.myRequest?.status !== "approved" ? (
        <>
          {data.myRequest?.status === "pending" ? (
            <p className="notice">Solicitud de <b>{data.myRequest.center_name}</b> enviada. Pendiente de aprobación.</p>
          ) : (
            <>
              <p className="muted">{data.myRequest ? "La solicitud no se aceptó. Puedes enviarla de nuevo." : "Para gestionar un centro (muchos ordenadores y profesores), solicítalo aquí."}</p>
              <form className="sheet-form" onSubmit={ask}>
                <label>Nombre del centro<input name="name" maxLength={80} required /></label>
                <p className="muted small">Al aceptar, el propietario de la app podrá ver tus ordenadores (solo verlos) para darte soporte.</p>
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
          <p className="muted">Invita a profesores y elige qué aulas ve cada uno: solo verán y controlarán esos ordenadores y sus alertas. No pueden vincular, desvincular ni gestionar grupos.</p>
          {data.teachers.length > 0 && (
            <ul className="apps-list">
              {data.teachers.map((t) => (
                <li key={t.member_id}><span className="grow">{t.name}<small className="muted"> · {roomsOf(t)}</small></span>
                  <button className="btn small" disabled={busy} onClick={() => setRooms({ t, all: t.all_groups, ids: new Set(t.center_member_groups.map((g) => g.group_id)) })}>Aulas</button>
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
      {rooms && (
        <Sheet title={`Aulas de ${rooms.t.name}`} onClose={() => setRooms(null)}>
          <label className="check-row"><input type="checkbox" checked={rooms.all} onChange={(e) => setRooms({ ...rooms, all: e.target.checked })} />
            <span><b>Todas las aulas</b><small className="muted"> · también los ordenadores del centro sin aula</small></span></label>
          {!rooms.all && (data.groups.length ? data.groups.map((g) => (
            <label key={g.id} className="check-row"><input type="checkbox" checked={rooms.ids.has(g.id)} onChange={(e) => {
              const ids = new Set(rooms.ids); if (e.target.checked) ids.add(g.id); else ids.delete(g.id); setRooms({ ...rooms, ids });
            }} /><span>{g.name}</span></label>
          )) : <p className="muted">Todavía no hay aulas. Créalas en Aulas.</p>)}
          <p className="muted small">Solo verá y controlará los ordenadores de las aulas marcadas, y solo recibirá sus alertas.</p>
          <button className="btn primary" disabled={busy} onClick={saveRooms}>Guardar</button>
          <button className="btn" onClick={() => setRooms(null)}>Cancelar</button>
        </Sheet>
      )}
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
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  async function decide(approve: boolean) {
    setBusy(true); setErr("");
    try { await api(`/api/center/requests/${r.user_id}`, { method: "POST", body: JSON.stringify({ approve }) }); reload(); }
    catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false);
  }
  return (
    <div className="card center-card">
      <div><strong>{r.center_name}</strong><small className="muted block">{r.email}</small></div>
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
export function Admin({ data, go }: { data: Data; go: (p: string) => void }) {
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
              <li key={r.user_id}><span className="grow">{r.center_name}<small className="muted block">{r.email}</small></span>
                {r.status === "approved" ? <button className="btn small" onClick={() => go(`/admin/${r.user_id}`)}>Ver ordenadores</button> : <small className="muted">{STATE[r.status]}</small>}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

type Overview = { center: string; groups: { id: string; name: string }[]; devices: { id: string; name: string; group_id: string | null; online: boolean; last_seen_at: string | null }[] };

/** Owner-only, read-only: the PCs of an approved center, by classroom. */
export function CenterView({ id, go }: { id: string; go: (p: string) => void }) {
  const [o, setO] = useState<Overview | null>(null), [err, setErr] = useState("");
  useEffect(() => { api<Overview>(`/api/center/overview/${id}`).then(setO).catch((e) => setErr(errText((e as Error).message))); }, [id]);
  const rooms = o ? [...o.groups, { id: "", name: "Sin aula" }].map((g) => ({ ...g, pcs: o.devices.filter((d) => (d.group_id ?? "") === g.id) })).filter((g) => g.pcs.length) : [];
  return (
    <>
      <Header title={o?.center ?? "Centro"} back sub={o ? `${o.devices.length} ordenadores · solo lectura` : undefined} />
      {err && <p className="notice bad">{err}</p>}
      {!o && !err && <p className="muted center-text">Cargando…</p>}
      {rooms.map((g) => (
        <details key={g.id} className="card fold">
          <summary>{g.name} <span className="muted">· {g.pcs.filter((d) => d.online).length} de {g.pcs.length} encendidos</span></summary>
          <ul className="apps-list">
            {g.pcs.map((d) => (
              <li key={d.id}><span className="grow">{d.name}</span>
                <small className={d.online ? "accent" : "muted"}>{d.online ? "Conectado" : d.last_seen_at ? ago(d.last_seen_at) : "Nunca"}</small></li>
            ))}
          </ul>
        </details>
      ))}
      {o && !o.devices.length && <p className="muted center-text">Este centro aún no tiene ordenadores.</p>}
      <button className="btn" onClick={() => go("/admin")}>Volver</button>
    </>
  );
}
