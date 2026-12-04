import { useEffect, useState, type FormEvent } from "react";
import { Check, Copy, Share2 } from "lucide-react";
import { TERMS, ago, api, errText, supabase } from "./api";
import type { CenterRequest, Member, OrgKind } from "./api";
import { termsOf, type Data } from "./data";
import { Qr, joinLink } from "./Qr";
import { Header, Sheet } from "./ui";

/** Which groups someone sees: all of them, or a list. Shared by invitations and by editing a member. */
type Scope = { all: boolean; ids: Set<string> };

function ScopePicker({ data, scope, set }: { data: Data; scope: Scope; set: (s: Scope) => void }) {
  const t = termsOf(data);
  return (
    <>
      <label className="check-row"><input type="checkbox" checked={scope.all} onChange={(e) => set({ ...scope, all: e.target.checked })} />
        <span><b>Todos los {t.groups.toLowerCase()}</b><small className="muted"> · también los ordenadores sin {t.group}</small></span></label>
      {!scope.all && (data.groups.length ? data.groups.map((g) => (
        <label key={g.id} className="check-row"><input type="checkbox" checked={scope.ids.has(g.id)} onChange={(e) => {
          const ids = new Set(scope.ids); if (e.target.checked) ids.add(g.id); else ids.delete(g.id); set({ ...scope, ids });
        }} /><span>{g.name}</span></label>
      )) : <p className="muted">Todavía no hay {t.groups.toLowerCase()}. Créalos en {t.groups}.</p>)}
    </>
  );
}

/** Profile/Members section: request an organization, invite and manage members, or join one with an invitation. */
export function CenterCard({ data }: { data: Data }) {
  const t = termsOf(data);
  const [inviting, setInviting] = useState<Scope | null>(null), [invite, setInvite] = useState<string | null>(null), [copied, setCopied] = useState(false);
  const [code, setCode] = useState(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("code") ?? ""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<OrgKind>("company");
  const [remove, setRemove] = useState<{ id: string; text: string } | null>(null);
  const [editing, setEditing] = useState<{ m: Member; scope: Scope } | null>(null);
  const scopeOf = (m: Member) => m.all_groups ? `Todos los ${t.groups.toLowerCase()}` : m.center_member_groups.length
    ? m.center_member_groups.map((g) => data.groups.find((x) => x.id === g.group_id)?.name).filter(Boolean).join(", ") : `Sin ${t.groups.toLowerCase()}: no ve ningún ordenador`;

  async function run(task: () => Promise<void>) {
    setBusy(true); setErr("");
    try { await task(); data.reload(); } catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false);
  }
  const makeInvite = () => run(async () => {
    const r = await api<{ code: string }>("/api/center/invite", { method: "POST", body: JSON.stringify({ all_groups: inviting!.all, group_ids: [...inviting!.ids] }) });
    setInvite(r.code);
  });
  const saveScope = () => run(async () => {
    await api(`/api/center/members/${editing!.m.member_id}`, { method: "PATCH", body: JSON.stringify({ all_groups: editing!.scope.all, group_ids: [...editing!.scope.ids] }) });
    setEditing(null);
  });
  const join = (e: FormEvent) => { e.preventDefault(); run(async () => { await api("/api/center/join", { method: "POST", body: JSON.stringify({ code }) }); setCode(""); }); };
  const ask = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    run(() => api("/api/center/request", { method: "POST", body: JSON.stringify({ name: f.get("name"), kind }) }));
  };
  const drop = (id: string) => run(async () => { await api(`/api/center/members/${id}`, { method: "DELETE" }); setRemove(null); });
  const leave = async () => drop((await supabase.auth.getSession()).data.session!.user.id);
  const quit = () => run(async () => { await api("/api/center/quit", { method: "POST" }); setRemove(null); });
  const link = invite ? joinLink(location.origin, invite) : "";
  const share = async () => {
    const text = `Te invito a ${data.profile?.display_name ?? "nuestra organización"} en PC CONTROL como ${t.member}. Crea tu cuenta y abre este enlace (válido 48 h): ${link}`;
    if (navigator.share) await navigator.share({ title: "Invitación a PC CONTROL", text }).catch(() => {});
    else { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); }
  };

  // The platform owner approves organizations in Admin but is not one: no card unless they really are one.
  if (data.pending !== null && !data.center && data.myRequest?.status !== "approved") return null;
  const approved = data.myRequest?.status === "approved";
  return (
    <details className="card center-card fold" open={!!code || data.myRequest?.status === "pending" || approved}>
      <summary>{data.center ? t.org : approved ? t.members : "Centro educativo o empresa"}</summary>
      {data.center ? (
        <>
          <p className="muted">Formas parte de <b>{data.center.center_name}</b> como {t.member}. Ves y controlas los ordenadores de los {t.groups.toLowerCase()} que te han asignado, y recibes sus alertas.</p>
          <button className="btn" disabled={busy} onClick={() => setRemove({ id: "", text: `¿Salir de ${data.center!.center_name}?` })}>Salir</button>
        </>
      ) : !approved ? (
        <>
          {data.myRequest?.status === "pending" ? (
            <>
              <p className="notice">Solicitud de {TERMS[data.myRequest.kind ?? "center"].org.toLowerCase()} <b>{data.myRequest.center_name}</b> enviada. Mientras se aprueba, tu cuenta funciona como personal.</p>
              <button className="btn" disabled={busy} onClick={() => setRemove({ id: "quit", text: "¿Cancelar la solicitud?" })}>Cancelar solicitud</button>
            </>
          ) : (
            <>
              <p className="muted">{data.myRequest ? "La solicitud no se aceptó. Puedes enviarla de nuevo." : "¿Gestionas un colegio o una empresa? Pide una cuenta de organización: podrás crear grupos de ordenadores e invitar a profesores o responsables."}</p>
              <form className="sheet-form" onSubmit={ask}>
                <div className="segmented" role="group" aria-label="Tipo de organización">
                  {(["company", "center"] as const).map((k) => <button type="button" key={k} aria-pressed={kind === k} className={kind === k ? "active" : ""} onClick={() => setKind(k)}>{TERMS[k].org}</button>)}
                </div>
                <label>Nombre {kind === "company" ? "de la empresa" : "del centro"}<input name="name" maxLength={80} required /></label>
                <p className="muted small">Al aceptarla, el propietario de la plataforma podrá ver tus ordenadores y, para darte soporte, entrar a controlarlos: te llegará un aviso y quedará en tu registro.</p>
                <button className="btn primary" disabled={busy}>Solicitar cuenta de {kind === "company" ? "empresa" : "centro"}</button>
              </form>
            </>
          )}
          {data.loaded && !data.devices.length && (
            <form className="sheet-form" onSubmit={join}>
              <label>¿Te han invitado? Código de invitación<input value={code} maxLength={12} autoCapitalize="characters" onChange={(e) => setCode(e.target.value)} /></label>
              <button className="btn" disabled={busy || !code.trim()}>Unirme</button>
            </form>
          )}
        </>
      ) : (
        <>
          <p className="muted">Cada {t.member} solo ve y controla los ordenadores de sus {t.groups.toLowerCase()}: apagar, bloquear, webs, horarios… Un bloqueo solo lo quita quien lo puso o tú. No pueden vincular, desvincular ni crear {t.groups.toLowerCase()}.</p>
          {data.teachers.length > 0 && (
            <ul className="apps-list">
              {data.teachers.map((m) => (
                <li key={m.member_id}><span className="grow">{m.name}<small className="muted">{scopeOf(m)}</small></span>
                  <button className="btn small" disabled={busy} onClick={() => setEditing({ m, scope: { all: m.all_groups, ids: new Set(m.center_member_groups.map((g) => g.group_id)) } })}>{t.groups}</button>
                  <button className="btn small" disabled={busy} onClick={() => setRemove({ id: m.member_id, text: `¿Quitar a ${m.name}?` })}>Quitar</button></li>
              ))}
            </ul>
          )}
          <button className="btn primary" disabled={busy} onClick={() => { setInvite(null); setInviting({ all: false, ids: new Set() }); }}>Invitar {t.member}</button>
          <button className="btn danger-outline" disabled={busy} onClick={() => setRemove({ id: "quit", text: `¿Dejar de ser ${t.org.toLowerCase()}?` })}>Dejar de ser {t.org.toLowerCase()}</button>
        </>
      )}
      {err && <p className="notice bad">{err}</p>}

      {inviting && (
        <Sheet title={`Invitar ${t.member}`} onClose={() => setInviting(null)}>
          {!invite ? (
            <>
              <p className="muted">Elige qué {t.groups.toLowerCase()} verá. Podrás cambiarlo después.</p>
              <ScopePicker data={data} scope={inviting} set={setInviting} />
              <button className="btn primary" disabled={busy || (!inviting.all && !inviting.ids.size)} onClick={makeInvite}>Crear invitación</button>
            </>
          ) : (
            <>
              <p className="muted">Envíale el enlace. Crea su cuenta (o entra con la suya, sin ordenadores propios) y lo abre: queda unido al momento. Válido 48 horas y para una sola persona.</p>
              <div className="code-box"><span>{invite.slice(0, 4)}-{invite.slice(4)}</span>
                <button className="icon-btn" aria-label="Copiar enlace" onClick={() => { navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
                  {copied ? <Check size={20} className="accent" /> : <Copy size={20} />}</button></div>
              <button className="btn primary" onClick={share}><Share2 size={18} />Compartir invitación</button>
              <Qr text={link} />
              <p className="muted small center-text">También puede escanear el QR o escribir el código en Perfil.</p>
            </>
          )}
        </Sheet>
      )}
      {editing && (
        <Sheet title={`${t.groups} de ${editing.m.name}`} onClose={() => setEditing(null)}>
          <ScopePicker data={data} scope={editing.scope} set={(scope) => setEditing({ ...editing, scope })} />
          <p className="muted small">Solo verá y controlará esos ordenadores, y solo recibirá sus alertas.</p>
          <button className="btn primary" disabled={busy} onClick={saveScope}>Guardar</button>
          <button className="btn" onClick={() => setEditing(null)}>Cancelar</button>
        </Sheet>
      )}
      {remove && (
        <Sheet title={remove.text} onClose={() => setRemove(null)}>
          <p className="muted">{remove.id !== "quit" ? "Dejará de ver los ordenadores y las alertas de la organización."
            : approved ? `Tu cuenta vuelve a ser personal. Se quitan todos los ${t.members.toLowerCase()} (dejan de ver tus ordenadores) y las invitaciones pendientes. Tus ordenadores y ${t.groups.toLowerCase()} se quedan. Para volver a ser ${t.org.toLowerCase()} habrá que pedirlo otra vez.`
            : "Tu cuenta sigue siendo personal. Puedes volver a pedirlo cuando quieras."}</p>
          <button className="btn danger-fill" disabled={busy} onClick={() => (remove.id === "quit" ? quit() : remove.id ? drop(remove.id) : leave())}>Aceptar</button>
          <button className="btn" onClick={() => setRemove(null)}>Cancelar</button>
        </Sheet>
      )}
    </details>
  );
}

/** Only the platform owner gets this: accept or reject the organizations waiting. */
export function CenterRequests({ data }: { data: Data }) {
  if (!data.pending?.length) return null;
  return (
    <section className="requests">
      <h2>Solicitudes pendientes</h2>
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
      <div><strong>{r.center_name}</strong> <span className="tag">{TERMS[r.kind ?? "center"].org}</span><small className="muted block">{r.email} · {ago(r.created_at)}</small></div>
      <div className="two-buttons">
        <button className="btn primary" disabled={busy} onClick={() => decide(true)}>Aceptar</button>
        <button className="btn danger-outline" disabled={busy} onClick={() => decide(false)}>Rechazar</button>
      </div>
      {err && <p className="notice bad">{err}</p>}
    </div>
  );
}

const STATE = { pending: "Pendiente", approved: "Aprobada", rejected: "Rechazada" };

/** Owner-only screen: always reachable, even with nothing to decide. */
export function Admin({ data, go }: { data: Data; go: (p: string) => void }) {
  const mine = data.myRequest?.user_id; // the owner's own row exists only in test mode
  const done = data.requests.filter((r) => r.status !== "pending" && r.user_id !== mine);
  return (
    <>
      <Header title="Administración" sub="Cuentas de centro y de empresa" />
      <TestMode data={data} />
      {data.pending?.length ? <CenterRequests data={data} /> : <p className="muted">No hay solicitudes pendientes. Cuando alguien pida una cuenta de centro o de empresa, te llegará un aviso y aparecerá aquí.</p>}
      {done.length > 0 && (
        <section className="card center-card">
          <h2>Resueltas</h2>
          <ul className="apps-list">
            {done.map((r) => (
              <li key={r.user_id}><span className="grow">{r.center_name} <span className="tag">{TERMS[r.kind ?? "center"].org}</span><small className="muted block">{r.email}</small></span>
                {r.status === "approved" ? <button className="btn small" onClick={() => go(`/admin/${r.user_id}`)}>Ver ordenadores</button> : <small className="muted">{STATE[r.status]}</small>}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** Owner only: turn their own account into a real school or company to try everything, and back. */
function TestMode({ data }: { data: Data }) {
  const cur = data.myRequest?.status === "approved" ? data.myRequest.kind ?? "center" : null;
  const [busy, setBusy] = useState(false), [err, setErr] = useState(""), [off, setOff] = useState(false);
  async function set(kind: OrgKind | null) {
    setBusy(true); setErr("");
    try { await api("/api/center/test-mode", { method: "POST", body: JSON.stringify({ kind }) }); data.reload(); }
    catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false); setOff(false);
  }
  return (
    <section className="card center-card">
      <div><strong>Modo prueba</strong><small className="muted block">Convierte tu cuenta en centro o empresa de verdad para probarlo todo: {`${TERMS.center.groups.toLowerCase()}/${TERMS.company.groups.toLowerCase()}`}, invitaciones y bloqueos. Al apagarlo vuelves a ser solo propietario.</small></div>
      <div className="segmented" role="group" aria-label="Modo prueba">
        <button aria-pressed={cur === null} className={cur === null ? "active" : ""} disabled={busy} onClick={() => cur !== null && (data.teachers.length ? setOff(true) : set(null))}>Apagado</button>
        {(["center", "company"] as const).map((k) => (
          <button key={k} aria-pressed={cur === k} className={cur === k ? "active" : ""} disabled={busy || cur === k} onClick={() => set(k)}>{TERMS[k].org}</button>
        ))}
      </div>
      {cur && <p className="notice">Activo: tu cuenta funciona como <b>{TERMS[cur].org.toLowerCase()}</b>. Mira {TERMS[cur].groups} y {TERMS[cur].members} en el menú.</p>}
      {err && <p className="notice bad">{err}</p>}
      {off && (
        <Sheet title="¿Apagar el modo prueba?" onClose={() => setOff(false)}>
          <p className="muted">Se quitarán los {data.teachers.length} miembros de prueba y las invitaciones pendientes: dejarán de ver tus ordenadores. Tus {TERMS.center.groups.toLowerCase()}/grupos y ordenadores se quedan.</p>
          <button className="btn danger-fill" disabled={busy} onClick={() => set(null)}>Apagar</button>
          <button className="btn" onClick={() => setOff(false)}>Cancelar</button>
        </Sheet>
      )}
    </section>
  );
}

type Overview = { center: string; groups: { id: string; name: string }[]; devices: { id: string; name: string; group_id: string | null; online: boolean; last_seen_at: string | null }[] };

/** Owner-only, read-only: the PCs of an approved organization, by group. */
export function CenterView({ id, go, reload }: { id: string; go: (p: string) => void; reload: () => void }) {
  const [o, setO] = useState<Overview | null>(null), [err, setErr] = useState("");
  const [ask, setAsk] = useState(false), [busy, setBusy] = useState(false);
  async function enter() {
    setBusy(true); setErr("");
    try { await api(`/api/center/support/${id}`, { method: "POST" }); reload(); go("/"); } catch (e) { setErr(errText((e as Error).message)); setAsk(false); }
    setBusy(false);
  }
  useEffect(() => { api<Overview>(`/api/center/overview/${id}`).then(setO).catch((e) => setErr(errText((e as Error).message))); }, [id]);
  const rooms = o ? [...o.groups, { id: "", name: "Sin grupo" }].map((g) => ({ ...g, pcs: o.devices.filter((d) => (d.group_id ?? "") === g.id) })).filter((g) => g.pcs.length) : [];
  return (
    <>
      <Header title={o?.center ?? "Organización"} back sub={o ? `${o.devices.length} ordenadores` : undefined} />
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
      {o && !o.devices.length && <p className="muted center-text">Aún no tiene ordenadores.</p>}
      <div className="btn-col">
        {o && <button className="btn primary" onClick={() => setAsk(true)}>Entrar y controlar</button>}
        <button className="btn" onClick={() => go("/admin")}>Volver</button>
      </div>
      {ask && o && (
        <Sheet title={`¿Entrar en ${o.center}?`} onClose={() => setAsk(false)}>
          <p className="muted">Podrás controlar sus {o.devices.length} ordenadores, grupos y ajustes como su administrador. Entras como «Soporte PC CONTROL»:
            le llega un aviso, te ve en su lista de miembros y lo que hagas queda en su registro. Mientras estés dentro no ves tus propios ordenadores; sal desde el aviso de arriba.</p>
          <button className="btn primary" disabled={busy} onClick={enter}>{busy ? <span className="spinner" /> : "Entrar"}</button>
          <button className="btn" onClick={() => setAsk(false)}>Cancelar</button>
        </Sheet>
      )}
    </>
  );
}
