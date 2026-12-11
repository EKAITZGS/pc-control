import { useState, type FormEvent } from "react";
import { ChevronRight, KeyRound, Lock, LockOpen, Moon, Power, RotateCw, SlidersHorizontal, Trash2, Users } from "lucide-react";
import { AGENT_DOWNLOAD, api, errText, OP_LABEL, supabase } from "./api";
import { orgOf, termsOf, type Data } from "./data";
import { OpenLink } from "./OpenLink";
import { Qr } from "./Qr";
import { Dot, Header, Sheet } from "./ui";

/** Groups (e.g. one per classroom): same settings and orders for all their PCs. */
export function Groups({ data, go }: { data: Data; go: (p: string) => void }) {
  const [name, setName] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  async function create(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr("");
    try {
      const g = await api<{ id: string }>("/api/groups", { method: "POST", body: JSON.stringify({ name }) });
      setName(""); data.reload(); go(`/groups/${g.id}`);
    } catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false);
  }
  return (
    <>
      <Header title={termsOf(data).groups} sub="Órdenes y ajustes para muchos ordenadores a la vez" />
      {!data.center && <details className="card fold" open={data.loaded && !data.groups.length}>
        <summary>Nuevo grupo</summary>
        <form className="sheet-form" onSubmit={create}>
          <input aria-label="Nombre del grupo" value={name} maxLength={64} required placeholder={orgOf(data) === "company" ? "p. ej. Inteligencia artificial" : "p. ej. Aula 12"} onChange={(e) => setName(e.target.value)} />
          <button className="btn primary" disabled={busy || !name.trim()}>Crear grupo</button>
          {err && <p className="notice bad">{err}</p>}
        </form>
      </details>}
      {data.loaded && !data.groups.length && <p className="muted center-text">Todavía no hay grupos.</p>}
      <div className="room-grid">
        {data.groups.map((g) => {
          const pcs = data.devices.filter((d) => d.group_id === g.id), on = pcs.filter((d) => data.status[d.id]?.online).length;
          return (
            <button key={g.id} className="card template" onClick={() => go(`/groups/${g.id}`)}>
              <span className="template-icon"><Users size={26} /></span>
              <span className="grow"><strong>{g.name}</strong><small className="muted">{pcs.length} ordenadores · {on} conectados</small></span>
              <ChevronRight size={20} className="muted" />
            </button>
          );
        })}
      </div>
    </>
  );
}

type Order = { id?: string; device_id: string; status: string; error?: string };
type Action = "SHUTDOWN" | "RESTART" | "SLEEP" | "LOCK" | "UNLOCK" | "DELETE";
const ASK: Record<Action, { title: string; text: string; danger?: boolean }> = {
  SHUTDOWN: { title: "¿Apagar todos?", text: "Los programas abiertos pueden perder el trabajo que no esté guardado.", danger: true },
  RESTART: { title: "¿Reiniciar todos?", text: "Los programas abiertos pueden perder el trabajo que no esté guardado." },
  SLEEP: { title: "¿Suspender todos?", text: "Para despertarlos habrá que usar el teclado o el ratón de cada uno." },
  LOCK: { title: "¿Bloquear todos?", text: "No se podrán usar hasta que los desbloquees desde aquí. No se cierra nada.", danger: true },
  UNLOCK: { title: "¿Desbloquear todos?", text: "Se podrán usar otra vez (respetando horarios, si los hay)." },
  DELETE: { title: "¿Eliminar el grupo?", text: "Los ordenadores conservan sus ajustes actuales y quedan sin grupo.", danger: true },
};
const STATUS: Record<string, string> = { SENT: "Enviada", RECEIVED: "Recibida", EXECUTING: "Ejecutando", COMPLETED: "Hecho", FAILED: "Falló", EXPIRED: "Sin respuesta", PENDING: "Pendiente" };

export function GroupDetail({ data, id, go }: { data: Data; id: string; go: (p: string) => void }) {
  const group = data.groups.find((g) => g.id === id);
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [picked, setPicked] = useState<Set<string> | null>(null); // non-null while choosing members
  const [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const [pairing, setPairing] = useState(false);
  if (!group) return <><Header title="Grupo" back /><p className="muted center-text">{data.loaded ? "Ese grupo ya no existe." : "Cargando…"}</p></>;
  const pcs = data.devices.filter((d) => d.group_id === id);
  const post = <T,>(path: string, body: object, method = "POST") => api<T>(`/api/groups/${id}${path}`, { method, body: JSON.stringify(body) });
  const failedText = (n: number) => (n ? ` ${n} no lo han recibido: vuelve a intentarlo.` : "");

  async function run(task: () => Promise<void>) {
    setBusy(true); setErr(""); setMsg("");
    try { await task(); data.reload(); } catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false); setConfirm(null);
  }

  /** The API only knows the orders were sent: ask again a few times for what each PC answered. */
  async function follow(list: Order[]) {
    const ids = list.filter((o) => o.status === "SENT").map((o) => o.id!);
    for (let i = 0; i < 5 && ids.length; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const found: { id: string; status: string; error: string | null }[] = [];
      for (let k = 0; k < ids.length; k += 100) {
        const { data: part } = await supabase.from("commands").select("id,status,error").in("id", ids.slice(k, k + 100));
        found.push(...(part ?? []));
      }
      list = list.map((o) => { const f = found.find((x) => x.id === o.id); return f ? { ...o, status: f.status, error: f.error ?? undefined } : o; });
      setOrders(list);
      if (found.every((f) => ["COMPLETED", "FAILED", "EXPIRED"].includes(f.status))) break;
    }
  }

  function accept(a: Action) {
    run(async () => {
      if (a === "DELETE") { await post("", {}, "DELETE"); go("/groups"); }
      else if (a === "LOCK" || a === "UNLOCK") {
        const r = await post<{ applied: number; failed: number }>("/settings", { locked: a === "LOCK" }, "PATCH");
        setMsg(`${a === "LOCK" ? "Bloqueo" : "Desbloqueo"} guardado en ${r.applied} ordenadores.${failedText(r.failed)}`);
      } else {
        const r = await post<{ results: Order[] }>("/commands", { operation: a, confirm: true });
        setOrders(r.results); follow(r.results);
      }
    });
  }

  function saveMembers() {
    run(async () => {
      const add = data.devices.filter((d) => picked!.has(d.id) && d.group_id !== id).map((d) => d.id);
      const remove = pcs.filter((d) => !picked!.has(d.id)).map((d) => d.id);
      const r = await post<{ applied: number; failed: number }>("/devices", { add, remove });
      setPicked(null); setMsg(`Grupo actualizado.${failedText(r.failed)}`);
    });
  }

  const all: [Action, string, typeof Power][] = [["SHUTDOWN", "Apagar", Power], ["RESTART", "Reiniciar", RotateCw], ["SLEEP", "Suspender", Moon], ["LOCK", "Bloquear", Lock], ["UNLOCK", "Desbloquear", LockOpen], ["DELETE", "Eliminar grupo", Trash2]];
  const buttons = all.filter(([a]) => a !== "DELETE"); // deleting the classroom is set apart below, admin only
  const done = orders.filter((o) => o.status === "COMPLETED").length;

  return (
    <>
      <Header title={group.name} back sub={`${pcs.length} ordenadores · ${pcs.filter((d) => data.status[d.id]?.online).length} conectados`} />
      <div className="group-layout">
      <div className="group-side">
      <div className="actions-grid">
        {buttons.map(([a, label, Icon]) => (
          <button key={a} className={`action ${ASK[a].danger ? "danger" : ""}`} disabled={busy || (a !== "DELETE" && !pcs.length)} onClick={() => setConfirm(a)}>
            <Icon size={26} /><span>{label}</span>
          </button>
        ))}
      </div>
      <OpenLink disabled={!pcs.length} sub="La misma web en todos los ordenadores encendidos" send={async (url, browser) => {
        const r = await post<{ results: Order[] }>("/commands", { operation: "OPEN_URL", params: { url, browser } });
        setOrders(r.results); follow(r.results);
        const sent = r.results.filter((o) => o.status !== "FAILED").length;
        return `Enviado a ${sent} de ${r.results.length} ordenadores. Abajo ves cuántos lo han abierto.`;
      }} />
      <button className="card apps-entry" onClick={() => go(`/groups/${id}/settings`)}>
        <SlidersHorizontal size={24} className="accent" />
        <span className="grow"><strong>Ajustes del grupo</strong><small className="muted">Horarios, webs, modo estudio y juegos para todos</small></span>
        <ChevronRight size={20} className="muted" />
      </button>
      {!data.center && <button className="card apps-entry" onClick={() => setPairing(true)}>
        <KeyRound size={24} className="accent" />
        <span className="grow"><strong>Código de vinculación</strong><small className="muted">Un solo código para vincular varios ordenadores nuevos</small></span>
        <ChevronRight size={20} className="muted" />
      </button>}
      {pairing && <ClassCode groupId={id} name={group.name} joined={pcs.length} reload={data.reload} onClose={() => setPairing(false)} />}
      {msg && <p className="notice ok" role="status">{msg}</p>}
      {err && <p className="notice bad">{err}</p>}
      {!data.center && <button className="btn danger-outline" disabled={busy} onClick={() => setConfirm("DELETE")}><Trash2 size={18} /> Eliminar {termsOf(data).group}</button>}
      </div>

      <section className="group-pcs">
      <h2 className="section-title">Ordenadores</h2>
      {orders.length > 0 && <p className="muted small" role="status">Última orden: {done} de {orders.length} hechas.</p>}
      {!data.center && <button className="btn spaced" disabled={busy} onClick={() => setPicked(new Set(pcs.map((d) => d.id)))}><Users size={18} /> Elegir ordenadores</button>}
      {!pcs.length && <p className="muted small">Todavía no hay ordenadores en este {termsOf(data).group}.{!data.center && " Pulsa «Elegir ordenadores» o vincula uno con el código."}</p>}
      {pcs.length > 0 && <ul className="card apps-list pc-grid">
        {pcs.map((d) => {
          const o = orders.find((x) => x.device_id === d.id);
          return (
            <li key={d.id}>
              <Dot on={!!data.status[d.id]?.online} />
              <button className="grow link" onClick={() => go(`/devices/${d.id}`)}>{d.name}</button>
              {o && <small className={o.status === "FAILED" || o.status === "EXPIRED" ? "danger-text" : "muted"}>{o.error ? errText(o.error) : STATUS[o.status] ?? o.status}</small>}
            </li>
          );
        })}
      </ul>}
      </section>
      </div>

      {picked && (
        <Sheet title="Elegir ordenadores" onClose={() => setPicked(null)}>
          <p className="muted small">Los que añadas toman todos los ajustes de «{group.name}».</p>
          <button className="btn small" onClick={() => setPicked(new Set([...picked, ...data.devices.filter((d) => !d.group_id).map((d) => d.id)]))}>Marcar todos los que no tienen grupo</button>
          <ul className="apps-list">
            {data.devices.map((d) => (
              <li key={d.id}>
                <label className="grow">
                  <input type="checkbox" checked={picked.has(d.id)} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(d.id); else n.delete(d.id); setPicked(n); }} />
                  {" "}{d.name}
                  {d.group_id && d.group_id !== id && <small className="muted"> · ahora en {data.groups.find((g) => g.id === d.group_id)?.name}</small>}
                </label>
              </li>
            ))}
          </ul>
          <button className="btn primary" disabled={busy} onClick={saveMembers}>{busy ? <span className="spinner" /> : "Guardar"}</button>
        </Sheet>
      )}
      {confirm && (
        <Sheet title={ASK[confirm].title} onClose={() => setConfirm(null)}>
          <p className="muted"><b>{group.name}</b> · {pcs.length} ordenadores. {ASK[confirm].text}</p>
          <button className={`btn ${ASK[confirm].danger ? "danger-fill" : "primary"}`} disabled={busy} onClick={() => accept(confirm)}>
            {busy ? <span className="spinner" /> : confirm in OP_LABEL ? `Sí, ${OP_LABEL[confirm].toLowerCase()}` : "Aceptar"}</button>
          <button className="btn" onClick={() => setConfirm(null)}>Cancelar</button>
        </Sheet>
      )}
    </>
  );
}

/** A code that pairs several new PCs straight into this group. The code is only shown here, once. */
function ClassCode({ groupId, name, joined, reload, onClose }: { groupId: string; name: string; joined: number; reload: () => void; onClose: () => void }) {
  const [uses, setUses] = useState(25);
  const [code, setCode] = useState<{ code: string; expires_at: string; uses: number; before: number } | null>(null);
  const [err, setErr] = useState(""), [note, setNote] = useState(""), [busy, setBusy] = useState(false);
  const path = `/api/groups/${groupId}/pairing-code`;

  async function run(task: () => Promise<void>) {
    setBusy(true); setErr(""); setNote("");
    try { await task(); } catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false);
  }
  const create = (e: FormEvent) => {
    e.preventDefault();
    run(async () => setCode({ ...(await api<{ code: string; expires_at: string; uses: number }>(path, { method: "POST", body: JSON.stringify({ uses }) })), before: joined }));
  };
  const cancel = () => run(async () => { await api(path, { method: "DELETE" }); setCode(null); setNote("Código anulado."); });

  return (
    <Sheet title="Código de vinculación" onClose={onClose}>
      <p className="muted small">{name} · en cada ordenador: <a className="link" href={AGENT_DOWNLOAD} target="_blank" rel="noreferrer">descarga el agente</a> (en Linux, la línea de «Vincular un ordenador»), ábrelo y escribe el código. Entran en el grupo con sus ajustes.</p>
      {code ? (
        <>
          <div className="code-box"><span>{code.code.slice(0, 4)}-{code.code.slice(4)}</span></div>
          <Qr text={code.code} />
          <p className="muted small center-text" role="status">Para {code.uses} ordenadores · caduca a las {new Date(code.expires_at).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })} · vinculados ahora: {Math.max(0, joined - code.before)}</p>
          <p className="muted small">Apúntalo: al cerrar esta ventana no se puede volver a ver.</p>
          <button className="btn" onClick={reload}>Actualizar</button>
        </>
      ) : (
        <form className="sheet-form" onSubmit={create}>
          <label>Cuántos ordenadores<input type="number" required min={1} max={100} value={uses} onChange={(e) => setUses(Number(e.target.value))} /></label>
          <p className="muted small">Válido 8 horas. Crear uno nuevo anula el anterior de este grupo.</p>
          <button className="btn primary" disabled={busy}>{busy ? <span className="spinner" /> : "Generar código"}</button>
        </form>
      )}
      <button className="btn danger-outline" disabled={busy} onClick={cancel}>Anular el código de este grupo</button>
      {note && <p className="notice ok">{note}</p>}
      {err && <p className="notice bad">{err}</p>}
    </Sheet>
  );
}
