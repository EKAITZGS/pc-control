import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  AppWindow, CalendarClock, CalendarDays, Check, ChevronRight, Clock, Copy, Cpu, Download, Ellipsis, HardDrive, Info, LogOut,
  MemoryStick, Monitor, MonitorPlay, Rocket, ShieldCheck, Moon, Pencil, Play, Plus, Power, RotateCw, Thermometer, Timer, Trash2, Users,
} from "lucide-react";
import type { Session } from "@supabase/supabase-js";
import {
  AGENT_DOWNLOAD, DAY_SHORT, OP_LABEL, ago, api, diskTotals, errText, gb, issues, osShort, pct, ramPct, runCommand, scheduleText, supabase, uptime,
  type Device, type Group, type MetricPoint, type OpenApp, type Schedule,
} from "./api";
import { lastSeenAlert, useWatch, type Data } from "./data";
import { Bar, Dot, Header, PcArt, Sheet, Spark, Toggle } from "./ui";
import { LiveView, liveSupported } from "./Live";
import { AlertList } from "./Alerts";
import { CenterCard } from "./Center";
import { Qr } from "./Qr";
import { ScanButton } from "./Link";

const OP_ICON = { SHUTDOWN: Power, RESTART: RotateCw, SLEEP: Moon } as const;

// ============================================================ dashboard
export function Dashboard({ data, name, go }: { data: Data; name: string; go: (p: string) => void }) {
  const n = data.devices.length;
  const online = data.devices.filter((d) => data.status[d.id]?.online).length;
  const attention = data.devices.map((d) => ({ d, list: issues(data.status[d.id]) })).filter((x) => x.list.length);
  const seen = lastSeenAlert(), unread = data.notes.filter((x) => x.id > seen).length;
  const today = new Date().toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" });
  return (
    <>
      <Header
        title={`Hola, ${name}`}
        sub={<span className="first-up">{today} · {n === 0 ? "sin ordenadores todavía" : online === n ? "todo conectado" : `${online} de ${n} conectados`}</span>}
        right={!data.center && <button className="btn primary small" aria-label="Añadir ordenador" onClick={() => go("/add")}><Plus size={18} /><span className="only-desktop">Añadir ordenador</span></button>}
      />
      <div className="stats stats-4">
        <Stat tone="on" value={online} label="Conectados" onClick={() => go("/devices?f=on")} />
        <Stat tone="off" value={n - online} label="Desconectados" onClick={() => go("/devices?f=off")} />
        <Stat tone={attention.length ? "warn" : "off"} value={attention.length} label="Con avisos" onClick={() => go("/devices?f=warn")} />
        <Stat tone={unread ? "info" : "off"} value={unread} label="Alertas nuevas" onClick={() => go("/alerts")} />
      </div>
      <div className="chips only-mobile-flex">
        <button className="chip device-chip" onClick={() => go("/monitor")}><Cpu size={16} />Monitorización</button>
        <button className="chip device-chip" onClick={() => go("/automations")}><CalendarClock size={16} />Automatizaciones</button>
      </div>
      <div className="dash-grid">
        <div className="stack">
          {attention.length > 0 && (
            <section className="card list-card attention">
              <h2>Necesitan atención</h2>
              {attention.slice(0, 5).map(({ d, list }) => (
                <button key={d.id} className="pc-row" onClick={() => go(`/devices/${d.id}`)}>
                  <Thermometer size={20} className="amber" />
                  <span className="pc-row-main"><strong>{d.name}</strong><span className="pc-row-sub amber">{list.join(" · ")}</span></span>
                  <ChevronRight size={20} className="muted" />
                </button>
              ))}
            </section>
          )}
          {data.groups.length > 0 && (
            <section>
              <h2>Aulas</h2>
              <div className="room-grid">
                {data.groups.map((g) => {
                  const pcs = data.devices.filter((d) => d.group_id === g.id), up = pcs.filter((d) => data.status[d.id]?.online).length;
                  return (
                    <button key={g.id} className="card room" onClick={() => go(`/groups/${g.id}`)}>
                      <strong>{g.name}</strong>
                      <span className="muted small">{up} de {pcs.length} encendidos</span>
                      <Bar value={pcs.length ? (up / pcs.length) * 100 : 0} />
                    </button>
                  );
                })}
              </div>
            </section>
          )}
          {data.groups.length === 0 && <DeviceList data={data} go={go} title="Tus ordenadores" limit={4} />}
        </div>
        <section className="card alerts-panel">
          <div className="panel-head"><h2>Últimas alertas</h2><button className="link" onClick={() => go("/alerts")}>Ver todas</button></div>
          <AlertList data={data} notes={data.notes} go={go} limit={4} />
        </section>
      </div>
    </>
  );
}

function Stat({ tone, value, label, onClick }: { tone: "on" | "off" | "warn" | "info"; value: number | string; label: string; onClick?: () => void }) {
  return (
    <button className={`card stat stat-${tone}`} onClick={onClick}>
      <span className="stat-label"><span className="stat-dot" />{label}</span>
      <strong>{value}</strong>
    </button>
  );
}

const FILTERS = [["all", "Todos"], ["on", "Conectados"], ["off", "Desconectados"], ["warn", "Con avisos"]] as const;
type Filter = (typeof FILTERS)[number][0];

/** One line of real readings for a PC: live metrics when connected, last contact when not. */
function metricsLine(d: Device, s: Data["status"][string] | undefined) {
  if (!s?.online) return s?.last_seen_at ? `Visto ${ago(s.last_seen_at)}` : "Nunca se ha conectado";
  const up = uptime(s.uptime_seconds), ram = ramPct(s);
  const parts = [s.cpu_percent != null && `CPU ${pct(s.cpu_percent)}`, ram != null && `RAM ${pct(ram)}`,
    s.temperature_c != null && `${Math.round(s.temperature_c)} °C`, up && `encendido ${up}`];
  return parts.filter(Boolean).join(" · ") || osShort(d, s);
}

export function DeviceList({ data, go, title, limit = Infinity, filter: initial = "all" }: { data: Data; go: (p: string) => void; title: string; limit?: number; filter?: Filter }) {
  const [q, setQ] = useState(""), [filter, setFilter] = useState<Filter>(initial);
  // PCs in a classroom live under Aulas (with their room); here only the ones without one.
  const loose = data.devices.filter((d) => !d.group_id), inRooms = data.devices.length - loose.length;
  const pass = (d: Device) => {
    const s = data.status[d.id];
    return filter === "all" || (filter === "on" ? !!s?.online : filter === "off" ? !s?.online : issues(s).length > 0);
  };
  const found = loose.filter((d) => pass(d) && d.name.toLocaleLowerCase("es").includes(q.trim().toLocaleLowerCase("es")));
  const shown = found.slice(0, limit), full = limit === Infinity;
  return (
    <section className="card list-card">
      <h2>{title}</h2>
      {full && loose.length > 1 && (
        <div className="list-tools">
          <div className="chips" role="group" aria-label="Filtrar ordenadores">
            {FILTERS.map(([k, label]) => <button key={k} aria-pressed={filter === k} className={`chip ${filter === k ? "active" : ""}`} onClick={() => setFilter(k)}>{label}</button>)}
          </div>
          {loose.length > 6 && <input className="list-search" type="search" placeholder="Buscar ordenador" aria-label="Buscar ordenador" value={q} onChange={(e) => setQ(e.target.value)} />}
        </div>
      )}
      {loose.length > 0 && shown.length === 0 && <p className="muted center-text">Ningún ordenador coincide.</p>}
      {data.loaded && loose.length === 0 && inRooms > 0 && (
        <div className="empty">
          <Monitor size={40} className="muted" />
          <p>{inRooms === 1 ? "Tu ordenador está" : `Tus ${inRooms} ordenadores están`} en Aulas. Aquí salen los que no están en ningún aula.</p>
          <button className="btn primary" onClick={() => go("/groups")}>Ir a Aulas</button>
        </div>
      )}
      {data.loaded && data.devices.length === 0 && (
        <div className="empty">
          <Monitor size={40} className="muted" />
          <p>Todavía no hay ningún ordenador vinculado.</p>
          {!data.center && <button className="btn primary" onClick={() => go("/add")}><Plus size={18} /> Añadir ordenador</button>}
        </div>
      )}
      {shown.map((d) => {
        const s = data.status[d.id], on = !!s?.online, warn = issues(s);
        return (
          <button key={d.id} className="pc-row" onClick={() => go(`/devices/${d.id}`)}>
            <PcArt online={on} />
            <span className="pc-row-main">
              <strong>{d.name}</strong>
              <span className="pc-row-sub"><Dot on={on} /><span className={on ? "accent" : "muted"}>{on ? "Conectado" : "Desconectado"}</span>
                {warn.length > 0 && <span className="amber"> · {warn[0]}</span>}</span>
              <span className="pc-row-metrics muted">{metricsLine(d, s)}</span>
            </span>
            <ChevronRight size={20} className="muted" />
          </button>
        );
      })}
      {found.length > shown.length && <button className="link more" onClick={() => go("/devices")}>Ver los {found.length} ordenadores</button>}
    </section>
  );
}

export function Devices({ data, go }: { data: Data; go: (p: string) => void }) {
  const n = data.devices.filter((d) => !d.group_id).length;
  const f = new URLSearchParams(location.hash.split("?")[1] ?? "").get("f");
  return (
    <>
      <Header title="Mis ordenadores" sub={`${n} ${n === 1 ? "ordenador" : "ordenadores"}${data.groups.length ? " sin aula" : ""}`}
        right={!data.center && <button className="btn primary small" aria-label="Añadir ordenador" onClick={() => go("/add")}><Plus size={18} /><span className="only-desktop">Añadir ordenador</span></button>} />
      <DeviceList data={data} go={go} title="Ordenadores" filter={FILTERS.some(([k]) => k === f) ? (f as Filter) : "all"} />
    </>
  );
}

// ============================================================ device detail
type Toast = { text: string; tone: "info" | "ok" | "bad" } | null;

function useCommandRunner(device: Device, onDone: () => void) {
  const [toast, setToast] = useState<Toast>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { if (!toast || toast.tone === "info") return; const t = setTimeout(() => setToast(null), 4000); return () => clearTimeout(t); }, [toast]);

  async function run(operation: string, confirm = false) {
    setBusy(operation); setToast({ text: `${OP_LABEL[operation]}: enviando…`, tone: "info" });
    try {
      const c = await runCommand(device.id, operation, { confirm });
      setToast(c.status === "COMPLETED"
        ? { text: ["SHUTDOWN", "RESTART", "SLEEP"].includes(operation) ? `${OP_LABEL[operation]}: Windows lo ha aceptado` : `${OP_LABEL[operation]}: actualizado`, tone: "ok" }
        : { text: `${OP_LABEL[operation]}: ${errText(c.error) || "sin respuesta del ordenador"}`, tone: "bad" });
    } catch (e) {
      setToast({ text: `${OP_LABEL[operation]}: ${errText((e as Error).message)}`, tone: "bad" });
    }
    setBusy(null); onDone();
  }
  return { run, busy, toast };
}

export function DeviceDetail({ data, id, go }: { data: Data; id: string; go: (p: string) => void }) {
  const device = data.devices.find((d) => d.id === id);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  if (!device) return <><Header title="Ordenador" back /><p className="muted center-text">{data.loaded ? "Este ordenador ya no está vinculado." : "Cargando…"}</p></>;
  return <DeviceDetailInner data={data} device={device} go={go} confirm={confirm} setConfirm={setConfirm} menu={menu} setMenu={setMenu} />;
}

function DeviceDetailInner({ data, device, go, confirm, setConfirm, menu, setMenu }: {
  data: Data; device: Device; go: (p: string) => void; confirm: string | null; setConfirm: (v: string | null) => void; menu: boolean; setMenu: (v: boolean) => void;
}) {
  const s = data.status[device.id], on = !!s?.online, disk = diskTotals(s);
  const { run, busy, toast } = useCommandRunner(device, data.reload);
  useWatch(device.id, on);
  const [apps, setApps] = useState(false);
  const [screen, setScreen] = useState(false);
  const [launch, setLaunch] = useState(false);
  const sleepOk = s?.system_info?.sleep_supported !== false;

  const room = data.groups.find((g) => g.id === device.group_id)?.name, warn = issues(s), up = uptime(s?.uptime_seconds);
  const power = [
    { op: "SHUTDOWN", label: "Apagar", icon: <Power size={22} />, danger: true, disabled: !on },
    { op: "RESTART", label: "Reiniciar", icon: <RotateCw size={22} />, disabled: !on },
    { op: "SLEEP", label: "Suspender", icon: <Moon size={22} />, disabled: !on || !sleepOk },
  ];
  const tools = [
    { key: "apps", title: "Aplicaciones abiertas", sub: "Ver qué está abierto y cerrarlo", icon: <AppWindow size={22} />, disabled: !on, onClick: () => setApps(true) },
    { key: "launch", title: "Abrir aplicación", sub: "Un programa de su menú Inicio", icon: <Rocket size={22} />, disabled: !on, onClick: () => setLaunch(true) },
    { key: "parental", title: "Control parental", sub: "Bloqueo, juegos, webs y avisos", icon: <ShieldCheck size={22} />, disabled: false, onClick: () => go(`/parental/${device.id}`) },
  ];

  return (
    <>
      <Header title={device.name} back sub={room ? `Aula ${room}` : undefined}
        right={<button className="icon-btn" aria-label="Opciones" onClick={() => setMenu(true)}><Ellipsis size={22} /></button>} />
      <div className="detail-grid">
        <div className="stack">
          <div className="card hero-card">
            <PcArt online={on} big />
            <div className="hero-info">
              <p className="hero-status"><Dot on={on} /><span className={on ? "accent" : "muted"}>{on ? "Conectado" : `Desconectado · visto ${ago(s?.last_seen_at ?? null)}`}</span></p>
              <p className="muted small">{osShort(device, s)}{on && up ? ` · encendido ${up}` : ""}</p>
              {s?.system_info?.cpu_model && <p className="muted small">{s.system_info.cpu_model}</p>}
              {warn.length > 0 && <p className="notice warn-notice"><Thermometer size={16} /> {warn.join(" · ")}</p>}
            </div>
          </div>
          <div className="primary-actions">
            <button className="btn primary" disabled={!on} onClick={() => setScreen(true)}><MonitorPlay size={20} />Ver pantalla</button>
            <button className="btn" onClick={() => go(`/monitor/${device.id}`)}><Cpu size={20} />Monitorizar</button>
          </div>
          <section className="card tool-list">
            {tools.map((t) => (
              <button key={t.key} className="tool-row" disabled={t.disabled} onClick={t.onClick}>
                <span className="tool-icon accent">{t.icon}</span>
                <span className="grow"><strong>{t.title}</strong><small className="muted">{t.sub}</small></span>
                <ChevronRight size={18} className="muted" />
              </button>
            ))}
          </section>
          <section className="card power-card">
            <h2>Energía</h2>
            <div className="power-row">
              {power.map((a) => (
                <button key={a.op} className={`action ${a.danger ? "danger" : ""}`} disabled={a.disabled || !!busy} onClick={() => setConfirm(a.op)}>
                  {busy === a.op ? <span className="spinner" /> : a.icon}<span>{a.label}</span>
                </button>
              ))}
            </div>
            {!on && <p className="muted small">El ordenador tiene que estar encendido y conectado para recibir órdenes.</p>}
          </section>
        </div>
        <div className="card metrics-card">
          <div className="panel-head"><h2>Hardware</h2>
            <button className="icon-btn" aria-label="Actualizar datos" disabled={!on || !!busy} onClick={() => run("GET_STATUS")}>{busy === "GET_STATUS" ? <span className="spinner" /> : <RotateCw size={18} />}</button></div>
          <MetricRow label="CPU" value={on ? pct(s?.cpu_percent) : "—"} bar={on ? s?.cpu_percent ?? null : null} side={on ? pct(s?.cpu_percent) : ""} />
          <MetricRow label="RAM" value={on && s?.ram_total_bytes ? `${gb(s.ram_used_bytes).replace(" GB", "")} / ${gb(s.ram_total_bytes)}` : "—"} bar={on ? ramPct(s) : null} side={on ? pct(ramPct(s)) : ""} />
          <MetricRow label="Temperatura CPU" value={s?.temperature_c != null ? `${Math.round(s.temperature_c)} °C` : "Sensor no disponible"} />
          <MetricRow label="Temperatura GPU" value={s?.gpu_temperature_c != null ? `${Math.round(s.gpu_temperature_c)} °C` : "Sensor no disponible"} />
          {(s?.disks ?? []).map((d) => {
            const used = d.total_bytes ? ((d.total_bytes - d.free_bytes) / d.total_bytes) * 100 : null;
            return <MetricRow key={d.name} label={`Disco ${d.name.replace(/\\$/, "")}`} value={`${gb(d.free_bytes)} libres de ${gb(d.total_bytes)}`} bar={used} side={pct(used)} />;
          })}
          {!s?.disks?.length && <MetricRow label="Almacenamiento" value={disk ? gb(disk.total) : "—"} bar={disk?.pct ?? null} side={disk ? pct(disk.pct) : ""} />}
          <p className="muted small">{on ? "Datos en vivo mientras tienes esta pantalla abierta." : "Últimos datos recibidos; pueden estar desactualizados."}</p>
        </div>
      </div>
      {apps && <AppsSheet device={device} onClose={() => setApps(false)} />}
      {screen && <ScreenSheet device={device} onClose={() => setScreen(false)} />}
      {launch && <LaunchSheet device={device} onClose={() => setLaunch(false)} />}

      {toast && <div className={`toast ${toast.tone}`} role="status">{toast.tone === "ok" && <Check size={18} />}{toast.text}</div>}

      {confirm && (
        <Sheet title={`¿${OP_LABEL[confirm]} ${device.name}?`} onClose={() => setConfirm(null)}>
          <p className="muted">{confirm === "SLEEP" ? "El ordenador se suspenderá. Para despertarlo tendrás que usar el teclado o el ratón."
            : "Los programas abiertos pueden perder el trabajo que no esté guardado. Windows puede pedir confirmación si alguna aplicación lo bloquea."}</p>
          <button className={`btn ${confirm === "SHUTDOWN" ? "danger-fill" : "primary"}`} onClick={() => { const op = confirm; setConfirm(null); run(op, true); }}>
            Sí, {OP_LABEL[confirm].toLowerCase()}
          </button>
          <button className="btn" onClick={() => setConfirm(null)}>Cancelar</button>
        </Sheet>
      )}
      {menu && <DeviceMenu admin={!data.center} groups={data.groups} device={device} onClose={() => setMenu(false)} go={go} reload={data.reload} />}
    </>
  );
}

/** View-only live video of the PC's screen. There is no way to send clicks or keys. */
function ScreenSheet({ device, onClose }: { device: Device; onClose: () => void }) {
  return (
    <Sheet title="Pantalla en directo" onClose={onClose}>
      <p className="muted small">{device.name} · solo ver, no se puede manejar. Al cerrar, el PC deja de enviar vídeo.</p>
      {liveSupported ? <LiveView deviceId={device.id} name={device.name} />
        : <p className="notice bad">Este navegador no puede reproducir el directo. Actualiza el móvil o usa Chrome o Safari recientes.</p>}
    </Sheet>
  );
}

type Shortcut = { id: string; name: string; icon: string | null };

/** Opens apps from the PC's Start menu. The PC only accepts ids from its own list, never a path or a command. */
function LaunchSheet({ device, onClose }: { device: Device; onClose: () => void }) {
  const [list, setList] = useState<Shortcut[] | null>(null);
  const [q, setQ] = useState(""), [err, setErr] = useState(""), [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    runCommand(device.id, "LIST_SHORTCUTS")
      .then((c) => c.status === "COMPLETED" ? setList((c.result?.apps as Shortcut[]) ?? []) : setErr(errText(c.error) || "El ordenador no respondió"))
      .catch((e) => setErr(errText((e as Error).message)));
  }, [device.id]);

  async function open(s: Shortcut) {
    setBusy(s.id); setNote(""); setErr("");
    try {
      const c = await runCommand(device.id, "LAUNCH_APP", { params: { id: s.id } });
      if (c.status === "COMPLETED") setNote(`${s.name} abierta en el PC`); else setErr(errText(c.error) || "El ordenador no respondió");
    } catch (e) { setErr(errText((e as Error).message)); }
    setBusy(null);
  }
  const shown = list?.filter((s) => s.name.toLocaleLowerCase("es").includes(q.trim().toLocaleLowerCase("es")));

  return (
    <Sheet title="Abrir aplicación" onClose={onClose}>
      <p className="muted small">{device.name} · programas de su menú Inicio.</p>
      {list && <input className="launch-search" type="search" placeholder="Buscar" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar aplicación" />}
      {list === null && !err && <div className="apps-loading"><span className="spinner" /> Leyendo el menú Inicio…</div>}
      {err && <p className="notice bad">{err}</p>}
      {note && <p className="notice ok">{note}</p>}
      {shown?.length === 0 && <p className="muted center-text">No hay ninguna con ese nombre.</p>}
      <ul className="apps-list">
        {shown?.map((s) => (
          <li key={s.id}>
            {s.icon ? <img className="app-badge" src={`data:image/png;base64,${s.icon}`} alt="" />
              : <span className="app-badge" aria-hidden>{s.name.slice(0, 1).toUpperCase()}</span>}
            <span className="grow"><strong>{s.name}</strong></span>
            <button className="btn small" disabled={busy !== null} onClick={() => open(s)}>{busy === s.id ? <span className="spinner" /> : "Abrir"}</button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

function AppsSheet({ device, onClose }: { device: Device; onClose: () => void }) {
  const [apps, setApps] = useState<OpenApp[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const [stuck, setStuck] = useState<OpenApp | null>(null);   // normal close didn't work → offer force
  const [confirmForce, setConfirmForce] = useState<OpenApp | null>(null);
  const [note, setNote] = useState("");

  async function load() {
    setErr(""); setApps(null);
    try {
      const c = await runCommand(device.id, "LIST_APPS");
      if (c.status !== "COMPLETED") return setErr(errText(c.error) || "El ordenador no respondió");
      setApps(((c.result?.apps as OpenApp[]) ?? []).sort((a, b) => b.memory_bytes - a.memory_bytes));
    } catch (e) { setErr(errText((e as Error).message)); }
  }
  useEffect(() => { load(); }, [device.id]);

  async function close(app: OpenApp, force: boolean) {
    setBusy(app.pid); setNote(""); setStuck(null);
    try {
      const c = await runCommand(device.id, "CLOSE_APP", { params: { pid: app.pid, force }, confirm: force });
      const r = c.result as { closed?: boolean; reason?: string } | undefined;
      if (c.status !== "COMPLETED") setNote(errText(c.error) || "El ordenador no respondió");
      else if (r?.closed) { setApps((l) => l?.filter((a) => a.pid !== app.pid) ?? null); setNote(`${label(app)} cerrada`); }
      else setStuck(app); // probably showing "¿Guardar cambios?" on the PC
    } catch (e) { setNote(errText((e as Error).message)); }
    setBusy(null);
  }
  const label = (a: OpenApp) => a.description ?? a.name;

  return (
    <Sheet title="Aplicaciones abiertas" onClose={onClose}>
      <div className="apps-head">
        <p className="muted small">{device.name} · como al pulsar la ✕ de la ventana: si hay cambios sin guardar, la app lo preguntará en el PC.</p>
        <button className="icon-btn" aria-label="Actualizar lista" onClick={load} disabled={apps === null && !err}><RotateCw size={18} /></button>
      </div>
      {apps === null && !err && <div className="apps-loading"><span className="spinner" /> Consultando el ordenador…</div>}
      {err && <p className="notice bad">{err}</p>}
      {apps?.length === 0 && <p className="muted center-text">No hay aplicaciones abiertas.</p>}
      {note && <p className="notice ok">{note}</p>}
      <ul className="apps-list">
        {apps?.map((a) => (
          <li key={a.pid}>
            {a.icon ? <img className="app-badge" src={`data:image/png;base64,${a.icon}`} alt="" />
              : <span className="app-badge" aria-hidden>{label(a).slice(0, 1).toUpperCase()}</span>}
            <span className="grow">
              <strong>{label(a)}</strong>
              <small className="muted">{a.title !== label(a) ? `${a.title} · ` : ""}{gb(a.memory_bytes)}</small>
              {stuck?.pid === a.pid && (
                <span className="app-stuck">No se ha cerrado: puede estar preguntando si guardar cambios.
                  <button className="link danger-text" onClick={() => setConfirmForce(a)}>Forzar cierre</button></span>
              )}
            </span>
            <button className="btn small" disabled={busy !== null} onClick={() => close(a, false)}>
              {busy === a.pid ? <span className="spinner" /> : "Cerrar"}
            </button>
          </li>
        ))}
      </ul>
      {confirmForce && (
        <Sheet title={`¿Forzar el cierre de ${label(confirmForce)}?`} onClose={() => setConfirmForce(null)}>
          <p className="muted">Se cerrará al momento y <b>se perderá todo lo que no esté guardado</b> en esa aplicación.</p>
          <button className="btn danger-fill" onClick={() => { const a = confirmForce; setConfirmForce(null); close(a, true); }}>Forzar cierre</button>
          <button className="btn" onClick={() => setConfirmForce(null)}>Cancelar</button>
        </Sheet>
      )}
    </Sheet>
  );
}

function MetricRow({ label, value, bar, side }: { label: string; value: string; bar?: number | null; side?: string }) {
  return (
    <div className="metric-row">
      <div><span className="muted">{label}</span><strong>{value}</strong></div>
      {bar !== undefined && <div className="metric-bar"><Bar value={bar} /><span>{side}</span></div>}
    </div>
  );
}

function DeviceMenu({ admin, device, groups, onClose, go, reload }: { admin: boolean; device: Device; groups: Group[]; onClose: () => void; go: (p: string) => void; reload: () => void }) {
  const [step, setStep] = useState<"menu" | "rename" | "group" | "unlink">("menu");
  const [name, setName] = useState(device.name), [err, setErr] = useState("");
  async function rename(e: FormEvent) {
    e.preventDefault();
    const { error } = await supabase.from("devices").update({ name: name.trim() }).eq("id", device.id);
    if (error) return setErr(error.message);
    reload(); onClose();
  }
  async function move(group: Group | null) {
    try {
      if (group) await api(`/api/groups/${group.id}/devices`, { method: "POST", body: JSON.stringify({ add: [device.id] }) });
      else await api(`/api/groups/${device.group_id}/devices`, { method: "POST", body: JSON.stringify({ remove: [device.id] }) });
      reload(); onClose();
    } catch (e) { setErr(errText((e as Error).message)); }
  }
  async function unlink() {
    try { await api(`/api/devices/${device.id}`, { method: "DELETE" }); reload(); onClose(); go("/devices"); }
    catch (e) { setErr(errText((e as Error).message)); }
  }
  return (
    <Sheet title={step === "rename" ? "Cambiar nombre" : step === "group" ? "Grupo" : step === "unlink" ? `¿Desvincular ${device.name}?` : device.name} onClose={onClose}>
      {step === "menu" && (
        <div className="menu-list">
          <button onClick={() => { onClose(); go(`/monitor/${device.id}`); }}><Cpu size={20} />Ver monitorización</button>
          <button onClick={() => { onClose(); go(`/automations`); }}><CalendarClock size={20} />Automatizaciones</button>
          {admin && <><button onClick={() => setStep("rename")}><Pencil size={20} />Cambiar nombre</button>
          <button onClick={() => setStep("group")}><Users size={20} />Grupo: {groups.find((g) => g.id === device.group_id)?.name ?? "ninguno"}</button>
          <button className="danger-text" onClick={() => setStep("unlink")}><Trash2 size={20} />Desvincular</button></>}
        </div>
      )}
      {step === "rename" && (
        <form onSubmit={rename} className="sheet-form">
          <label>Nombre<input value={name} maxLength={64} required onChange={(e) => setName(e.target.value)} autoFocus /></label>
          <button className="btn primary">Guardar</button>
        </form>
      )}
      {step === "group" && (
        <>
          <p className="muted">Al entrar en un grupo, este PC toma todos sus ajustes.</p>
          <div className="menu-list">
            {groups.filter((g) => g.id !== device.group_id).map((g) => <button key={g.id} onClick={() => move(g)}><Users size={20} />{g.name}</button>)}
            {device.group_id && <button onClick={() => move(null)}><Trash2 size={20} />Sacar del grupo</button>}
            <button onClick={() => { onClose(); go("/groups"); }}><Plus size={20} />Gestionar grupos</button>
          </div>
        </>
      )}
      {step === "unlink" && (
        <>
          <p className="muted">El agente perderá el acceso, se detendrá y sus automatizaciones se desactivarán. Para volver a usarlo habrá que vincularlo de nuevo.</p>
          <button className="btn danger-fill" onClick={unlink}>Desvincular</button>
        </>
      )}
      {err && <p className="notice bad">{err}</p>}
    </Sheet>
  );
}

// ============================================================ monitoring
const RANGES = [["15m", "Ahora"], ["1h", "1 h"], ["6h", "6 h"], ["24h", "24 h"], ["7d", "7 d"]] as const;

export function Monitoring({ data, id, go }: { data: Data; id?: string; go: (p: string) => void }) {
  const device = data.devices.find((d) => d.id === id) ?? data.devices[0];
  const [range, setRange] = useState<string>("1h");
  const [points, setPoints] = useState<MetricPoint[]>([]);
  const [err, setErr] = useState("");
  useWatch(device?.id, !!(device && data.status[device.id]?.online));

  useEffect(() => {
    if (!device) return;
    let alive = true;
    const load = () => api<MetricPoint[]>(`/api/devices/${device.id}/metrics?range=${range}`)
      .then((p) => { if (alive) { setPoints(p); setErr(""); } }).catch((e) => alive && setErr(errText(e.message)));
    load();
    const t = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [device?.id, range]);

  if (!device) return <><Header title="Monitorización" /><div className="card empty"><p>Vincula un ordenador para ver su monitorización.</p><button className="btn primary" onClick={() => go("/add")}>Añadir ordenador</button></div></>;

  const s = data.status[device.id], on = !!s?.online, disk = diskTotals(s);
  const series = (k: keyof Omit<MetricPoint, "ts">) => points.map((p) => ({ ts: p.ts, v: p[k] }));
  const last = points.length ? new Date(points[points.length - 1].ts).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : null;

  return (
    <>
      <Header title="Monitorización" sub={last ? `${device.name} · última lectura ${last}` : device.name} />
      {data.devices.length > 1 && (
        <div className="chips">{data.devices.map((d) => (
          <button key={d.id} className={`chip device-chip ${d.id === device.id ? "selected" : ""}`} onClick={() => go(`/monitor/${d.id}`)}>
            <Dot on={!!data.status[d.id]?.online} />{d.name}
          </button>
        ))}</div>
      )}
      <div className="chips" role="tablist">{RANGES.map(([k, l]) => (
        <button key={k} role="tab" aria-selected={range === k} className={`chip ${range === k ? "active" : ""}`} onClick={() => setRange(k)}>{l}</button>
      ))}</div>
      {err && <p className="notice bad">{err}</p>}
      <div className="monitor-grid">
        <MonitorCard icon={<Cpu size={24} />} label="CPU" value={on ? pct(s?.cpu_percent) : "—"} points={series("cpu")} />
        <MonitorCard icon={<MemoryStick size={24} />} label="RAM" value={on ? pct(ramPct(s)) : "—"}
          sub={on && s?.ram_total_bytes ? `${gb(s.ram_used_bytes).replace(" GB", "")} / ${gb(s.ram_total_bytes)}` : undefined} points={series("ram")} />
        <MonitorCard icon={<Thermometer size={24} />} label="Temperatura CPU" value={on && s?.temperature_c != null ? `${Math.round(s.temperature_c)} °C` : "—"}
          sub={s?.temperature_c == null ? "Este equipo no expone el sensor" : undefined} points={series("temp")} unit=" °C" max={110} />
        <MonitorCard icon={<Thermometer size={24} />} label="Temperatura GPU" value={on && s?.gpu_temperature_c != null ? `${Math.round(s.gpu_temperature_c)} °C` : "—"}
          sub={s?.gpu_temperature_c == null ? "Actualiza el agente a la 0.3 o superior" : undefined} points={series("gpu")} unit=" °C" max={110} />
        <MonitorCard icon={<HardDrive size={24} />} label="Almacenamiento" value={disk ? pct(disk.pct) : "—"}
          sub={disk ? `${gb(disk.used).replace(" GB", "")} / ${gb(disk.total)}` : undefined} points={series("disk")} />
      </div>
      {!on && <p className="muted small center-text">El ordenador está desconectado: se muestran las últimas lecturas guardadas.</p>}
    </>
  );
}

function MonitorCard({ icon, label, value, sub, points, unit, max }: {
  icon: ReactNode; label: string; value: string; sub?: string; points: { ts: number; v: number | null }[]; unit?: string; max?: number;
}) {
  return (
    <div className="card monitor-card">
      <div className="monitor-icon">{icon}</div>
      <div className="monitor-text"><span>{label}</span><strong>{value}</strong>{sub && <small className="muted">{sub}</small>}</div>
      <Spark points={points} unit={unit} max={max} label={label} />
    </div>
  );
}

// ============================================================ automations
type Template = "minutes" | "daily" | "weekly";
const TEMPLATES: { t: Template; icon: ReactNode; title: string; sub: string }[] = [
  { t: "minutes", icon: <Timer size={26} />, title: "Apagar en X minutos", sub: "Apaga el ordenador tras un tiempo." },
  { t: "daily", icon: <CalendarClock size={26} />, title: "Apagar a una hora", sub: "Programa un apagado diario." },
  { t: "weekly", icon: <CalendarDays size={26} />, title: "Programación semanal", sub: "Configura días y horas." },
];

export function Automations({ data }: { data: Data }) {
  const [form, setForm] = useState<Template | null>(null);
  const [picker, setPicker] = useState(false);
  const [open, setOpen] = useState<Schedule | null>(null);
  const [err, setErr] = useState("");
  const name = (id: string) => data.devices.find((d) => d.id === id)?.name ?? "Ordenador";

  async function toggle(s: Schedule, enabled: boolean) {
    setErr("");
    try { await api(`/api/schedules/${s.id}`, { method: "PATCH", body: JSON.stringify({ enabled }) }); data.reload(); }
    catch (e) { setErr(errText((e as Error).message)); }
  }

  return (
    <>
      <Header title="Automatizaciones" />
      <div className="template-list">
        {TEMPLATES.map((x) => (
          <button key={x.t} className="card template" disabled={!data.devices.length} onClick={() => setForm(x.t)}>
            <span className="template-icon">{x.icon}</span>
            <span className="grow"><strong>{x.title}</strong><small className="muted">{x.sub}</small></span>
            <ChevronRight size={20} className="muted" />
          </button>
        ))}
      </div>
      {!data.devices.length && <p className="muted small">Vincula un ordenador para crear automatizaciones.</p>}

      <h2 className="section-title">Mis automatizaciones</h2>
      {err && <p className="notice bad">{err}</p>}
      {data.schedules.length === 0 && <p className="muted">Aún no tienes automatizaciones. Se ejecutan desde el servidor aunque cierres la app.</p>}
      <div className="schedule-list">
        {data.schedules.map((s) => {
          const Icon = OP_ICON[s.operation];
          return (
            <div key={s.id} className="card schedule" role="button" tabIndex={0} onClick={() => setOpen(s)} onKeyDown={(e) => e.key === "Enter" && setOpen(s)}>
              <Icon size={24} className={s.operation === "SHUTDOWN" ? "danger-text" : ""} />
              <span className="grow"><strong>{OP_LABEL[s.operation]} {name(s.device_id)}</strong><small className="muted">{scheduleText(s)}</small></span>
              <Toggle on={s.enabled} label={`Activar ${OP_LABEL[s.operation]} ${name(s.device_id)}`} onChange={(v) => toggle(s, v)}
                disabled={s.kind === "once" && !s.enabled && (!s.next_run_at || Date.parse(s.next_run_at) < Date.now())} />
            </div>
          );
        })}
      </div>
      {data.devices.length > 0 && <button className="fab" aria-label="Nueva automatización" onClick={() => setPicker(true)}><Plus size={28} /></button>}

      {picker && (
        <Sheet title="Nueva automatización" onClose={() => setPicker(false)}>
          <div className="menu-list">{TEMPLATES.map((x) => (
            <button key={x.t} onClick={() => { setPicker(false); setForm(x.t); }}>{x.icon}{x.title}</button>
          ))}</div>
        </Sheet>
      )}
      {form && <ScheduleForm template={form} data={data} onClose={() => setForm(null)} />}
      {open && <ScheduleDetail s={open} name={name(open.device_id)} onClose={() => setOpen(null)} reload={data.reload} />}
    </>
  );
}

function ScheduleForm({ template, data, onClose }: { template: Template; data: Data; onClose: () => void }) {
  const [device, setDevice] = useState(data.devices[0]?.id ?? "");
  const [operation, setOperation] = useState<"SHUTDOWN" | "RESTART" | "SLEEP">("SHUTDOWN");
  const [minutes, setMinutes] = useState(30), [time, setTime] = useState("23:30");
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr("");
    const body = template === "minutes"
      ? { device_id: device, operation, kind: "once", run_at: new Date(Date.now() + minutes * 60_000).toISOString(), timezone: tz }
      : { device_id: device, operation, kind: "weekly", time, days: template === "daily" ? [0, 1, 2, 3, 4, 5, 6] : days, timezone: tz };
    try { await api("/api/schedules", { method: "POST", body: JSON.stringify(body) }); data.reload(); onClose(); }
    catch (e) { setErr(errText((e as Error).message)); setBusy(false); }
  }

  return (
    <Sheet title={TEMPLATES.find((x) => x.t === template)!.title} onClose={onClose}>
      <form className="sheet-form" onSubmit={submit}>
        {data.devices.length > 1 && (
          <label>Ordenador<select value={device} onChange={(e) => setDevice(e.target.value)}>
            {data.devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select></label>
        )}
        <label>Acción<select value={operation} onChange={(e) => setOperation(e.target.value as typeof operation)}>
          <option value="SHUTDOWN">Apagar</option><option value="RESTART">Reiniciar</option><option value="SLEEP">Suspender</option>
        </select></label>
        {template === "minutes" ? (
          <>
            <span className="field-label">Dentro de</span>
            <div className="chips">{[15, 30, 60, 120].map((m) => (
              <button type="button" key={m} className={`chip ${minutes === m ? "active" : ""}`} onClick={() => setMinutes(m)}>{m < 60 ? `${m} min` : `${m / 60} h`}</button>
            ))}</div>
            <label>Minutos<input type="number" min={1} max={1440} value={minutes} onChange={(e) => setMinutes(Math.max(1, Number(e.target.value)))} /></label>
          </>
        ) : (
          <label>Hora<input type="time" required value={time} onChange={(e) => setTime(e.target.value)} /></label>
        )}
        {template === "weekly" && (
          <>
            <span className="field-label">Días</span>
            <div className="days">{[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <button type="button" key={d} aria-pressed={days.includes(d)} className={`day ${days.includes(d) ? "active" : ""}`}
                onClick={() => setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d])}>{DAY_SHORT[d]}</button>
            ))}</div>
          </>
        )}
        <p className="muted small">Se ejecuta desde el servidor aunque cierres la app. Si el ordenador no está conectado a esa hora, no se reintenta y queda registrado.</p>
        <button className="btn primary" disabled={busy || (template === "weekly" && !days.length)}>{busy ? "…" : "Crear automatización"}</button>
        {err && <p className="notice bad">{err}</p>}
      </form>
    </Sheet>
  );
}

function ScheduleDetail({ s, name, onClose, reload }: { s: Schedule; name: string; onClose: () => void; reload: () => void }) {
  const [err, setErr] = useState("");
  async function remove() {
    try { await api(`/api/schedules/${s.id}`, { method: "DELETE" }); reload(); onClose(); } catch (e) { setErr(errText((e as Error).message)); }
  }
  const last = s.last_status === "SKIPPED_LATE" ? "Omitida (el servidor no pudo ejecutarla a tiempo)"
    : s.last_status?.startsWith("FAILED: ") ? `Falló: ${errText(s.last_status.slice(8))}` : s.last_status;
  return (
    <Sheet title={`${OP_LABEL[s.operation]} ${name}`} onClose={onClose}>
      <dl className="kv">
        <dt>Cuándo</dt><dd>{scheduleText(s)}</dd>
        <dt>Estado</dt><dd>{s.enabled ? "Activa" : "Desactivada"}</dd>
        {s.enabled && s.next_run_at && <><dt>Próxima</dt><dd>{new Date(s.next_run_at).toLocaleString("es-ES", { weekday: "long", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</dd></>}
        <dt>Última</dt><dd>{s.last_run_at ? `${ago(s.last_run_at)}${last ? ` · ${last === "SENT" ? "enviada" : last}` : ""}` : "Nunca"}</dd>
      </dl>
      <button className="btn danger-outline" onClick={remove}><Trash2 size={18} /> Eliminar automatización</button>
      {err && <p className="notice bad">{err}</p>}
    </Sheet>
  );
}

// ============================================================ add device
export function AddDevice({ data, go }: { data: Data; go: (p: string) => void }) {
  const [code, setCode] = useState<{ code: string; expires_at: string } | null>(null);
  const [err, setErr] = useState(""), [left, setLeft] = useState(0), [copied, setCopied] = useState(false);
  const [initial] = useState(data.devices.length);

  useEffect(() => {
    if (!code) return;
    const tick = () => setLeft(Math.max(0, Math.round((Date.parse(code.expires_at) - Date.now()) / 1000)));
    tick(); const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [code]);

  async function generate() {
    setErr("");
    try { setCode(await api("/api/pairing-codes", { method: "POST" })); } catch (e) { setErr(errText((e as Error).message)); }
  }
  const pretty = code ? `${code.code.slice(0, 4)}-${code.code.slice(4)}` : "";
  const paired = code && data.devices.length > initial;

  return (
    <>
      <Header title="Vincular un ordenador" back />
      <div className="card pair">
        <p className="muted">¿Estás delante del ordenador? Instala el agente y escanea el QR que muestra, sin escribir códigos.</p>
        <ScanButton go={go} />
        <p className="muted small">O usa un código:</p>
        <div className="step"><span className="step-n">1</span><div><strong>Descarga e instala el agente</strong>
          <p className="muted">Descarga PC Control Agent en el ordenador con Windows 11.</p>
          <a className="btn small" href={AGENT_DOWNLOAD} target="_blank" rel="noreferrer"><Download size={16} /> Descargar agente</a></div></div>
        <div className="step"><span className="step-n">2</span><div><strong>Introduce el código de vinculación</strong>
          <p className="muted">Haz <b>doble clic</b> en el archivo descargado, acepta el permiso de administrador y escribe este código cuando te lo pida.</p></div></div>

        {paired ? (
          <div className="paired"><Check size={32} className="accent" /><p>Ordenador vinculado</p><button className="btn primary" onClick={() => go("/devices")}>Ver mis ordenadores</button></div>
        ) : !code || left === 0 ? (
          <>
            {code && <p className="notice bad">El código ha caducado. Genera otro.</p>}
            <button className="btn primary" onClick={generate}>Generar código</button>
            {err && <p className="notice bad">{err}</p>}
          </>
        ) : (
          <>
            <div className="code-box">
              <span>{pretty}</span>
              <button className="icon-btn" aria-label="Copiar código" onClick={() => { navigator.clipboard.writeText(pretty); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
                {copied ? <Check size={20} className="accent" /> : <Copy size={20} />}
              </button>
            </div>
            <Qr text={code.code} />
            <p className="muted small center-text"><Clock size={14} /> Válido durante {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} · esperando al ordenador…</p>
          </>
        )}
      </div>
    </>
  );
}

// ============================================================ profile
export function Profile({ data, session, name }: { data: Data; session: Session; name: string }) {
  const [editing, setEditing] = useState(false), [value, setValue] = useState(name), [err, setErr] = useState("");
  async function save(e: FormEvent) {
    e.preventDefault();
    const { error } = await supabase.from("profiles").update({ display_name: value.trim() }).eq("id", session.user.id);
    if (error) return setErr(error.message);
    setEditing(false); data.reload();
  }
  return (
    <>
      <Header title="Perfil" />
      <div className="card profile">
        <span className="avatar big">{name.slice(0, 1).toUpperCase()}</span>
        {editing ? (
          <form onSubmit={save} className="sheet-form grow"><input value={value} maxLength={80} onChange={(e) => setValue(e.target.value)} autoFocus /><button className="btn primary small">Guardar</button></form>
        ) : (
          <div className="grow"><strong>{name}</strong><small className="muted">{session.user.email}</small></div>
        )}
        {!editing && <button className="icon-btn" aria-label="Cambiar nombre" onClick={() => setEditing(true)}><Pencil size={18} /></button>}
      </div>
      {err && <p className="notice bad">{err}</p>}
      <details className="card kv-card fold">
        <summary>Mi cuenta <span className="muted">· {data.center ? "Profesor" : data.myRequest?.status === "approved" ? "Centro educativo" : "Personal"} · {data.devices.length} {data.devices.length === 1 ? "ordenador" : "ordenadores"}</span></summary>
        <dl className="kv">
          <dt>Tipo</dt><dd>{data.center ? "Profesor" : data.myRequest?.status === "approved" ? "Centro educativo" : "Personal"}</dd>
          <dt>Automatizaciones</dt><dd>{data.schedules.length} de 20</dd>
          <dt>Zona horaria</dt><dd>{Intl.DateTimeFormat().resolvedOptions().timeZone}</dd>
        </dl>
      </details>
      <CenterCard data={data} />
      <button className="btn danger-outline" onClick={() => supabase.auth.signOut()}><LogOut size={18} /> Cerrar sesión</button>
      <p className="muted small center-text">PC CONTROL · Your PC. Your Control. Anywhere.</p>
    </>
  );
}
