import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { Activity, CalendarClock, ChevronRight, House, LayoutDashboard, Monitor, Settings, User } from "lucide-react";
import { supabase } from "./api";
import { Auth, NewPassword } from "./Auth";
import { useData, useOnline, useRoute } from "./data";
import { AddDevice, Automations, Dashboard, DeviceDetail, Devices, Monitoring, Profile } from "./screens";
import { Parental } from "./Parental";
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
  { key: "devices", label: "Dispositivos", desktop: "Dispositivos", icon: Monitor, dIcon: Monitor },
  { key: "monitor", label: "Monitorización", desktop: "Monitorización", icon: Activity, dIcon: Activity },
  { key: "automations", label: "Automat.", desktop: "Automatizaciones", icon: CalendarClock, dIcon: CalendarClock },
  { key: "profile", label: "Perfil", desktop: "Configuración", icon: User, dIcon: Settings },
];

function Shell({ session }: { session: Session }) {
  const data = useData();
  const [route, go] = useRoute();
  const [section, id] = route;
  const name = data.profile?.display_name || (session.user.email ?? "").split("@")[0];
  const active = section === "add" || section === "parental" ? "devices" : section ?? "";

  let screen;
  switch (section) {
    case "devices": screen = id ? <DeviceDetail data={data} id={id} go={go} /> : <Devices data={data} go={go} />; break;
    case "monitor": screen = <Monitoring data={data} id={id} go={go} />; break;
    case "automations": screen = <Automations data={data} />; break;
    case "profile": screen = <Profile data={data} session={session} name={name} />; break;
    case "add": screen = <AddDevice data={data} go={go} />; break;
    case "parental": screen = id ? <Parental data={data} id={id} /> : <Devices data={data} go={go} />; break;
    default: screen = <Dashboard data={data} name={name} go={go} />;
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <Logo size={20} />
        <nav>{NAV.map((n) => (
          <a key={n.key} href={`#/${n.key}`} className={active === n.key ? "active" : ""} aria-current={active === n.key ? "page" : undefined}>
            <n.dIcon size={20} />{n.desktop}
          </a>
        ))}</nav>
        <a className="sidebar-user" href="#/profile">
          <span className="avatar">{name.slice(0, 1).toUpperCase()}</span>
          <span className="grow"><strong>{name}</strong><small>{data.plan?.plan === "premium" ? "Plan Premium" : "Plan Free"}</small></span>
          <ChevronRight size={18} />
        </a>
      </aside>
      <main className="content">{screen}</main>
      <nav className="tabbar">{NAV.map((n) => (
        <a key={n.key} href={`#/${n.key}`} className={active === n.key ? "active" : ""} aria-current={active === n.key ? "page" : undefined}>
          <n.icon size={22} strokeWidth={active === n.key ? 2.4 : 1.8} /><span>{n.label}</span>
        </a>
      ))}</nav>
    </div>
  );
}
