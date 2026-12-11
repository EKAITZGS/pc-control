// Dev only: real screens rendered with sample data (see preview.html).
// ?theme=light&s=dash | devices | detail[&id=a|b|c&tab=summary|remote|apps|system|monitor|history|settings] | remote | monitor | automations | alerts | groups | group
import { createRoot } from "react-dom/client";
import { Activity, Bell, CalendarClock, House, Monitor, MonitorPlay, User, Users, type LucideIcon } from "lucide-react";
import "../src/styles.css";
import { Automations, Dashboard, DeviceDetail, Devices, Monitoring, Remote } from "../src/screens";
import { Alerts } from "../src/Alerts";
import { GroupDetail, Groups } from "../src/Groups";
import { Logo } from "../src/ui";
import type { Data } from "../src/data";

const q = new URLSearchParams(location.search);
if (q.get("theme") === "light") document.documentElement.dataset.theme = "light";
const s = q.get("s") ?? "dash", rooms = s.startsWith("group");
const now = Date.now(), iso = (msAgo: number) => new Date(now - msAgo).toISOString();
const st = (id: string, online: boolean, extra: Partial<Data["status"][string]> = {}): Data["status"][string] => ({
  device_id: id, online, last_seen_at: iso(online ? 5_000 : 3 * 3_600_000), cpu_percent: 23, ram_used_bytes: 15e9, ram_total_bytes: 32e9,
  temperature_c: 61, gpu_temperature_c: 47, uptime_seconds: 8_615,
  system_info: { os: "Windows 11 Pro 25H2", cpu_model: "AMD Ryzen 7 5800X (muestra)", agent_version: "0.12.0" },
  disks: [{ name: "C:\\", total_bytes: 512e9, free_bytes: 80e9 }], ...extra,
});
const data: Data = {
  loaded: true, center: null, teachers: [], shares: [], me: "u1", myRequest: null, pending: null, requests: [], ops7d: 12, profile: null, plan: null,
  groups: rooms ? [{ id: "g1", name: "Aula 1.º A (muestra)", settings: {} }, { id: "g2", name: "Informática (muestra)", settings: {} }] : [],
  devices: [
    { id: "a", name: "Ordenador casa (muestra)", os_version: "Windows 11 Pro", created_at: iso(9e8), group_id: null },
    { id: "b", name: "Portátil (muestra)", os_version: "Windows 11 Home", created_at: iso(8e8), group_id: null },
    { id: "c", name: "PC del salón (muestra)", os_version: "Windows 11 Pro", created_at: iso(7e8), group_id: rooms ? "g1" : null },
  ],
  status: { a: st("a", true), b: st("b", true, { temperature_c: 91, cpu_percent: 97, gpu_temperature_c: null }), c: st("c", false) },
  notes: [{ id: 2, device_id: "b", title: "Juego cerrado", body: "Portátil: ha intentado jugar a Fortnite (muestra).", created_at: iso(600_000) },
    { id: 1, device_id: "a", title: "PC encendido", body: "Se ha encendido Ordenador casa (muestra).", created_at: iso(3_600_000) }],
  schedules: [
    { id: "s1", device_id: "a", operation: "SHUTDOWN", kind: "weekly", time_of_day: "23:30:00", days: [1, 2, 3, 4, 5], timezone: "Europe/Madrid",
      next_run_at: new Date(now + 5 * 3_600_000).toISOString(), enabled: true, last_run_at: iso(86_400_000), last_status: "SENT", created_at: iso(9e8) },
    { id: "s2", device_id: "b", operation: "RESTART", kind: "weekly", time_of_day: "07:00:00", days: [0, 6], timezone: "Europe/Madrid",
      next_run_at: null, enabled: false, last_run_at: iso(3 * 86_400_000), last_status: "FAILED: DEVICE_OFFLINE", created_at: iso(8e8) },
  ],
  reload: () => {},
};
const go = (p: string) => console.log("go", p);
const nav: [string, string, LucideIcon][] = [["dash", "Inicio", House], ...(rooms ? [["groups", "Aulas", Users] as [string, string, LucideIcon]] : []),
  ["devices", "Equipos", Monitor], ["remote", "Control remoto", MonitorPlay], ["monitor", "Monitorización", Activity],
  ["automations", "Automatizaciones", CalendarClock], ["alerts", "Alertas", Bell]];
const tabs: [string, string, LucideIcon][] = [["dash", "Inicio", House], ["devices", "Equipos", Monitor], ["remote", "Control", MonitorPlay], ["alerts", "Alertas", Bell], ["profile", "Perfil", User]];
const screen = s === "devices" ? <Devices data={data} go={go} />
  : s === "detail" ? <DeviceDetail data={data} id={q.get("id") ?? "b"} tab={q.get("tab") ?? undefined} go={go} />
  : s === "remote" ? <Remote data={data} go={go} />
  : s === "alerts" ? <Alerts data={data} go={go} />
  : s === "automations" ? <Automations data={data} />
  : s === "groups" ? <Groups data={data} go={go} />
  : s === "group" ? <GroupDetail data={data} id="g1" go={go} />
  : s === "monitor" ? <Monitoring data={data} id="a" go={go} />
  : <Dashboard data={data} name="Ekaitz" go={go} />;

createRoot(document.getElementById("root")!).render(
  <div className="shell">
    <aside className="sidebar"><Logo size={18} />
      <div className="workspace"><span className="dot on" /><span className="grow"><strong>Espacio personal</strong><small className="muted">3 equipos</small></span></div>
      <nav><div className="nav-section"><p className="nav-title">Workspace</p>
        {nav.map(([k, l, I]) => <a key={k} className={s === k ? "active" : ""} href={`?s=${k}`}><I size={18} />{l}</a>)}</div></nav>
      <a className="sidebar-user" href="#"><span className="avatar">E</span><span className="grow"><strong>Ekaitz</strong><small>Perfil y configuración</small></span></a>
    </aside>
    <main className="content">{screen}</main>
    <nav className="tabbar">{tabs.map(([k, l, I]) => <a key={k} className={s === k ? "active" : ""} href={`?s=${k}`}><I size={22} /><span>{l}</span></a>)}</nav>
  </div>,
);
