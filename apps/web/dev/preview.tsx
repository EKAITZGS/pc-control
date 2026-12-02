// Dev only: real screens rendered with sample data (see preview.html). ?s=dash | devices | detail | alerts | groups | group | monitor
import { createRoot } from "react-dom/client";
import { Bell, House, LayoutDashboard, Monitor, User } from "lucide-react";
import "../src/styles.css";
import { Dashboard, DeviceDetail, Devices, Monitoring } from "../src/screens";
import { Alerts } from "../src/Alerts";
import { GroupDetail, Groups } from "../src/Groups";
import { Logo } from "../src/ui";
import type { Data } from "../src/data";

const now = Date.now(), iso = (msAgo: number) => new Date(now - msAgo).toISOString();
const st = (id: string, online: boolean, extra: Partial<Data["status"][string]> = {}): Data["status"][string] => ({
  device_id: id, online, last_seen_at: iso(online ? 5_000 : 3 * 3_600_000), cpu_percent: 23, ram_used_bytes: 15e9, ram_total_bytes: 32e9,
  temperature_c: 61, gpu_temperature_c: 47, uptime_seconds: 8_615, system_info: { os: "Windows 11 Pro 25H2" },
  disks: [{ name: "C:\\", total_bytes: 512e9, free_bytes: 80e9 }], ...extra,
});
const data: Data = {
  loaded: true, center: null, teachers: [], myRequest: null, pending: null, requests: [], schedules: [], ops7d: 12, profile: null, plan: null,
  groups: new URLSearchParams(location.search).get("s")?.startsWith("group") ? [{ id: "g1", name: "Aula 1.º A (muestra)", settings: {} }, { id: "g2", name: "Informática (muestra)", settings: {} }] : [],
  devices: [
    { id: "a", name: "Ordenador casa (muestra)", os_version: "Windows 11 Pro", created_at: iso(9e8), group_id: null },
    { id: "b", name: "Portátil (muestra)", os_version: "Windows 11 Home", created_at: iso(8e8), group_id: null },
    { id: "c", name: "PC del salón (muestra)", os_version: "Windows 11 Pro", created_at: iso(7e8), group_id: new URLSearchParams(location.search).get("s")?.startsWith("group") ? "g1" : null },
  ],
  status: { a: st("a", true), b: st("b", true, { temperature_c: 91, cpu_percent: 97 }), c: st("c", false) },
  notes: [{ id: 2, device_id: "b", title: "Juego cerrado", body: "Portátil: ha intentado jugar a Fortnite (muestra).", created_at: iso(600_000) },
    { id: 1, device_id: "a", title: "PC encendido", body: "Se ha encendido Ordenador casa (muestra).", created_at: iso(3_600_000) }],
  reload: () => {},
};
const s = new URLSearchParams(location.search).get("s") ?? "dash";
const go = (p: string) => console.log("go", p);
createRoot(document.getElementById("root")!).render(
  <div className="shell">
    <aside className="sidebar"><Logo size={20} />
      <nav><a className={s === "dash" ? "active" : ""} href="?s=dash"><LayoutDashboard size={20} />Dashboard</a>
        <a className={s === "devices" ? "active" : ""} href="?s=devices"><Monitor size={20} />Equipos</a></nav></aside>
    <main className="content">{s === "devices" ? <Devices data={data} go={go} /> : s === "detail" ? <DeviceDetail data={data} id={new URLSearchParams(location.search).get("id") ?? "b"} go={go} /> : s === "alerts" ? <Alerts data={data} go={go} />
      : s === "groups" ? <Groups data={data} go={go} /> : s === "group" ? <GroupDetail data={data} id="g1" go={go} /> : s === "monitor" ? <Monitoring data={data} id="a" go={go} /> : <Dashboard data={data} name="Ekaitz" go={go} />}</main>
    <nav className="tabbar"><a className={s === "dash" ? "active" : ""} href="?s=dash"><House size={22} /><span>Inicio</span></a>
      <a href="#"><Bell size={22} /><span>Alertas</span></a><a className={s === "devices" ? "active" : ""} href="?s=devices"><Monitor size={22} /><span>Equipos</span></a>
      <a href="#"><User size={22} /><span>Perfil</span></a></nav>
  </div>,
);
