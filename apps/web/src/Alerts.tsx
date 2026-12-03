import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { ago, api, errText, type Note } from "./api";
import { lastSeenAlert, markAlertsSeen, type Data } from "./data";
import { PushSetup } from "./Parental";
import { Header, Sheet } from "./ui";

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

/** Every alert of the account (the latest 200), one collapsible block per day, filterable by classroom. */
export function Alerts({ data, go }: { data: Data; go: (p: string) => void }) {
  const [room, setRoom] = useState("");
  const [erase, setErase] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const [seen] = useState(lastSeenAlert); // what was already read when the screen opened
  useEffect(() => { if (data.notes.length) markAlertsSeen(data.notes[0].id); }, [data.notes]);
  const inRoom = new Set(data.devices.filter((d) => d.group_id === room).map((d) => d.id));
  const notes = room ? data.notes.filter((n) => n.device_id && inRoom.has(n.device_id)) : data.notes;
  async function eraseAll() {
    setBusy(true); setErr("");
    try { await api("/api/notifications", { method: "DELETE" }); data.reload(); setErase(false); }
    catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false);
  }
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
      {!notes.length && <div className="card alerts-page"><AlertList data={data} notes={notes} go={go} /></div>}
      {notes.length > 0 && byDay(notes).map((d) => (
        <details key={d.key} className="card fold" open={d.label === "Hoy"}>
          <summary>{d.label} <span className="muted">· {d.notes.length} {d.notes.length === 1 ? "alerta" : "alertas"}</span></summary>
          {d.notes.length ? <AlertList data={data} notes={d.notes} go={go} newerThan={seen} /> : <p className="muted center-text">Hoy no hay alertas.</p>}
        </details>
      ))}
      {!data.center && data.notes.length > 0 && <button className="btn danger-outline spaced" onClick={() => { setErr(""); setErase(true); }}>Borrar todas las alertas</button>}
      {erase && (
        <Sheet title="¿Borrar todas las alertas?" onClose={() => setErase(false)}>
          <p className="muted">Se borran las de todos los ordenadores y aulas, también para los profesores. No se pueden recuperar.</p>
          {err && <p className="notice bad">{err}</p>}
          <button className="btn danger-fill" disabled={busy} onClick={eraseAll}>{busy ? <span className="spinner" /> : "Borrar"}</button>
          <button className="btn" onClick={() => setErase(false)}>Cancelar</button>
        </Sheet>
      )}
    </>
  );
}
