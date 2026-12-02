import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { Activity, Bell, CalendarClock, ShieldCheck, ChevronRight, House, LayoutDashboard, Monitor, Settings, User, Users } from "lucide-react";
import { supabase } from "./api";
import { Auth, NewPassword } from "./Auth";
import { lastSeenAlert, useData, useOnline, useRoute } from "./data";
import { Alerts } from "./Alerts";
import { Admin, CenterView } from "./Center";
import { LinkPc } from "./Link";
import { AddDevice, Automations, Dashboard, DeviceDetail, Devices, Monitoring, Profile } from "./screens";
import { Parental } from "./Parental";
import { GroupDetail, Groups } from "./Groups";
import { Logo } from "./ui";

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [recovery, setRecovery] = useState(false);
  const online = useOnline();

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === "PASSWORD_RECOVERY") setRecovery(true);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  return (
    <>
      {!online && <div className="offline-banner" role="status">Sin conexión a Internet · los datos pueden no estar actualizados</div>}
      {session === undefined ? <div className="boot"><Logo size={28} /></div>
        : recovery && session ? <NewPassword onDone={() => setRecovery(false)} />
        : session ? <Shell session={session} /> : <Auth />}
    </>
  );
}

const NAV = [
  { key: "", label: "Inicio", desktop: "Dashboard", icon: House, dIcon: LayoutDashboard },
  { key: "groups", label: "Aulas", desktop: "Aulas y grupos", icon: Users, dIcon: Users },
  { key: "admin", label: "Admin", desktop: "Administración", icon: ShieldCheck, dIcon: ShieldCheck },
  { key: "alerts", label: "Alertas", desktop: "Alertas", icon: Bell, dIcon: Bell },
  { key: "devices", label: "Equipos", desktop: "Equipos", icon: Monitor, dIcon: Monitor },
  { key: "monitor", label: "Monitorización", desktop: "Monitorización", icon: Activity, dIcon: Activity, wide: true },
  { key: "automations", label: "Automat.", desktop: "Automatizaciones", icon: CalendarClock, dIcon: CalendarClock, wide: true },
  { key: "profile", label: "Perfil", desktop: "Configuración", icon: User, dIcon: Settings },
];

function Shell({ session }: { session: Session }) {
  const data = useData();
  const [route, go] = useRoute();
  const [first, id] = route;
  const section = first?.split("?")[0]; // "join?code=…" is a teacher invitation link
  const name = data.profile?.display_name || (session.user.email ?? "").split("@")[0];
  const active = section === "add" || section === "parental" || section === "link" ? "devices" : section === "join" ? "profile" : section ?? "";

  const isCenter = !!(data.center || data.myRequest?.status === "approved" || data.groups.length); // the platform owner is not a center
  const nav = NAV.filter((n) => (n.key !== "groups" || isCenter) && (n.key !== "admin" || data.pending !== null));
  const seen = lastSeenAlert();
  const unread = data.notes.filter((n) => n.id > seen).length + (data.pending?.length ?? 0);
  const badge = (key: string) => key === "alerts" && unread > 0 && section !== "alerts" && <b className="badge" aria-label={`${unread} sin leer`}>{unread > 99 ? "99+" : unread}</b>;

  let screen;
  switch (section) {
    case "devices": screen = id ? <DeviceDetail data={data} id={id} go={go} /> : <Devices data={data} go={go} />; break;
    case "groups": screen = !id ? <Groups data={data} go={go} />
      : route[2] === "settings" && data.groups.some((g) => g.id === id) ? <Parental key={id} data={data} id={id} group={data.groups.find((g) => g.id === id)} />
      : <GroupDetail key={id} data={data} id={id} go={go} />; break;
    case "monitor": screen = <Monitoring data={data} id={id} go={go} />; break;
    case "automations": screen = <Automations data={data} />; break;
    case "join": case "profile": screen = <Profile data={data} session={session} name={name} />; break;
    case "add": screen = data.center ? <Devices data={data} go={go} /> : <AddDevice data={data} go={go} />; break;
    case "link": screen = <LinkPc data={data} go={go} />; break;
    case "admin": screen = data.pending !== null ? (id ? <CenterView id={id} go={go} /> : <Admin data={data} go={go} />) : <Dashboard data={data} name={name} go={go} />; break;
    case "alerts": screen = <Alerts data={data} go={go} />; break;
    case "parental": screen = id ? <Parental data={data} id={id} /> : <Devices data={data} go={go} />; break;
    default: screen = <Dashboard data={data} name={name} go={go} />;
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <Logo size={20} />
        <nav>{nav.map((n) => (
          <a key={n.key} href={`#/${n.key}`} className={active === n.key ? "active" : ""} aria-current={active === n.key ? "page" : undefined}>
            <n.dIcon size={20} />{n.desktop}{badge(n.key)}
          </a>
        ))}</nav>
        <a className="sidebar-user" href="#/profile">
          <span className="avatar">{name.slice(0, 1).toUpperCase()}</span>
          <span className="grow"><strong>{name}</strong><small>{data.center ? `Profesor · ${data.center.center_name}` : data.pending ? "Propietario" : data.myRequest?.status === "approved" ? "Centro educativo" : "Mi cuenta"}</small></span>
          <ChevronRight size={18} />
        </a>
      </aside>
      <main className="content">{screen}</main>
      <nav className="tabbar">{nav.filter((n) => !n.wide).map((n) => (
        <a key={n.key} href={`#/${n.key}`} className={active === n.key ? "active" : ""} aria-current={active === n.key ? "page" : undefined}>
          <n.icon size={22} strokeWidth={active === n.key ? 2.4 : 1.8} /><span>{n.label}</span>{badge(n.key)}
        </a>
      ))}</nav>
    </div>
  );
}
