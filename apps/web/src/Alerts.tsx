import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { ago, api, errText, OP_LABEL, supabase, type Note } from "./api";
import { lastSeenAlert, markAlertsSeen, type Data } from "./data";
import { PushSetup } from "./Parental";
import { Header, Sheet } from "./ui";

export function AlertList({ data, notes, go, newerThan = Infinity, limit = Infinity }: { data: Data; notes: Note[]; go: (p: string) => void; newerThan?: number; limit?: number }) {
  if (!notes.length) return <p className="muted center-text">{data.loaded ? "No hay alertas. Se activan en los ajustes de cada ordenador o de cada grupo." : "Cargando…"}</p>;
  // The same alert repeated (e.g. several unlock attempts) is one row with a counter; notes arrive newest first.
  const rows: { n: Note; count: number }[] = [], at = new Map<string, number>();
  for (const n of notes) {
    const k = `${n.device_id}|${n.title}|${n.body}`, i = at.get(k);
    if (i === undefined) { at.set(k, rows.length); rows.push({ n, count: 1 }); } else rows[i].count++;
  }
  return (
    <ul className="alert-list">
      {rows.slice(0, limit).map(({ n, count }) => {
        const pc = data.devices.find((d) => d.id === n.device_id), room = data.groups.find((g) => g.id === pc?.group_id)?.name;
        return (
          <li key={n.id}>
            <button className={`alert ${n.id > newerThan ? "new" : ""}`} disabled={!pc} onClick={() => go(`/devices/${pc!.id}`)}>
              <Bell size={18} aria-hidden />
              <strong>{n.title}{count > 1 && <em className="count"> ×{count}</em>}</strong>
              <span>{n.body}</span>
              <small className="muted">{[room, ago(n.created_at)].filter(Boolean).join(" · ")}</small>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Notes (newest first) split by the phone's calendar day. "Hoy" is always first, even when empty. */
export function byDay(notes: Note[], now = new Date()) {
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString();
  const days = new Map<string, Note[]>([[now.toDateString(), []]]);
  for (const n of notes) {
    const k = new Date(n.created_at).toDateString();
    if (!days.has(k)) days.set(k, []);
    days.get(k)!.push(n);
  }
  return [...days].map(([k, list]) => ({ key: k, notes: list,
    label: k === now.toDateString() ? "Hoy" : k === yesterday ? "Ayer" : new Date(k).toLocaleDateString("es-ES", { weekday: "short", day: "numeric", month: "short" }) }));
}

/** Asks before erasing, then calls the API. */
function EraseButton({ label, title, text, path, done }: { label: string; title: string; text: string; path: string; done: () => void }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  async function erase() {
    setBusy(true); setErr("");
    try { await api(path, { method: "DELETE" }); setOpen(false); done(); } catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false);
  }
  return (
    <>
      <button className="btn small danger-outline" onClick={() => { setErr(""); setOpen(true); }}>{label}</button>
      {open && (
        <Sheet title={title} onClose={() => setOpen(false)}>
          <p className="muted">{text}</p>
          {err && <p className="notice bad">{err}</p>}
          <button className="btn danger-fill" disabled={busy} onClick={erase}>{busy ? <span className="spinner" /> : "Borrar"}</button>
          <button className="btn" onClick={() => setOpen(false)}>Cancelar</button>
        </Sheet>
      )}
    </>
  );
}

/** Every alert of the account (the latest 200), one collapsible block per day, filterable by classroom. */
export function Alerts({ data, go }: { data: Data; go: (p: string) => void }) {
  const [room, setRoom] = useState("");
  const [seen] = useState(lastSeenAlert); // what was already read when the screen opened
  useEffect(() => { if (data.notes.length) markAlertsSeen(data.notes[0].id); }, [data.notes]);
  const inRoom = new Set(data.devices.filter((d) => d.group_id === room).map((d) => d.id));
  const notes = room ? data.notes.filter((n) => n.device_id && inRoom.has(n.device_id)) : data.notes;
  return (
    <>
      <Header title="Alertas" sub="Hoy y días anteriores" />
      <div className="card alerts-page push-card"><PushSetup /></div>
      {data.groups.length > 0 && (
        <div className="chips">
          {[{ id: "", name: "Todas" }, ...data.groups].map((g) => (
            <button key={g.id} aria-pressed={room === g.id} className={`chip ${room === g.id ? "active" : ""}`} onClick={() => setRoom(g.id)}>{g.name}</button>
          ))}
        </div>
      )}
      {!notes.length ? <div className="card alerts-page"><AlertList data={data} notes={notes} go={go} /></div> : byDay(notes).map((d) => (
        <details key={d.key} className="card fold" open={d.label === "Hoy"}>
          <summary>{d.label} <span className="muted">· {d.notes.length} {d.notes.length === 1 ? "alerta" : "alertas"}</span></summary>
          {d.notes.length ? <AlertList data={data} notes={d.notes} go={go} newerThan={seen} /> : <p className="muted center-text">Hoy no hay alertas.</p>}
        </details>
      ))}
      {!data.center && notes.length > 0 && <div className="erase-row">{room ? (() => { const name = data.groups.find((g) => g.id === room)?.name ?? "este grupo"; return (
        <EraseButton key={room} label={`Borrar las alertas de ${name}`} title={`¿Borrar las alertas de ${name}?`} path={`/api/notifications?group_id=${room}`} done={data.reload}
          text={`Se borran las de los ordenadores de ${name}, también para los miembros de la organización. Las de otros grupos se quedan. No se pueden recuperar.`} />); })() : (
        <EraseButton label="Borrar todas las alertas" title="¿Borrar todas las alertas?" path="/api/notifications" done={data.reload}
          text="Se borran las de todos los ordenadores y grupos, también para los miembros de la organización. No se pueden recuperar." />)}</div>}
      {!data.center && <ActivityLog data={data} />}
    </>
  );
}

type Entry = { id: string; at: string; who: string | null; device: string | null; text: string };
const EVENTS: Record<string, string> = {
  LIVE_VIEW: "vio la pantalla en directo", PARENTAL_SETTINGS: "cambió los ajustes de control", TEACHER_ROOMS: "cambió los grupos de un miembro",
  DEVICE_PAIRED: "vinculó un ordenador", SUPPORT_ENTERED: "entró como soporte de PC CONTROL", DEVICE_UNLINKED: "desvinculó un ordenador",
};

/** Who did what (owner only: activity_logs and the actor of each order are readable just by the account). */
function ActivityLog({ data }: { data: Data }) {
  const [rows, setRows] = useState<Entry[] | null>(null), [me, setMe] = useState(""), [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false), [tick, setTick] = useState(0);
  useEffect(() => {
    (async () => {
      // Only today unless older days are asked for: less to download each time.
      const since = all ? "1970-01-01" : new Date(new Date().setHours(0, 0, 0, 0)).toISOString();
      setMe((await supabase.auth.getSession()).data.session?.user.id ?? "");
      const [logs, cmds] = await Promise.all([
        supabase.from("activity_logs").select("id,device_id,event,details,created_at").gte("created_at", since).order("created_at", { ascending: false }).limit(50),
        supabase.from("commands").select("id,device_id,operation,actor_id,created_at").not("actor_id", "is", null).gte("created_at", since).order("created_at", { ascending: false }).limit(50),
      ]);
      if (logs.error || cmds.error) throw new Error("load");
      const a: Entry[] = (logs.data ?? []).map((l) => ({ id: l.id, at: l.created_at, who: (l.details as { actor_id?: string } | null)?.actor_id ?? null,
        device: l.device_id, text: EVENTS[l.event] ?? l.event }));
      const b: Entry[] = (cmds.data ?? []).map((c) => ({ id: c.id, at: c.created_at, who: c.actor_id, device: c.device_id, text: `mandó «${OP_LABEL[c.operation] ?? c.operation}»` }));
      setRows([...a, ...b].sort((x, y) => y.at.localeCompare(x.at)).slice(0, 50));
    })().catch(() => setFailed(true));
  }, [all, tick]);
  const name = (id: string | null) => !id ? "Alguien" : id === me ? "Tú" : data.teachers.find((t) => t.member_id === id)?.name ?? "Alguien que ya no está en la organización";
  return (
    <details className="card fold">
      <summary>Registro de actividad <span className="muted">· {all ? "todos los días" : "hoy"}{rows ? ` · ${rows.length}` : ""}</span></summary>
      <p className="muted small">Quién mandó órdenes, vio pantallas o cambió ajustes. Solo lo ves tú.</p>
      {failed ? <p className="notice bad">No se pudo cargar el registro. Recarga la página.</p> : !rows ? <p className="muted center-text">Cargando…</p> : !rows.length ? <p className="muted center-text">Todavía no hay actividad registrada.</p> : (
        <ul className="activity-list">{rows.map((r) => (
          <li key={r.id}><strong>{name(r.who)}</strong> {r.text}{r.device ? <> en <b>{data.devices.find((d) => d.id === r.device)?.name ?? "un ordenador"}</b></> : null}
            <small className="muted"> · {ago(r.at)}</small></li>
        ))}</ul>
      )}
      <div className="erase-row">
        <button className="btn small" onClick={() => { setRows(null); setAll(!all); }}>{all ? "Solo hoy" : "Ver días anteriores"}</button>
        <EraseButton label="Borrar registro" title="¿Borrar el registro de actividad?" path="/api/activity" done={() => { setRows(null); setTick(tick + 1); }}
          text="Se borra quién hizo cada cosa, de todos los días. Las órdenes y los ajustes no cambian. No se puede recuperar." />
      </div>
    </details>
  );
}
