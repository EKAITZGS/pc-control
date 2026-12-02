import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { ago, OP_LABEL, supabase, type Note } from "./api";
import { lastSeenAlert, markAlertsSeen, type Data } from "./data";
import { PushSetup } from "./Parental";
import { Header } from "./ui";

export function AlertList({ data, notes, go, newerThan = Infinity, limit = Infinity }: { data: Data; notes: Note[]; go: (p: string) => void; newerThan?: number; limit?: number }) {
  if (!notes.length) return <p className="muted center-text">{data.loaded ? "No hay alertas. Se activan en el control parental de cada ordenador o en los ajustes del aula." : "Cargando…"}</p>;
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

/** Every alert of the account (the latest 200), filterable by classroom. */
export function Alerts({ data, go }: { data: Data; go: (p: string) => void }) {
  const [room, setRoom] = useState("");
  const [seen] = useState(lastSeenAlert); // what was already read when the screen opened
  useEffect(() => { if (data.notes.length) markAlertsSeen(data.notes[0].id); }, [data.notes]);
  const inRoom = new Set(data.devices.filter((d) => d.group_id === room).map((d) => d.id));
  const notes = room ? data.notes.filter((n) => n.device_id && inRoom.has(n.device_id)) : data.notes;
  return (
    <>
      <Header title="Alertas" sub="Las 200 más recientes" />
      <div className="card alerts-page push-card"><PushSetup /></div>
      {data.groups.length > 0 && (
        <div className="chips">
          {[{ id: "", name: "Todas" }, ...data.groups].map((g) => (
            <button key={g.id} aria-pressed={room === g.id} className={`chip ${room === g.id ? "active" : ""}`} onClick={() => setRoom(g.id)}>{g.name}</button>
          ))}
        </div>
      )}
      <div className="card alerts-page"><AlertList data={data} notes={notes} go={go} newerThan={seen} /></div>
      {!data.center && <ActivityLog data={data} />}
    </>
  );
}

type Entry = { id: string; at: string; who: string | null; device: string | null; text: string };
const EVENTS: Record<string, string> = {
  LIVE_VIEW: "vio la pantalla en directo", PARENTAL_SETTINGS: "cambió el control parental", TEACHER_ROOMS: "cambió las aulas de un profesor",
  DEVICE_PAIRED: "vinculó un ordenador", DEVICE_UNLINKED: "desvinculó un ordenador",
};

/** Who did what (owner only: activity_logs and the actor of each order are readable just by the account). */
function ActivityLog({ data }: { data: Data }) {
  const [rows, setRows] = useState<Entry[] | null>(null), [me, setMe] = useState(""), [failed, setFailed] = useState(false);
  useEffect(() => {
    (async () => {
      setMe((await supabase.auth.getSession()).data.session?.user.id ?? "");
      const [logs, cmds] = await Promise.all([
        supabase.from("activity_logs").select("id,device_id,event,details,created_at").order("created_at", { ascending: false }).limit(50),
        supabase.from("commands").select("id,device_id,operation,actor_id,created_at").not("actor_id", "is", null).order("created_at", { ascending: false }).limit(50),
      ]);
      if (logs.error || cmds.error) throw new Error("load");
      const a: Entry[] = (logs.data ?? []).map((l) => ({ id: l.id, at: l.created_at, who: (l.details as { actor_id?: string } | null)?.actor_id ?? null,
        device: l.device_id, text: EVENTS[l.event] ?? l.event }));
      const b: Entry[] = (cmds.data ?? []).map((c) => ({ id: c.id, at: c.created_at, who: c.actor_id, device: c.device_id, text: `mandó «${OP_LABEL[c.operation] ?? c.operation}»` }));
      setRows([...a, ...b].sort((x, y) => y.at.localeCompare(x.at)).slice(0, 50));
    })().catch(() => setFailed(true));
  }, []);
  const name = (id: string | null) => !id ? "Alguien" : id === me ? "Tú" : data.teachers.find((t) => t.member_id === id)?.name ?? "Un profesor que ya no está";
  return (
    <section className="card alerts-page">
      <h2>Registro de actividad</h2>
      <p className="muted small">Quién mandó órdenes, vio pantallas o cambió ajustes. Solo lo ves tú.</p>
      {failed ? <p className="notice bad">No se pudo cargar el registro. Recarga la página.</p> : !rows ? <p className="muted center-text">Cargando…</p> : !rows.length ? <p className="muted center-text">Todavía no hay actividad registrada.</p> : (
        <ul className="activity-list">{rows.map((r) => (
          <li key={r.id}><strong>{name(r.who)}</strong> {r.text}{r.device ? <> en <b>{data.devices.find((d) => d.id === r.device)?.name ?? "un ordenador"}</b></> : null}
            <small className="muted"> · {ago(r.at)}</small></li>
        ))}</ul>
      )}
    </section>
  );
}
