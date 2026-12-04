import { useEffect, useRef, useState } from "react";
import { Bell, Maximize, Volume2, VolumeX } from "lucide-react";
import { ago, pct, type Device, type Note } from "./api";
import { termsOf, type Data } from "./data";
import { AlertList } from "./Alerts";
import { pushLevel } from "./Parental";
import { Header, Panel } from "./ui";

const HOT_MS = 15 * 60_000; // a PC with an alert this recent is highlighted

/** PCs by classroom/department, unassigned last; a PC with a recent alert is marked hot. */
export function watchGroups(data: Pick<Data, "devices" | "groups" | "notes">, noGroup: string, now = Date.now()) {
  const hot = new Set(data.notes.filter((n) => n.device_id && now - Date.parse(n.created_at) < HOT_MS).map((n) => n.device_id));
  const tile = (d: Device) => ({ device: d, hot: hot.has(d.id) });
  const out = data.groups.map((g) => ({ id: g.id, name: g.name, pcs: data.devices.filter((d) => d.group_id === g.id).map(tile) }));
  const loose = data.devices.filter((d) => !d.group_id || !data.groups.some((g) => g.id === d.group_id)).map(tile);
  if (loose.length) out.push({ id: "", name: noGroup, pcs: loose });
  return out.filter((g) => g.pcs.length);
}

/** A screen to leave open on the office computer: every PC live, today's alerts beside, a beep when a new one arrives. */
export function Watch({ data, go }: { data: Data; go: (p: string) => void }) {
  const t = termsOf(data);
  const [sound, setSound] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const lastId = useRef<number | null>(null);
  const pushHere = useRef(false); // this browser already gets system notifications by push: don't show them twice
  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.ready.then((r) => r.pushManager.getSubscription())
      .then((s) => { pushHere.current = !!s && pushLevel() !== "none"; }).catch(() => {});
  }, []);

  useEffect(() => {
    const top = data.notes[0]?.id ?? 0;
    if (lastId.current === null) { if (data.loaded) lastId.current = top; return; } // what was there on opening is not new
    const fresh = data.notes.filter((n) => n.id > lastId.current!);
    lastId.current = Math.max(lastId.current, top);
    if (!fresh.length) return;
    if (sound && audio.current) beep(audio.current);
    if (document.hidden && !pushHere.current && "Notification" in window && Notification.permission === "granted")
      for (const n of fresh.slice(0, 3)) new Notification(n.title, { body: n.body, tag: `pcc-${n.id}` });
  }, [data.notes, data.loaded, sound]);

  function toggleSound() {
    if (!sound) {
      audio.current ??= new AudioContext(); // created on a click, so the browser lets it play
      audio.current.resume().catch(() => {});
      beep(audio.current);
      if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {});
    }
    setSound(!sound);
  }

  const groups = watchGroups(data, `Sin ${t.group}`);
  const on = data.devices.filter((d) => data.status[d.id]?.online).length;
  const today = new Date().toDateString();
  const todays: Note[] = data.notes.filter((n) => new Date(n.created_at).toDateString() === today);

  return (
    <div className="watch">
      <Header title="Vigilancia" sub="Todo en directo. Déjala abierta en el ordenador de la oficina."
        right={<div className="watch-actions">
          <button className={`btn small ${sound ? "primary" : ""}`} onClick={toggleSound} aria-pressed={sound}>
            {sound ? <Volume2 size={16} aria-hidden /> : <VolumeX size={16} aria-hidden />}{sound ? "Sonido activado" : "Activar sonido"}</button>
          {document.fullscreenEnabled && <button className="btn small" onClick={() => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()}>
            <Maximize size={16} aria-hidden />Pantalla completa</button>}
        </div>} />
      <div className="watch-stats">
        <span><b>{on}</b> de {data.devices.length} encendidos</span>
        <span><b>{data.devices.length - on}</b> apagados</span>
        <span className={todays.length ? "warn" : ""}><b>{todays.length}</b> {todays.length === 1 ? "alerta hoy" : "alertas hoy"}</span>
      </div>
      <div className="dash-grid">
        <div className="watch-groups">
          {!data.loaded ? <p className="muted">Cargando…</p> : !groups.length ? <div className="card panel"><p className="muted">Todavía no hay ordenadores vinculados.</p></div> : groups.map((g) => (
            <Panel key={g.id || "none"} title={g.name} sub={`${g.pcs.filter((p) => data.status[p.device.id]?.online).length} de ${g.pcs.length} encendidos`}>
              <ul className="watch-tiles">{g.pcs.map(({ device: d, hot }) => {
                const s = data.status[d.id], live = !!s?.online;
                return (
                  <li key={d.id}>
                    <button className={`watch-tile ${live ? "on" : ""} ${hot ? "hot" : ""}`} onClick={() => go(`/devices/${d.id}`)}>
                      <span className={`dot ${live ? "on" : ""}`} aria-hidden />
                      <strong>{d.name}</strong>
                      <small className="muted">{live ? (s?.cpu_percent != null ? `CPU ${pct(s.cpu_percent)}` : "Encendido") : `Apagado · ${ago(s?.last_seen_at ?? null)}`}</small>
                      {hot && <Bell size={14} className="watch-bell" aria-label="Alerta reciente" />}
                    </button>
                  </li>
                );
              })}</ul>
            </Panel>
          ))}
        </div>
        <Panel title="Alertas de hoy" className="alerts-panel" action={<button className="btn small" onClick={() => go("/alerts")}>Ver todas</button>}>
          {todays.length ? <AlertList data={data} notes={todays} go={go} limit={30} /> : <p className="muted center-text">Hoy no hay alertas.</p>}
        </Panel>
      </div>
    </div>
  );
}

function beep(ctx: AudioContext) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = 880;
  g.gain.setValueAtTime(0.0001, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.4);
  o.connect(g).connect(ctx.destination);
  o.start(); o.stop(ctx.currentTime + 0.45);
}
