import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { ago, type Note } from "./api";
import { lastSeenAlert, markAlertsSeen, type Data } from "./data";
import { CenterRequests } from "./Center";
import { PushSetup } from "./Parental";
import { Header } from "./ui";

export function AlertList({ data, notes, go, newerThan = Infinity }: { data: Data; notes: Note[]; go: (p: string) => void; newerThan?: number }) {
  if (!notes.length) return <p className="muted center-text">{data.loaded ? "No hay alertas. Se activan en el control parental de cada ordenador o en los ajustes del aula." : "Cargando…"}</p>;
  return (
    <ul className="alert-list">
      {notes.map((n) => {
        const pc = data.devices.find((d) => d.id === n.device_id), room = data.groups.find((g) => g.id === pc?.group_id)?.name;
        return (
          <li key={n.id}>
            <button className={`alert ${n.id > newerThan ? "new" : ""}`} disabled={!pc} onClick={() => go(`/devices/${pc!.id}`)}>
              <Bell size={18} aria-hidden />
              <strong>{n.title}</strong>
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
      <CenterRequests data={data} />
      <div className="card alerts-page push-card"><PushSetup /></div>
      {data.groups.length > 0 && (
        <div className="chips">
          {[{ id: "", name: "Todas" }, ...data.groups].map((g) => (
            <button key={g.id} aria-pressed={room === g.id} className={`chip ${room === g.id ? "active" : ""}`} onClick={() => setRoom(g.id)}>{g.name}</button>
          ))}
        </div>
      )}
      <div className="card alerts-page"><AlertList data={data} notes={notes} go={go} newerThan={seen} /></div>
    </>
  );
}
