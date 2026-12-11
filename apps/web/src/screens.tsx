import { Fragment, useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  Activity, AppWindow, CalendarClock, CalendarDays, Check, ChevronRight, Clock, Copy, Cpu, Download, Eye, HardDrive, LogOut, Share2,
  MemoryStick, Monitor, MonitorPlay, MonitorX, Moon, Pencil, Plus, Power, Rocket, RotateCw, ShieldCheck, Thermometer, Timer, Trash2, Users,
} from "lucide-react";
import type { Session } from "@supabase/supabase-js";
import {
  AGENT_DOWNLOAD, DAY_SHORT, LINUX_INSTALL, cap, OP_LABEL, ago, api, diskTotals, errText, fleetHealth, gb, issues, osShort, pct, ramPct, runCommand, scheduleText, supabase, uptime, when,
  type Command, type Device, type Group, type MetricPoint, type OpenApp, type Schedule, type Share, type Status,
} from "./api";
import { lastSeenAlert, termsOf, useWatch, type Data } from "./data";
import { applyTheme, Bar, ConfirmDialog, EmptyState, ErrorState, Header, LoadingState, MetricCard, Panel, PcArt, Sheet, Spark, StatusBadge, Tabs, Toggle, currentTheme } from "./ui";
import { LiveView, liveSupported } from "./Live";
import { AlertList } from "./Alerts";
import { CenterCard } from "./Center";
import { Qr } from "./Qr";
import { ScanButton } from "./Link";
import { OpenLink, SendMessage } from "./OpenLink";
import { Sessions } from "./Sessions";

const OP_ICON = { SHUTDOWN: Power, RESTART: RotateCw, SLEEP: Moon } as const;
const CMD_STATUS: Record<string, [string, "ok" | "bad" | "muted"]> = {
  COMPLETED: ["Completada", "ok"], FAILED: ["Falló", "bad"], EXPIRED: ["Caducada", "bad"],
  PENDING: ["Enviando", "muted"], SENT: ["Enviada", "muted"], RECEIVED: ["Recibida", "muted"], EXECUTING: ["Ejecutándose", "muted"],
};

function greeting() {
  const h = new Date().getHours();
  return h < 6 ? "Buenas noches" : h < 14 ? "Buenos días" : h < 21 ? "Buenas tardes" : "Buenas noches";
}

// ============================================================ dashboard
export function Dashboard({ data, name, go }: { data: Data; name: string; go: (p: string) => void }) {
  const t = termsOf(data);
  const n = data.devices.length;
  const online = data.devices.filter((d) => data.status[d.id]?.online).length;
  const attention = data.devices.map((d) => ({ d, list: issues(data.status[d.id]) })).filter((x) => x.list.length);
  const seen = lastSeenAlert(), unread = data.notes.filter((x) => x.id > seen).length;
  const isCenterAdmin = !data.center && data.myRequest?.status === "approved";
  const loose = data.devices.filter((d) => !d.group_id);
  return (
    <>
      <Header
        eyebrow={data.center ? `${cap(t.member)} · ${data.center.center_name}` : isCenterAdmin ? data.myRequest?.center_name ?? t.org : "Centro de control"}
        title={`${greeting()}, ${name}`}
        sub={!data.loaded ? "Cargando tus equipos…" : n === 0 ? "Todavía no hay ordenadores vinculados." : online === n ? `Los ${n} equipos están conectados.` : `${online} de ${n} equipos conectados.`}
        right={!data.center && <button className="btn primary small" aria-label="Vincular ordenador" onClick={() => go("/add")}><Plus size={18} /><span className="only-desktop">Vincular ordenador</span></button>}
      />
      <div className="metrics">
        <MetricCard tone="ok" label="Conectados" value={online} of={`/ ${n} ${n === 1 ? "equipo" : "equipos"}`}
          foot={n - online > 0 ? `${n - online} sin conexión` : n ? "Todos en línea" : "Sin equipos"} onClick={() => go("/devices?f=on")} />
        <MetricCard tone={unread ? "info" : "neutral"} label="Alertas nuevas" value={unread}
          foot={data.notes.length ? `Última ${ago(data.notes[0].created_at)}` : "Ninguna todavía"} onClick={() => go("/alerts")} />
        <MetricCard tone={attention.length ? "warn" : "neutral"} label="Con avisos" value={attention.length}
          foot="Temperatura alta o disco casi lleno" onClick={() => go("/devices?f=warn")} />
        <MetricCard label="Órdenes" value={data.ops7d} foot="Enviadas en los últimos 7 días" />
      </div>

      <div className="dash-grid">
        <div className="stack">
          {attention.length > 0 && (
            <Panel title="Necesitan atención" className="attention">
              {attention.slice(0, 5).map(({ d, list }) => (
                <button key={d.id} className="row-link" onClick={() => go(`/devices/${d.id}`)}>
                  <Thermometer size={18} className="amber" aria-hidden />
                  <span className="grow"><strong>{d.name}</strong><small className="amber">{list.join(" · ")}</small></span>
                  <ChevronRight size={18} className="muted" aria-hidden />
                </button>
              ))}
            </Panel>
          )}
          {data.groups.length > 0 && (
            <Panel title={t.groups} sub={`${data.groups.length} ${data.groups.length === 1 ? t.group : t.groups.toLowerCase()}${isCenterAdmin ? ` · ${data.teachers.length} ${data.teachers.length === 1 ? t.member : t.members.toLowerCase()}` : ""}`}
              action={<button className="link" onClick={() => go("/groups")}>Ver {t.groups.toLowerCase()}</button>}>
              <div className="room-grid">
                {data.groups.map((g) => {
                  const pcs = data.devices.filter((d) => d.group_id === g.id), up = pcs.filter((d) => data.status[d.id]?.online).length;
                  return (
                    <button key={g.id} className="room" onClick={() => go(`/groups/${g.id}`)}>
                      <strong>{g.name}</strong>
                      <span className="muted small">{pcs.length ? `${up} de ${pcs.length} encendidos` : "Sin ordenadores"}</span>
                      <Bar value={pcs.length ? (up / pcs.length) * 100 : 0} />
                    </button>
                  );
                })}
              </div>
            </Panel>
          )}
          {(data.groups.length === 0 || loose.length > 0) && (
            <Panel title={data.groups.length ? `Equipos sin ${t.group}` : "Tus ordenadores"} sub="Estado y uso en este momento"
              action={loose.length > 0 && <button className="link" onClick={() => go("/devices")}>Ver todos</button>}>
              <DeviceTable data={data} devices={loose} go={go} limit={6} compact />
              {data.loaded && n === 0 && (
                <EmptyState icon={<Monitor size={28} />} title="Ningún ordenador vinculado" text="Instala el agente en un PC con Windows o Linux y vincúlalo con un código o un QR."
                  action={!data.center && <button className="btn primary small" onClick={() => go("/add")}><Plus size={18} />Vincular ordenador</button>} />
              )}
            </Panel>
          )}
          <Panel title="Actividad reciente" sub="Últimas órdenes enviadas a tus equipos">
            <CommandHistory data={data} limit={6} />
          </Panel>
        </div>

        <div className="stack">
          <HealthPanel data={data} />
          <Panel title="Últimas alertas" action={<button className="link" onClick={() => go("/alerts")}>Ver todas</button>}>
            <AlertList data={data} notes={data.notes} go={go} limit={4} />
          </Panel>
          <Panel title="Acciones rápidas">
            <div className="quick">
              <button onClick={() => go("/remote")} disabled={!online}><MonitorPlay size={20} />Ver pantalla</button>
              <button onClick={() => go("/monitor")} disabled={!n}><Activity size={20} />Monitorización</button>
              <button onClick={() => go("/automations")} disabled={!n}><CalendarClock size={20} />Automatizar</button>
              {!data.center && <button onClick={() => go("/add")}><Plus size={20} />Vincular PC</button>}
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}

function HealthPanel({ data }: { data: Data }) {
  const h = fleetHealth(data.devices.map((d) => data.status[d.id]));
  const rows: [string, { v: number; n: number } | null][] = [["CPU media", h.cpu], ["Memoria usada", h.ram], ["Almacenamiento usado", h.disk]];
  return (
    <Panel title="Salud de los equipos" sub={h.online ? `Media de los ${h.online} conectados` : undefined}>
      {!h.online ? <EmptyState title="Sin datos recientes" text="Ningún equipo está conectado ahora mismo. No mostramos lecturas antiguas como si fueran actuales." />
        : rows.map(([label, r]) => (
          <div key={label} className="health-row">
            <div className="health-top"><span>{label}</span><strong>{r ? pct(r.v) : "Sin datos"}</strong></div>
            {r && <Bar value={r.v} />}
            {r && r.n < h.online && <small className="muted">{r.n} de {h.online} equipos informan este dato</small>}
          </div>
        ))}
    </Panel>
  );
}

/** Latest orders (whole account, or one PC). Readable only where RLS lets this user see the PC. */
function CommandHistory({ data, deviceId, limit }: { data: Data; deviceId?: string; limit: number }) {
  const [rows, setRows] = useState<Command[] | null>(null), [failed, setFailed] = useState(false);
  useEffect(() => {
    let q = supabase.from("commands").select("id,device_id,operation,status,created_at,error").order("created_at", { ascending: false }).limit(limit);
    if (deviceId) q = q.eq("device_id", deviceId);
    q.then(({ data: d, error }) => { if (error) setFailed(true); else { setFailed(false); setRows((d ?? []) as Command[]); } });
  }, [deviceId, limit, data.ops7d, data.status]);
  if (failed) return <ErrorState text="No se pudo cargar la actividad." />;
  if (!rows) return <LoadingState />;
  if (!rows.length) return <EmptyState title="Sin actividad todavía" text="Aquí verás cada orden enviada: apagar, reiniciar, abrir aplicaciones…" />;
  return (
    <ul className="history">
      {rows.map((c) => {
        const [label, tone] = CMD_STATUS[c.status] ?? [c.status, "muted"];
        const pc = data.devices.find((d) => d.id === c.device_id)?.name;
        return (
          <li key={c.id}>
            <span className={`history-dot ${tone}`} aria-hidden />
            <span className="grow"><strong>{OP_LABEL[c.operation] ?? c.operation}</strong>{!deviceId && pc && <span className="muted"> · {pc}</span>}
              {c.status === "FAILED" && c.error && <small className="danger-text">{errText(c.error)}</small>}</span>
            <span className={`tag ${tone}`}>{label}</span>
            <time className="muted small" dateTime={c.created_at}>{ago(c.created_at)}</time>
          </li>
        );
      })}
    </ul>
  );
}

// ============================================================ devices
const FILTERS = [["all", "Todos"], ["on", "Conectados"], ["off", "Desconectados"], ["warn", "Con avisos"]] as const;
type Filter = (typeof FILTERS)[number][0];

/** One line of real readings for a PC (phone layout): live metrics when connected, last contact when not. */
function metricsLine(d: Device, s: Status | undefined) {
  if (!s?.online) return s?.last_seen_at ? `Visto ${ago(s.last_seen_at)}` : "Nunca se ha conectado";
  const up = uptime(s.uptime_seconds), ram = ramPct(s);
  const parts = [s.cpu_percent != null && `CPU ${pct(s.cpu_percent)}`, ram != null && `RAM ${pct(ram)}`, up && `encendido ${up}`];
  return parts.filter(Boolean).join(" · ") || osShort(d, s);
}

/** Devices as a table on a computer and as compact rows on a phone. Offline PCs never show old readings as current. */
function DeviceTable({ data, devices, go, limit = Infinity, compact }: { data: Data; devices: Device[]; go: (p: string) => void; limit?: number; compact?: boolean }) {
  const shown = devices.slice(0, limit);
  if (!shown.length) return null;
  const cell = (on: boolean, v: number | null | undefined) => (on && v != null ? <><Bar value={v} /><b>{pct(v)}</b></> : <span className="muted">—</span>);
  return (
    <div className={`dtable ${compact ? "compact" : ""}`}>
      <div className="dtable-head" aria-hidden>
        <span>Equipo</span><span>CPU</span><span>RAM</span><span>Disco</span>{!compact && <span className="agent">Agente</span>}<span>Estado</span>
      </div>
      {shown.map((d) => {
        const s = data.status[d.id], on = !!s?.online, warn = issues(s), disk = diskTotals(s);
        return (
          <button key={d.id} className="dtable-row" onClick={() => go(`/devices/${d.id}`)} aria-label={`${d.name}, ${on ? "conectado" : "desconectado"}`}>
            <span className="dcell-name">
              <span className={`dicon ${on ? "on" : ""}`}><Monitor size={18} aria-hidden /></span>
              <span className="grow">
                <strong>{d.name}</strong>
                <small className="muted only-wide">{osShort(d, s)} · {on ? "ahora" : s?.last_seen_at ? `visto ${ago(s.last_seen_at)}` : "nunca conectado"}</small>
                <small className="muted only-narrow">{metricsLine(d, s)}</small>
                {warn.length > 0 && <small className="amber">{warn.join(" · ")}</small>}
              </span>
            </span>
            <span className="dcell">{cell(on, s?.cpu_percent)}</span>
            <span className="dcell">{cell(on, ramPct(s))}</span>
            <span className="dcell">{cell(on, disk?.pct)}</span>
            {!compact && <span className="dcell agent muted">{s?.system_info?.agent_version ? `v${s.system_info.agent_version}` : "—"}</span>}
            <span className="dcell-status"><StatusBadge online={on} /><ChevronRight size={18} className="muted" aria-hidden /></span>
          </button>
        );
      })}
    </div>
  );
}

export function Devices({ data, go }: { data: Data; go: (p: string) => void }) {
  const t = termsOf(data);
  const f = new URLSearchParams(location.hash.split("?")[1] ?? "").get("f");
  const [q, setQ] = useState(""), [filter, setFilter] = useState<Filter>(FILTERS.some(([k]) => k === f) ? (f as Filter) : "all");
  // PCs in a classroom live under Aulas (with their room); here only the ones without one.
  const loose = data.devices.filter((d) => !d.group_id), inRooms = data.devices.length - loose.length;
  const pass = (d: Device) => {
    const s = data.status[d.id];
    return filter === "all" || (filter === "on" ? !!s?.online : filter === "off" ? !s?.online : issues(s).length > 0);
  };
  const found = loose.filter((d) => pass(d) && d.name.toLocaleLowerCase("es").includes(q.trim().toLocaleLowerCase("es")));
  const online = loose.filter((d) => data.status[d.id]?.online).length;
  return (
    <>
      <Header title="Equipos" sub={`${loose.length} ${loose.length === 1 ? "ordenador" : "ordenadores"}${data.groups.length ? ` sin ${t.group}` : ""} · ${online} conectados`}
        right={!data.center && <button className="btn primary small" aria-label="Vincular ordenador" onClick={() => go("/add")}><Plus size={18} /><span className="only-desktop">Vincular ordenador</span></button>} />
      {loose.length > 1 && (
        <div className="toolbar">
          <div className="segmented" role="group" aria-label="Filtrar ordenadores">
            {FILTERS.map(([k, label]) => <button key={k} aria-pressed={filter === k} className={filter === k ? "active" : ""} onClick={() => setFilter(k)}>{label}</button>)}
          </div>
          {loose.length > 6 && <input className="search" type="search" placeholder="Buscar ordenador" aria-label="Buscar ordenador" value={q} onChange={(e) => setQ(e.target.value)} />}
        </div>
      )}
      <section className="card panel flush">
        <DeviceTable data={data} devices={found} go={go} />
        {!data.loaded && <LoadingState />}
        {loose.length > 0 && found.length === 0 && <EmptyState title="Ningún ordenador coincide" text="Prueba con otro filtro o nombre." />}
        {data.loaded && loose.length === 0 && inRooms > 0 && (
          <EmptyState icon={<Users size={28} />} title={inRooms === 1 ? `Tu ordenador está en un ${t.group}` : `Tus ${inRooms} ordenadores están en ${t.groups.toLowerCase()}`}
            text={`Aquí salen los que no están en ningún ${t.group}.`} action={<button className="btn primary small" onClick={() => go("/groups")}>Ir a {t.groups}</button>} />
        )}
        {data.loaded && data.devices.length === 0 && (
          <EmptyState icon={<Monitor size={28} />} title="Ningún ordenador vinculado" text="Instala el agente en un PC con Windows o Linux y vincúlalo."
            action={!data.center && <button className="btn primary small" onClick={() => go("/add")}><Plus size={18} />Vincular ordenador</button>} />
        )}
      </section>
    </>
  );
}

// ============================================================ remote control
/** Every visible PC with its live view. Only viewing exists: no mouse, keyboard or file transfer. */
export function Remote({ data, go }: { data: Data; go: (p: string) => void }) {
  const [view, setView] = useState<Device | null>(null);
  const sorted = [...data.devices].sort((a, b) => Number(!!data.status[b.id]?.online) - Number(!!data.status[a.id]?.online));
  return (
    <>
      <Header title="Control remoto" sub="Ve la pantalla de tus equipos en directo" />
      <div className="card capability">
        <span><Check size={16} className="accent" aria-hidden /> Vídeo en directo</span>
        <span><Check size={16} className="accent" aria-hidden /> Pantalla completa</span>
        <span className="muted"><MonitorX size={16} aria-hidden /> Ratón y teclado: no disponible, solo ver</span>
      </div>
      {!liveSupported && <p className="notice bad">Este navegador no puede reproducir el directo. Usa Chrome, Edge o Safari recientes.</p>}
      {data.loaded && !data.devices.length && <EmptyState icon={<Monitor size={28} />} title="Ningún ordenador vinculado" action={!data.center && <button className="btn primary small" onClick={() => go("/add")}>Vincular ordenador</button>} />}
      <div className="remote-grid">
        {sorted.map((d) => {
          const s = data.status[d.id], on = !!s?.online, room = data.groups.find((g) => g.id === d.group_id)?.name;
          return (
            <div key={d.id} className="card remote-card">
              <PcArt online={on} />
              <div className="grow">
                <strong>{d.name}</strong>
                <small className="muted">{[room, on ? osShort(d, s) : s?.last_seen_at ? `Visto ${ago(s.last_seen_at)}` : "Nunca conectado"].filter(Boolean).join(" · ")}</small>
                <StatusBadge online={on} />
              </div>
              <button className="btn primary small" disabled={!on || !liveSupported} onClick={() => setView(d)}><MonitorPlay size={18} />Ver</button>
            </div>
          );
        })}
      </div>
      {view && <ScreenSheet device={view} onClose={() => setView(null)} />}
    </>
  );
}

/** View-only live video of the PC's screen. There is no way to send clicks or keys. */
function ScreenSheet({ device, onClose }: { device: Device; onClose: () => void }) {
  return (
    <Sheet title={`Pantalla de ${device.name}`} onClose={onClose} wide>
      <p className="muted small">Solo ver, no se puede manejar. Al cerrar, el PC deja de enviar vídeo.</p>
      <LiveView deviceId={device.id} name={device.name} />
    </Sheet>
  );
}

// ============================================================ device detail
type Toast = { text: string; tone: "info" | "ok" | "bad" } | null;

function useCommandRunner(device: Device, onDone: () => void) {
  const [toast, setToast] = useState<Toast>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (!toast || toast.tone === "info") return;
    navigator.vibrate?.(toast.tone === "ok" ? 30 : [40, 60, 40]); // phones: short buzz when the order lands, double when it fails
    const t = setTimeout(() => setToast(null), 4000); return () => clearTimeout(t);
  }, [toast]);

  async function run(operation: string, confirm = false) {
    setBusy(operation); setToast({ text: `${OP_LABEL[operation]}: enviando…`, tone: "info" });
    try {
      const c = await runCommand(device.id, operation, { confirm });
      setToast(c.status === "COMPLETED"
        ? { text: ["SHUTDOWN", "RESTART", "SLEEP"].includes(operation) ? `${OP_LABEL[operation]}: el ordenador lo ha aceptado` : `${OP_LABEL[operation]}: actualizado`, tone: "ok" }
        : { text: `${OP_LABEL[operation]}: ${errText(c.error) || "sin respuesta del ordenador"}`, tone: "bad" });
    } catch (e) {
      setToast({ text: `${OP_LABEL[operation]}: ${errText((e as Error).message)}`, tone: "bad" });
    }
    setBusy(null); onDone();
  }
  return { run, busy, toast };
}

const DETAIL_TABS = [["summary", "Resumen"], ["remote", "Control remoto"], ["apps", "Aplicaciones"], ["system", "Sistema"],
  ["monitor", "Monitorización"], ["history", "Historial"], ["settings", "Configuración"]] as const;
type DetailTab = (typeof DETAIL_TABS)[number][0];

export function DeviceDetail({ data, id, go, tab }: { data: Data; id: string; go: (p: string) => void; tab?: string }) {
  const device = data.devices.find((d) => d.id === id);
  if (!device) return <><Header title="Ordenador" back crumbs={[["Equipos", "#/devices"], ["Ordenador"]]} />{data.loaded ? <EmptyState title="Este ordenador ya no está vinculado" /> : <LoadingState />}</>;
  return <DeviceDetailInner key={device.id} data={data} device={device} go={go} initial={DETAIL_TABS.some(([k]) => k === tab) ? (tab as DetailTab) : "summary"} />;
}

function DeviceDetailInner({ data, device, go, initial }: { data: Data; device: Device; go: (p: string) => void; initial: DetailTab }) {
  const t = termsOf(data);
  const s = data.status[device.id], on = !!s?.online, disk = diskTotals(s);
  const { run, busy, toast } = useCommandRunner(device, data.reload);
  useWatch(device.id, on);
  const [tab, setTab] = useState<DetailTab>(initial);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [step, setStep] = useState<MenuStep | null>(null);
  const sleepOk = s?.system_info?.sleep_supported !== false;
  const room = data.groups.find((g) => g.id === device.group_id), warn = issues(s), up = uptime(s?.uptime_seconds);
  // A PC someone shared with me by invitation: «solo ver» hides every order; neither kind manages the PC.
  const guest = data.shares.find((x) => x.device_id === device.id && x.user_id === data.me), viewer = !!guest && !guest.can_control;
  const admin = !data.center && !guest;
  const [upd, setUpd] = useState(""); // "…" while asking the PC
  async function checkUpdate() {
    setUpd("…");
    try {
      const c = await runCommand(device.id, "UPDATE_AGENT");
      const r = c.result as { latest?: string | null; updating?: boolean } | null;
      // Agents before 0.19.4 don't know this order; every agent looks for updates 2 minutes after starting.
      setUpd(c.error === "OPERATION_NOT_ALLOWED" ? "Su agente es anterior a este botón. Reinicia el PC (Resumen → Reiniciar) y se actualizará solo en unos 5 minutos."
        : c.status !== "COMPLETED" ? errText(c.error) || "Sin respuesta del ordenador"
        : r?.updating ? `Actualizando${r.latest ? ` a v${r.latest}` : ""}: se desconecta un minuto y vuelve solo.` : "Ya tiene la última versión.");
    } catch (e) { setUpd(errText((e as Error).message)); }
  }

  const power = [
    { op: "SHUTDOWN", label: "Apagar", icon: <Power size={22} />, danger: true, disabled: !on },
    { op: "RESTART", label: "Reiniciar", icon: <RotateCw size={22} />, disabled: !on },
    { op: "SLEEP", label: "Suspender", icon: <Moon size={22} />, disabled: !on || !sleepOk },
  ];
  const offline = <EmptyState icon={<MonitorX size={28} />} title="El ordenador está desconectado" text={`Visto por última vez ${ago(s?.last_seen_at ?? null)}. Tiene que estar encendido y conectado.`} />;

  return (
    <>
      <Header title={device.name} back crumbs={[room ? [t.groups, "#/groups"] : ["Equipos", "#/devices"], ...(room ? [[room.name, `#/groups/${room.id}`] as [string, string]] : []), [device.name]]}
        sub={<span className="head-status"><StatusBadge online={on} />{on ? osShort(device, s) : `Visto ${ago(s?.last_seen_at ?? null)}`}</span>}
        right={<button className="btn primary small" disabled={!on || !liveSupported} onClick={() => setTab("remote")}><MonitorPlay size={18} /><span className="only-desktop">Ver pantalla</span></button>} />
      <Tabs label="Secciones del ordenador" tabs={DETAIL_TABS as unknown as [DetailTab, string][]} value={tab} onChange={setTab} />

      <div role="tabpanel" aria-labelledby={`tab-${tab}`} className="tabpanel">
        {tab === "summary" && (
          <div className="detail-grid">
            <div className="stack">
              <div className="card hero-card">
                <PcArt online={on} big />
                <div className="hero-info">
                  <StatusBadge online={on} label={on ? "Conectado" : `Desconectado · visto ${ago(s?.last_seen_at ?? null)}`} />
                  <p className="muted small">{osShort(device, s)}{on && up ? ` · encendido ${up}` : ""}</p>
                  {s?.system_info?.cpu_model && <p className="muted small">{s.system_info.cpu_model}</p>}
                  {guest && <p className="muted small"><Share2 size={14} aria-hidden /> Compartido contigo · {viewer ? "solo ver" : "puedes controlarlo"}</p>}
                  {warn.length > 0 && <p className="notice warn-notice"><Thermometer size={16} aria-hidden /> {warn.join(" · ")}</p>}
                </div>
              </div>
              {!viewer && <><Panel title="Energía">
                <div className="power-row">
                  {power.map((a) => (
                    <button key={a.op} className={`action ${a.danger ? "danger" : ""}`} disabled={a.disabled || !!busy} onClick={() => setConfirm(a.op)}>
                      {busy === a.op ? <span className="spinner" /> : a.icon}<span>{a.label}</span>
                    </button>
                  ))}
                </div>
                {!on && <p className="muted small">El ordenador tiene que estar encendido y conectado para recibir órdenes.</p>}
                {on && !sleepOk && <p className="muted small">Este equipo no admite suspensión.</p>}
              </Panel>
              <OpenLink disabled={!on} sub={on ? "Una web en su navegador: Chrome, Firefox, Edge…" : "El ordenador tiene que estar encendido"} send={async (url, browser) => {
                const c = await runCommand(device.id, "OPEN_URL", { params: { url, browser } });
                if (c.status !== "COMPLETED") throw new Error(c.error || "TIMEOUT");
                return "Abierto en el PC.";
              }} />
              <SendMessage disabled={!on} sub={on ? "Una ventana con tu texto en su pantalla" : "El ordenador tiene que estar encendido"} send={async (text) => {
                const c = await runCommand(device.id, "SHOW_MESSAGE", { params: { text } });
                if (c.status !== "COMPLETED") throw new Error(c.error || "TIMEOUT");
                return "Mensaje enviado: ya está en su pantalla.";
              }} /></>}
            </div>
            <Panel title="Uso ahora" sub={on ? "En vivo mientras tienes esta pantalla abierta" : "Sin datos recientes"}
              action={<button className="icon-btn" aria-label="Actualizar datos" disabled={!on || !!busy || viewer} onClick={() => run("GET_STATUS")}>{busy === "GET_STATUS" ? <span className="spinner" /> : <RotateCw size={18} />}</button>}>
              <MetricRow label="CPU" value={on ? pct(s?.cpu_percent) : "—"} bar={on ? s?.cpu_percent ?? null : null} side={on ? pct(s?.cpu_percent) : ""} />
              <MetricRow label="RAM" value={on && s?.ram_total_bytes ? `${gb(s.ram_used_bytes).replace(" GB", "")} / ${gb(s.ram_total_bytes)}` : "—"} bar={on ? ramPct(s) : null} side={on ? pct(ramPct(s)) : ""} />
              <MetricRow label="Almacenamiento" value={disk ? `${gb(disk.free)} libres de ${gb(disk.total)}` : "—"} bar={disk?.pct ?? null} side={disk ? pct(disk.pct) : ""} />
              <MetricRow label="Temperatura CPU" value={on && s?.temperature_c != null ? `${Math.round(s.temperature_c)} °C` : on ? "Sensor no disponible" : "—"} />
            </Panel>
          </div>
        )}

        {tab === "remote" && (!on ? offline : <RemotePanel device={device} canControl={!viewer && (s?.system_info?.os ?? "").toLowerCase().includes("windows")} />)}

        {tab === "apps" && (viewer ? <EmptyState icon={<Eye size={28} />} title="Solo puedes ver este ordenador" text="Quien te lo compartió puede darte permiso para controlarlo." /> : !on ? offline : (
          <div className="detail-grid">
            <AppsPanel device={device} />
            <LaunchPanel device={device} />
          </div>
        ))}

        {tab === "system" && (
          <Panel title="Sistema" sub={on ? undefined : "Últimos datos recibidos; pueden estar desactualizados"}>
            <dl className="kv wide">
              <dt>Sistema operativo</dt><dd>{osShort(device, s)}</dd>
              <dt>Procesador</dt><dd>{s?.system_info?.cpu_model ?? "No disponible"}</dd>
              <dt>Memoria RAM</dt><dd>{s?.ram_total_bytes ? gb(s.ram_total_bytes) : "No disponible"}</dd>
              <dt>Temperatura CPU</dt><dd>{s?.temperature_c != null ? `${Math.round(s.temperature_c)} °C` : "Sensor no disponible"}</dd>
              <dt>Temperatura GPU</dt><dd>{s?.gpu_temperature_c != null ? `${Math.round(s.gpu_temperature_c)} °C` : "Sensor no disponible"}</dd>
              {(s?.disks ?? []).map((d) => <Fragment key={d.name}><dt>Disco {d.name.replace(/\\$/, "")}</dt><dd>{gb(d.free_bytes)} libres de {gb(d.total_bytes)}</dd></Fragment>)}
              <dt>Tiempo encendido</dt><dd>{on && up ? up : "—"}</dd>
              <dt>Suspensión</dt><dd>{s?.system_info?.sleep_supported === false ? "No admitida" : s?.system_info ? "Admitida" : "No disponible"}</dd>
              <dt>Versión del agente</dt><dd>{s?.system_info?.agent_version ? `v${s.system_info.agent_version}` : "No disponible"}
                {!viewer && <> <button className="btn small" disabled={!on || upd === "…"} onClick={checkUpdate}>{upd === "…" ? <span className="spinner" /> : "Buscar actualización"}</button>
                  {upd && upd !== "…" && <span className="muted small"> {upd}</span>}</>}</dd>
              <dt>{cap(t.group)}</dt><dd>{room?.name ?? "Ninguna"}</dd>
              <dt>Vinculado</dt><dd>{new Date(device.created_at).toLocaleDateString("es-ES", { day: "numeric", month: "long", year: "numeric" })}</dd>
            </dl>
          </Panel>
        )}

        {tab === "monitor" && <MonitorPanel data={data} device={device} />}

        {tab === "history" && <Panel title="Historial" sub="Últimas 30 órdenes de este ordenador"><CommandHistory data={data} deviceId={device.id} limit={30} /></Panel>}

        {tab === "settings" && (
          <Panel title="Configuración">
            <div className="menu-list">
              {!viewer && <button onClick={() => go(`/parental/${device.id}`)}><ShieldCheck size={20} />{device.group_id && !guest ? t.control : "Control parental"}<small className="muted">Bloqueo, juegos, webs y avisos</small></button>}
              {!guest && <button onClick={() => go("/automations")}><CalendarClock size={20} />Automatizaciones<small className="muted">Apagados y reinicios programados</small></button>}
              {guest && <button className="danger-text" onClick={() => setStep("leave")}><Trash2 size={20} />Dejar de ver este ordenador</button>}
              {admin && <>
                <button onClick={() => setStep("share")}><Share2 size={20} />Compartir este ordenador<small className="muted">Con un código, solo este PC</small></button>
                <button onClick={() => setStep("rename")}><Pencil size={20} />Cambiar nombre</button>
                <button onClick={() => setStep("group")}><Users size={20} />{cap(t.group)}: {room?.name ?? "ninguno"}</button>
                <button className="danger-text" onClick={() => setStep("unlink")}><Trash2 size={20} />Desvincular</button>
              </>}
            </div>
            {!admin && <p className="muted small">{guest ? "Cambiar nombre, compartir o desvincular lo hace su dueño." : `Cambiar nombre, ${t.group} o desvincular lo hace el ${t.admin}.`}</p>}
          </Panel>
        )}
      </div>

      {toast && <div className={`toast ${toast.tone}`} role="status">{toast.tone === "ok" && <Check size={18} />}{toast.text}</div>}
      {confirm && (
        <ConfirmDialog title={`¿${OP_LABEL[confirm]} ${device.name}?`} danger={confirm === "SHUTDOWN"} confirm={`Sí, ${OP_LABEL[confirm].toLowerCase()}`}
          text={confirm === "SLEEP" ? "El ordenador se suspenderá. Para despertarlo tendrás que usar el teclado o el ratón."
            : "Los programas abiertos pueden perder el trabajo que no esté guardado. El sistema puede pedir confirmación si alguna aplicación lo bloquea."}
          onConfirm={() => run(confirm, true)} onClose={() => setConfirm(null)} />
      )}
      {step && <DeviceMenu t={t} step={step} groups={data.groups} shares={data.shares.filter((x) => x.device_id === device.id)} device={device} onClose={() => setStep(null)} go={go} reload={data.reload} />}
    </>
  );
}

/** The live view starts only when asked: the PC encodes video only while someone is watching. */
function RemotePanel({ device, canControl }: { device: Device; canControl?: boolean }) {
  const [started, setStarted] = useState(false);
  if (!liveSupported) return <p className="notice bad">Este navegador no puede reproducir el directo. Usa Chrome, Edge o Safari recientes.</p>;
  return (
    <Panel title="Pantalla en directo" sub={canControl ? "Ver, y controlar el ratón y el teclado desde «Controlar»" : "Solo ver: el ratón y el teclado no están disponibles"}
      action={started && <button className="btn small" onClick={() => setStarted(false)}>Detener</button>}>
      {started ? <LiveView deviceId={device.id} name={device.name} canControl={canControl} /> : (
        <EmptyState icon={<MonitorPlay size={28} />} title="Ver la pantalla de este ordenador"
          text="El PC empieza a enviar vídeo al pulsar y deja de hacerlo al detener o salir de aquí."
          action={<button className="btn primary small" onClick={() => setStarted(true)}><MonitorPlay size={18} />Iniciar directo</button>} />
      )}
    </Panel>
  );
}

type Shortcut = { id: string; name: string; icon: string | null };

/** Opens apps from the PC's Start menu. The PC only accepts ids from its own list, never a path or a command. */
function LaunchPanel({ device }: { device: Device }) {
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
    <Panel title="Abrir aplicación" sub="Programas de su menú Inicio">
      {list && <input className="search" type="search" placeholder="Buscar" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar aplicación" />}
      {list === null && !err && <LoadingState text="Leyendo el menú Inicio…" />}
      {err && <p className="notice bad">{err}</p>}
      {note && <p className="notice ok">{note}</p>}
      {shown?.length === 0 && <EmptyState title="No hay ninguna con ese nombre" />}
      <ul className="apps-list scroll">
        {shown?.map((s) => (
          <li key={s.id}>
            {s.icon ? <img className="app-badge" src={`data:image/png;base64,${s.icon}`} alt="" />
              : <span className="app-badge" aria-hidden>{s.name.slice(0, 1).toUpperCase()}</span>}
            <span className="grow"><strong>{s.name}</strong></span>
            <button className="btn small" disabled={busy !== null} onClick={() => open(s)}>{busy === s.id ? <span className="spinner" /> : "Abrir"}</button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function AppsPanel({ device }: { device: Device }) {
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
    <Panel title="Aplicaciones abiertas" sub="Cerrar es como pulsar la ✕: si hay cambios sin guardar, la app lo pregunta en el PC"
      action={<button className="icon-btn" aria-label="Actualizar lista" onClick={load} disabled={apps === null && !err}><RotateCw size={18} /></button>}>
      {apps === null && !err && <LoadingState text="Consultando el ordenador…" />}
      {err && <ErrorState text={err} retry={load} />}
      {apps?.length === 0 && <EmptyState icon={<AppWindow size={28} />} title="No hay aplicaciones abiertas" />}
      {note && <p className="notice ok">{note}</p>}
      <ul className="apps-list scroll">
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
        <ConfirmDialog title={`¿Forzar el cierre de ${label(confirmForce)}?`} danger confirm="Forzar cierre"
          text={<>Se cerrará al momento y <b>se perderá todo lo que no esté guardado</b> en esa aplicación.</>}
          onConfirm={() => close(confirmForce, true)} onClose={() => setConfirmForce(null)} />
      )}
    </Panel>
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

type MenuStep = "rename" | "group" | "unlink" | "share" | "leave";

function DeviceMenu({ t, step, device, groups, shares, onClose, go, reload }: { t: ReturnType<typeof termsOf>; step: MenuStep; device: Device; groups: Group[]; shares: Share[]; onClose: () => void; go: (p: string) => void; reload: () => void }) {
  const [name, setName] = useState(device.name), [err, setErr] = useState("");
  const [invite, setInvite] = useState<{ code: string; control: boolean } | null>(null), [copied, setCopied] = useState(false);
  async function share(control: boolean) {
    try { setErr(""); setInvite({ ...(await api<{ code: string }>(`/api/devices/${device.id}/invite`, { method: "POST", body: JSON.stringify({ control }) })), control }); }
    catch (e) { setErr(errText((e as Error).message)); }
  }
  async function unshare(s: Share) {
    try { await api(`/api/devices/${device.id}/shares/${s.user_id}`, { method: "DELETE" }); reload(); } catch (e) { setErr(errText((e as Error).message)); }
  }
  const link = invite ? `${location.origin}/#/share?code=${invite.code}` : "";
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
    <Sheet title={step === "rename" ? "Cambiar nombre" : step === "group" ? cap(t.group) : step === "share" ? `Compartir ${device.name}` : step === "leave" ? `¿Dejar de ver ${device.name}?` : `¿Desvincular ${device.name}?`} onClose={onClose}>
      {step === "share" && (
        <>
          <p className="muted">La otra persona verá solo este ordenador, con su propia cuenta. El código sirve una vez y caduca en 48 horas.</p>
          {!invite ? (
            <div className="menu-list">
              <button onClick={() => share(false)}><Eye size={20} />Solo ver<small className="muted">Estado, pantalla en directo y uso</small></button>
              <button onClick={() => share(true)}><MonitorPlay size={20} />Ver y controlar<small className="muted">Además apagar, abrir apps y control parental</small></button>
            </div>
          ) : (
            <>
              <div className="code-box"><span>{invite.code.slice(0, 4)}-{invite.code.slice(4)}</span>
                <button className="icon-btn" aria-label="Copiar enlace" onClick={() => { navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
                  {copied ? <Check size={20} className="accent" /> : <Copy size={20} />}
                </button>
              </div>
              <Qr text={link} />
              <p className="muted small center-text">{invite.control ? "Ver y controlar" : "Solo ver"} · que abra el enlace o escriba el código en Equipos › Vincular › «Me han compartido un ordenador».</p>
            </>
          )}
          {shares.length > 0 && <>
            <p className="muted small">Tienen acceso (toca para quitarlo):</p>
            <div className="menu-list">{shares.map((s) => <button key={s.user_id} onClick={() => unshare(s)}><Trash2 size={20} />{s.name || "Invitado"}<small className="muted">{s.can_control ? "Ver y controlar" : "Solo ver"}</small></button>)}</div>
          </>}
        </>
      )}
      {step === "leave" && (
        <>
          <p className="muted">Dejarás de verlo. Su dueño lo conserva y puede volver a invitarte.</p>
          <button className="btn danger-fill" onClick={unlink}>Dejar de verlo</button>
          <button className="btn" onClick={onClose}>Cancelar</button>
        </>
      )}
      {step === "rename" && (
        <form onSubmit={rename} className="sheet-form">
          <label>Nombre<input value={name} maxLength={64} required onChange={(e) => setName(e.target.value)} autoFocus /></label>
          <button className="btn primary">Guardar</button>
        </form>
      )}
      {step === "group" && (
        <>
          <p className="muted">Al entrar en un {t.group}, este PC toma todos sus ajustes.</p>
          <div className="menu-list">
            {groups.filter((g) => g.id !== device.group_id).map((g) => <button key={g.id} onClick={() => move(g)}><Users size={20} />{g.name}</button>)}
            {device.group_id && <button onClick={() => move(null)}><Trash2 size={20} />Sacar del {t.group}</button>}
            <button onClick={() => { onClose(); go("/groups"); }}><Plus size={20} />Gestionar {t.groups.toLowerCase()}</button>
          </div>
        </>
      )}
      {step === "unlink" && (
        <>
          <p className="muted">El agente perderá el acceso, se detendrá y sus automatizaciones se desactivarán. Para volver a usarlo habrá que vincularlo de nuevo. Mientras esté vinculado no se puede desinstalar ni parar desde el propio PC.</p>
          <button className="btn danger-fill" onClick={unlink}>Desvincular</button>
          <button className="btn" onClick={onClose}>Cancelar</button>
        </>
      )}
      {err && <p className="notice bad">{err}</p>}
    </Sheet>
  );
}

// ============================================================ monitoring
const RANGES = [["15m", "15 min"], ["1h", "1 h"], ["6h", "6 h"], ["24h", "24 h"], ["7d", "7 días"]] as const;

export function Monitoring({ data, id, go }: { data: Data; id?: string; go: (p: string) => void }) {
  const device = data.devices.find((d) => d.id === id) ?? data.devices[0];
  if (!device) return <><Header title="Monitorización" /><div className="card panel">{data.loaded
    ? <EmptyState icon={<Activity size={28} />} title="Sin ordenadores que monitorizar" text="Vincula un ordenador para ver su CPU, memoria, temperatura y discos."
        action={!data.center && <button className="btn primary small" onClick={() => go("/add")}>Vincular ordenador</button>} />
    : <LoadingState />}</div></>;
  return (
    <>
      <Header title="Monitorización" sub="CPU, memoria, temperatura y almacenamiento" />
      {data.devices.length > 1 && (
        <div className="chips" role="group" aria-label="Ordenador">{data.devices.map((d) => (
          <button key={d.id} aria-pressed={d.id === device.id} className={`chip device-chip ${d.id === device.id ? "selected" : ""}`} onClick={() => go(`/monitor/${d.id}`)}>
            <span className={`dot ${data.status[d.id]?.online ? "on" : ""}`} aria-hidden />{d.name}
          </button>
        ))}</div>
      )}
      <MonitorPanel key={device.id} data={data} device={device} />
    </>
  );
}

/** Real history from the API for one PC. Missing sensors show as "no disponible", never as 0; gaps stay gaps. */
function MonitorPanel({ data, device }: { data: Data; device: Device }) {
  const [range, setRange] = useState<string>("1h");
  const [points, setPoints] = useState<MetricPoint[] | null>(null);
  const [err, setErr] = useState("");
  const s = data.status[device.id], on = !!s?.online, disk = diskTotals(s);
  useWatch(device.id, on);

  useEffect(() => {
    let alive = true;
    setPoints(null);
    const load = () => api<MetricPoint[]>(`/api/devices/${device.id}/metrics?range=${range}`)
      .then((p) => { if (alive) { setPoints(p); setErr(""); } }).catch((e) => alive && setErr(errText(e.message)));
    load();
    const t = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [device.id, range]);

  const pts = points ?? [];
  const series = (k: keyof Omit<MetricPoint, "ts">) => pts.map((p) => ({ ts: p.ts, v: p[k] }));
  const last = pts.length ? new Date(pts[pts.length - 1].ts).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : null;
  const up = uptime(s?.uptime_seconds);

  return (
    <>
      <div className="toolbar">
        <div className="segmented" role="group" aria-label="Periodo">{RANGES.map(([k, l]) => (
          <button key={k} aria-pressed={range === k} className={range === k ? "active" : ""} onClick={() => setRange(k)}>{l}</button>
        ))}</div>
        <span className="muted small">{[device.name, on ? (up ? `encendido ${up}` : "conectado") : `desconectado · visto ${ago(s?.last_seen_at ?? null)}`, last && `última lectura ${last}`].filter(Boolean).join(" · ")}</span>
      </div>
      {err && <ErrorState text={err} />}
      {points === null && !err && <LoadingState text="Cargando el historial…" />}
      <div className="monitor-grid">
        <MonitorCard icon={<Cpu size={20} />} label="CPU" value={on ? pct(s?.cpu_percent) : "—"} points={series("cpu")} />
        <MonitorCard icon={<MemoryStick size={20} />} label="Memoria RAM" value={on ? pct(ramPct(s)) : "—"}
          sub={on && s?.ram_total_bytes ? `${gb(s.ram_used_bytes).replace(" GB", "")} / ${gb(s.ram_total_bytes)}` : undefined} points={series("ram")} />
        <MonitorCard icon={<Thermometer size={20} />} label="Temperatura CPU" value={on && s?.temperature_c != null ? `${Math.round(s.temperature_c)} °C` : "—"}
          sub={s?.temperature_c == null ? "Sensor no disponible en este equipo" : undefined} points={series("temp")} unit=" °C" max={110} />
        <MonitorCard icon={<Thermometer size={20} />} label="Temperatura GPU" value={on && s?.gpu_temperature_c != null ? `${Math.round(s.gpu_temperature_c)} °C` : "—"}
          sub={s?.gpu_temperature_c == null ? "Sensor no disponible en este equipo" : undefined} points={series("gpu")} unit=" °C" max={110} />
        <MonitorCard icon={<HardDrive size={20} />} label="Almacenamiento" value={disk ? pct(disk.pct) : "—"}
          sub={disk ? `${gb(disk.used).replace(" GB", "")} / ${gb(disk.total)} usados` : undefined} points={series("disk")} />
      </div>
      {!on && <p className="muted small center-text">El ordenador está desconectado: las gráficas muestran solo lecturas guardadas.</p>}
    </>
  );
}

function MonitorCard({ icon, label, value, sub, points, unit, max }: {
  icon: ReactNode; label: string; value: string; sub?: string; points: { ts: number; v: number | null }[]; unit?: string; max?: number;
}) {
  return (
    <div className="card monitor-card">
      <div className="monitor-top"><span className="monitor-icon" aria-hidden>{icon}</span><span className="monitor-label">{label}</span><strong>{value}</strong></div>
      {sub && <small className="muted">{sub}</small>}
      <Spark points={points} unit={unit} max={max} label={label} />
    </div>
  );
}

// ============================================================ automations
type Template = "minutes" | "daily" | "weekly";
const TEMPLATES: { t: Template; icon: ReactNode; title: string; sub: string }[] = [
  { t: "minutes", icon: <Timer size={22} />, title: "Apagar en X minutos", sub: "Apaga el ordenador tras un tiempo." },
  { t: "daily", icon: <CalendarClock size={22} />, title: "Apagar a una hora", sub: "Programa un apagado diario." },
  { t: "weekly", icon: <CalendarDays size={22} />, title: "Programación semanal", sub: "Elige días y hora." },
];

function lastResult(s: Schedule) {
  if (!s.last_status) return null;
  if (s.last_status === "SKIPPED_LATE") return { text: "Omitida: el servidor no pudo ejecutarla a tiempo", tone: "bad" as const };
  if (s.last_status.startsWith("FAILED: ")) return { text: `Falló: ${errText(s.last_status.slice(8))}`, tone: "bad" as const };
  if (s.last_status === "SENT") return { text: "Enviada al ordenador", tone: "ok" as const };
  return { text: s.last_status, tone: "muted" as const };
}

export function Automations({ data }: { data: Data }) {
  const [form, setForm] = useState<Template | null>(null);
  const [open, setOpen] = useState<Schedule | null>(null);
  const [err, setErr] = useState("");
  const name = (id: string) => data.devices.find((d) => d.id === id)?.name ?? "Ordenador";
  const ran = data.schedules.filter((s) => s.last_run_at).sort((a, b) => b.last_run_at!.localeCompare(a.last_run_at!)).slice(0, 10);

  async function toggle(s: Schedule, enabled: boolean) {
    setErr("");
    try { await api(`/api/schedules/${s.id}`, { method: "PATCH", body: JSON.stringify({ enabled }) }); data.reload(); }
    catch (e) { setErr(errText((e as Error).message)); }
  }

  return (
    <>
      <Header title="Automatizaciones" sub={`${data.schedules.length} de 20 · se ejecutan desde el servidor aunque cierres la app`} />
      <div className="template-list">
        {TEMPLATES.map((x) => (
          <button key={x.t} className="card template" disabled={!data.devices.length} onClick={() => setForm(x.t)}>
            <span className="tool-icon accent">{x.icon}</span>
            <span className="grow"><strong>{x.title}</strong><small className="muted">{x.sub}</small></span>
            <Plus size={18} className="muted" aria-hidden />
          </button>
        ))}
      </div>
      {!data.devices.length && <p className="muted small">Vincula un ordenador para crear automatizaciones.</p>}

      {err && <p className="notice bad">{err}</p>}
      <div className="detail-grid auto-grid">
        <Panel title="Programadas">
          {data.schedules.length === 0 && <EmptyState icon={<CalendarClock size={28} />} title="Aún no hay automatizaciones" text="Elige una plantilla de arriba para crear la primera." />}
          <div className="schedule-list">
            {data.schedules.map((s) => {
              const Icon = OP_ICON[s.operation], r = lastResult(s);
              return (
                <div key={s.id} className="schedule" role="button" tabIndex={0} onClick={() => setOpen(s)} onKeyDown={(e) => e.key === "Enter" && setOpen(s)}>
                  <Icon size={20} className={s.operation === "SHUTDOWN" ? "danger-text" : "accent"} aria-hidden />
                  <span className="grow">
                    <strong>{OP_LABEL[s.operation]} · {name(s.device_id)}</strong>
                    <small className="muted">{scheduleText(s)}</small>
                    <small className="muted">{s.enabled && s.next_run_at ? `Próxima: ${when(s.next_run_at)}` : s.enabled ? "Sin próxima ejecución" : "Desactivada"}
                      {r && <> · <span className={r.tone === "bad" ? "danger-text" : ""}>{r.text}</span></>}</small>
                  </span>
                  <Toggle on={s.enabled} label={`Activar ${OP_LABEL[s.operation]} ${name(s.device_id)}`} onChange={(v) => toggle(s, v)}
                    disabled={s.kind === "once" && !s.enabled && (!s.next_run_at || Date.parse(s.next_run_at) < Date.now())} />
                </div>
              );
            })}
          </div>
        </Panel>
        <Panel title="Últimas ejecuciones" sub="La más reciente de cada automatización">
          {!ran.length ? <EmptyState title="Ninguna se ha ejecutado todavía" /> : (
            <ul className="history">
              {ran.map((s) => {
                const r = lastResult(s);
                return (
                  <li key={s.id}>
                    <span className={`history-dot ${r?.tone ?? "muted"}`} aria-hidden />
                    <span className="grow"><strong>{OP_LABEL[s.operation]}</strong><span className="muted"> · {name(s.device_id)}</span>{r && <small className={r.tone === "bad" ? "danger-text" : "muted"}>{r.text}</small>}</span>
                    <time className="muted small" dateTime={s.last_run_at!}>{ago(s.last_run_at)}</time>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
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
              <button type="button" key={m} aria-pressed={minutes === m} className={`chip ${minutes === m ? "active" : ""}`} onClick={() => setMinutes(m)}>{m < 60 ? `${m} min` : `${m / 60} h`}</button>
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
  const r = lastResult(s);
  return (
    <Sheet title={`${OP_LABEL[s.operation]} ${name}`} onClose={onClose}>
      <dl className="kv">
        <dt>Cuándo</dt><dd>{scheduleText(s)}</dd>
        <dt>Estado</dt><dd>{s.enabled ? "Activa" : "Desactivada"}</dd>
        {s.enabled && s.next_run_at && <><dt>Próxima</dt><dd>{new Date(s.next_run_at).toLocaleString("es-ES", { weekday: "long", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</dd></>}
        <dt>Última</dt><dd>{s.last_run_at ? `${ago(s.last_run_at)}${r ? ` · ${r.text}` : ""}` : "Nunca"}</dd>
      </dl>
      <button className="btn danger-outline" onClick={remove}><Trash2 size={18} /> Eliminar automatización</button>
      {err && <p className="notice bad">{err}</p>}
    </Sheet>
  );
}

// ============================================================ add device
export function AddDevice({ data, go }: { data: Data; go: (p: string) => void }) {
  const [code, setCode] = useState<{ code: string; expires_at: string } | null>(null);
  const [err, setErr] = useState(""), [left, setLeft] = useState(0), [copied, setCopied] = useState(false), [cmdCopied, setCmdCopied] = useState(false);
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
      <Header title="Vincular un ordenador" back crumbs={[["Equipos", "#/devices"], ["Vincular"]]} />
      <div className="card pair">
        <p className="muted">¿Estás delante del ordenador? Instala el agente y escanea el QR que muestra, sin escribir códigos.</p>
        <ScanButton go={go} />
        <button className="btn" onClick={() => go("/share")}><Share2 size={18} /> Me han compartido un ordenador</button>
        <p className="muted small">O usa un código:</p>
        <div className="step"><span className="step-n">1</span><div><strong>Descarga e instala el agente</strong>
          <p className="muted"><b>Windows 10/11:</b> descarga PC Control Agent en el ordenador.</p>
          <a className="btn small" href={AGENT_DOWNLOAD} target="_blank" rel="noreferrer"><Download size={16} /> Descargar agente</a>
          <p className="muted"><b>Linux</b> (Ubuntu, Zorin, Mint…): abre un terminal y pega esta línea.</p>
          <div className="code-box cmd">
            <code>{LINUX_INSTALL}</code>
            <button className="icon-btn" aria-label="Copiar comando de Linux" onClick={() => { navigator.clipboard.writeText(LINUX_INSTALL); setCmdCopied(true); setTimeout(() => setCmdCopied(false), 2000); }}>
              {cmdCopied ? <Check size={20} className="accent" /> : <Copy size={20} />}
            </button>
          </div></div></div>
        <div className="step"><span className="step-n">2</span><div><strong>Introduce el código de vinculación</strong>
          <p className="muted">En Windows haz <b>doble clic</b> en el archivo descargado y acepta el permiso de administrador; en Linux te pedirá tu contraseña. Luego escribe este código cuando te lo pida.</p></div></div>

        {paired ? (
          <div className="paired"><Check size={32} className="accent" /><p>Ordenador vinculado</p><button className="btn primary" onClick={() => go("/devices")}>Ver mis equipos</button></div>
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

/** Redeems an invitation to someone else's PC (link #/share?code=… or typed). Works for any account, teachers too. */
export function JoinShare({ data, go }: { data: Data; go: (p: string) => void }) {
  const [code, setCode] = useState(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("code") ?? "");
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  async function join(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr("");
    try {
      const r = await api<{ device_id: string }>("/api/shares/join", { method: "POST", body: JSON.stringify({ code }) });
      await data.reload(); go(`/devices/${r.device_id}`);
    } catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false);
  }
  return (
    <>
      <Header title="Ordenador compartido" back crumbs={[["Equipos", "#/devices"], ["Compartido"]]} />
      <div className="card pair">
        <p className="muted">Escribe el código que te ha pasado el dueño del ordenador. Lo verás junto a los tuyos, y él puede quitarte el acceso cuando quiera.</p>
        <form className="sheet-form" onSubmit={join}>
          <label>Código<input value={code} maxLength={12} autoCapitalize="characters" onChange={(e) => setCode(e.target.value)} autoFocus /></label>
          <button className="btn primary" disabled={busy || !code.trim()}>Ver el ordenador</button>
        </form>
        {err && <p className="notice bad">{err}</p>}
      </div>
    </>
  );
}

// ============================================================ profile
export function Profile({ data, session, name }: { data: Data; session: Session; name: string }) {
  const [editing, setEditing] = useState(false), [value, setValue] = useState(name), [err, setErr] = useState("");
  const [theme, setTheme] = useState(currentTheme);
  async function save(e: FormEvent) {
    e.preventDefault();
    const { error } = await supabase.from("profiles").update({ display_name: value.trim() }).eq("id", session.user.id);
    if (error) return setErr(error.message);
    setEditing(false); data.reload();
  }
  const t = termsOf(data), kind = data.center ? cap(t.member) : data.myRequest?.status === "approved" ? t.org : data.pending ? "Propietario de la plataforma" : "Personal";
  return (
    <>
      <Header title="Perfil y configuración" />
      <div className="profile-grid">
        <div className="stack">
          <div className="card profile">
            <span className="avatar big">{name.slice(0, 1).toUpperCase()}</span>
            {editing ? (
              <form onSubmit={save} className="sheet-form grow inline-form"><input value={value} maxLength={80} aria-label="Nombre" onChange={(e) => setValue(e.target.value)} autoFocus /><button className="btn primary small">Guardar</button></form>
            ) : (
              <div className="grow"><strong>{name}</strong><small className="muted">{session.user.email}</small></div>
            )}
            {!editing && <button className="icon-btn" aria-label="Cambiar nombre" onClick={() => setEditing(true)}><Pencil size={18} /></button>}
          </div>
          {err && <p className="notice bad">{err}</p>}
          <Panel title="Mi cuenta">
            <dl className="kv">
              <dt>Tipo</dt><dd>{kind}</dd>
              <dt>Ordenadores</dt><dd>{data.devices.length}</dd>
              <dt>Automatizaciones</dt><dd>{data.schedules.length} de 20</dd>
              <dt>Zona horaria</dt><dd>{Intl.DateTimeFormat().resolvedOptions().timeZone}</dd>
            </dl>
          </Panel>
          <Panel title="Apariencia" sub="Se guarda en este dispositivo">
            <div className="segmented" role="group" aria-label="Tema">
              {(["dark", "light"] as const).map((k) => <button key={k} aria-pressed={theme === k} className={theme === k ? "active" : ""} onClick={() => setTheme(applyTheme(k))}>{k === "dark" ? "Oscuro" : "Claro"}</button>)}
            </div>
          </Panel>
          <button className="btn danger-outline" onClick={() => supabase.auth.signOut({ scope: "local" })}><LogOut size={18} /> Cerrar sesión aquí</button>
          <Sessions />
        </div>
        <div className="stack"><CenterCard data={data} /></div>
      </div>
      <p className="muted small center-text">PC CONTROL · Your PC. Your Control. Anywhere.</p>
    </>
  );
}
