import { useEffect, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  Activity, Bell, CalendarClock, ChevronRight, Eye, GraduationCap, House, Monitor, MonitorPlay, ShieldCheck, User, Users, type LucideIcon,
} from "lucide-react";
import { api, supabase, type Terms } from "./api";
import { Auth, NewPassword } from "./Auth";
import { lastSeenAlert, termsOf, useData, useOnline, useRoute, type Data } from "./data";
import { Alerts } from "./Alerts";
import { Admin, CenterCard, CenterView } from "./Center";
import { LinkPc } from "./Link";
import { AddDevice, Automations, Dashboard, DeviceDetail, Devices, JoinShare, Monitoring, Profile, Remote } from "./screens";
import { Parental } from "./Parental";
import { GroupDetail, Groups } from "./Groups";
import { Watch } from "./Watch";
import { Header, Logo } from "./ui";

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
      <a className="skip-link" href="#main">Saltar al contenido</a>
      {!online && <div className="offline-banner" role="status">Sin conexión a Internet · los datos pueden no estar actualizados</div>}
      {session === undefined ? <div className="boot"><Logo size={28} /></div>
        : recovery && session ? <NewPassword onDone={() => setRecovery(false)} />
        : session ? <Shell session={session} /> : <Auth />}
    </>
  );
}

type Item = { key: string; label: string; short?: string; icon: LucideIcon };
type Role = { center: boolean; centerAdmin: boolean; owner: boolean; groups: boolean };

/** What this account can use, from real data: teachers and center admins see classrooms; only the platform owner sees Administration. */
function roleOf(data: Data): Role {
  // Only an approved organization has members; an account that stopped being one keeps its groups, nothing more.
  const centerAdmin = !data.center && data.myRequest?.status === "approved", center = !!data.center || centerAdmin;
  return { center, centerAdmin, owner: data.pending !== null, groups: center || data.groups.length > 0 };
}

function sections(r: Role, t: Terms): { title: string; items: Item[] }[] {
  const out = [{
    title: "Workspace", items: [
      { key: "", label: "Inicio", icon: House },
      ...(r.groups ? [{ key: "groups", label: t.groups, short: t.groups.length > 8 ? "Grupos" : undefined, icon: Users }] : []),
      { key: "devices", label: "Equipos", icon: Monitor },
      { key: "remote", label: "Control remoto", short: "Control", icon: MonitorPlay },
      { key: "monitor", label: "Monitorización", icon: Activity },
      { key: "automations", label: "Automatizaciones", icon: CalendarClock },
      { key: "alerts", label: "Alertas", icon: Bell },
      // Organizations: one screen to leave open on the office computer instead of alerts on the phone all day.
      ...(r.center ? [{ key: "watch", label: "Vigilancia", icon: Eye }] : []),
    ],
  }];
  if (r.centerAdmin) out.push({ title: t.org, items: [{ key: "teachers", label: t.members, icon: GraduationCap }] });
  if (r.owner) out.push({ title: "Plataforma", items: [{ key: "admin", label: "Administración", short: "Admin", icon: ShieldCheck }] });
  return out;
}

/** Phone tab bar: five places at most, chosen by role. The rest is one tap away from Inicio. */
function mobileKeys(r: Role) {
  if (r.groups && r.owner) return ["", "groups", "devices", "admin", "profile"]; // the owner with groups (test mode, support) keeps Administration
  if (r.groups) return ["", "groups", "devices", "alerts", "profile"];
  if (r.owner) return ["", "devices", "alerts", "admin", "profile"];
  return ["", "devices", "remote", "alerts", "profile"];
}

function Shell({ session }: { session: Session }) {
  const data = useData();
  const [route, go] = useRoute();
  const [first, id] = route;
  const section = first?.split("?")[0]; // "join?code=…" is a teacher invitation link
  const name = data.profile?.display_name || (session.user.email ?? "").split("@")[0];
  const active = section === "add" || section === "parental" || section === "link" || section === "share" ? "devices" : section === "join" ? "profile" : section ?? "";

  const role = roleOf(data), t = termsOf(data);
  const nav = sections(role, t);
  // The organization chosen at sign-up is sent once, on the first sign-in (it needed a session); then the wish is cleared.
  const sent = useRef(false);
  useEffect(() => {
    const m = session.user.user_metadata as { requested_kind?: string; org_name?: string };
    if (sent.current || !data.loaded || !m.requested_kind || !m.org_name || data.myRequest || data.center) return;
    sent.current = true;
    api("/api/center/request", { method: "POST", body: JSON.stringify({ name: m.org_name, kind: m.requested_kind }) })
      .then(() => supabase.auth.updateUser({ data: { requested_kind: null, org_name: null } }))
      .then(() => data.reload())
      .catch(() => { sent.current = false; });
  }, [data.loaded, data.myRequest, data.center, session]);
  const all: Item[] = [...nav.flatMap((s) => s.items), { key: "profile", label: "Perfil", icon: User }];
  const tabs = mobileKeys(role).map((k) => all.find((i) => i.key === k)).filter((i): i is Item => !!i);
  const seen = lastSeenAlert();
  const unread = data.notes.filter((n) => n.id > seen).length;
  const badge = (key: string) => {
    const n = key === "alerts" ? unread : key === "admin" ? data.pending?.length ?? 0 : 0;
    return n > 0 && section !== key && <b className="badge" aria-label={`${n} pendientes`}>{n > 99 ? "99+" : n}</b>;
  };
  const account = data.center ? `${t.member[0].toUpperCase()}${t.member.slice(1)} · ${data.center.center_name}` : role.centerAdmin ? data.myRequest?.center_name ?? t.org
    : role.owner ? "Propietario" : "Espacio personal";

  let screen;
  switch (section) {
    case "devices": screen = id ? <DeviceDetail data={data} id={id} go={go} tab={route[2]} /> : <Devices data={data} go={go} />; break;
    case "groups": screen = !id ? <Groups data={data} go={go} />
      : route[2] === "settings" && data.groups.some((g) => g.id === id) ? <Parental key={id} data={data} id={id} group={data.groups.find((g) => g.id === id)} />
      : <GroupDetail key={id} data={data} id={id} go={go} />; break;
    case "remote": screen = <Remote data={data} go={go} />; break;
    case "monitor": screen = <Monitoring data={data} id={id} go={go} />; break;
    case "automations": screen = <Automations data={data} />; break;
    case "teachers": screen = role.centerAdmin ? <><Header title={t.members} sub={`Invita ${t.members.toLowerCase()} y elige qué ${t.groups.toLowerCase()} controla cada uno`} /><CenterCard data={data} /></> : <Dashboard data={data} name={name} go={go} />; break;
    case "join": case "profile": screen = <Profile data={data} session={session} name={name} />; break;
    case "add": screen = data.center ? <Devices data={data} go={go} /> : <AddDevice data={data} go={go} />; break;
    case "link": screen = <LinkPc data={data} go={go} />; break;
    case "share": screen = <JoinShare data={data} go={go} />; break;
    case "admin": screen = role.owner ? (id ? <CenterView id={id} go={go} reload={data.reload} /> : <Admin data={data} go={go} />) : <Dashboard data={data} name={name} go={go} />; break;
    case "alerts": screen = <Alerts data={data} go={go} />; break;
    case "watch": screen = <Watch data={data} go={go} />; break;
    case "parental": screen = id ? <Parental data={data} id={id} /> : <Devices data={data} go={go} />; break;
    default: screen = <Dashboard data={data} name={name} go={go} />;
  }

  return (
    <div className="shell">
      <aside className="sidebar" aria-label="Navegación principal">
        <Logo size={18} />
        <div className="workspace"><span className="dot on" aria-hidden /><span className="grow"><strong>{account}</strong>
          <small className="muted">{data.devices.length} {data.devices.length === 1 ? "equipo" : "equipos"}</small></span></div>
        <nav>
          {nav.map((s) => (
            <div key={s.title} className="nav-section">
              <p className="nav-title">{s.title}</p>
              {s.items.map((n) => (
                <a key={n.key} href={`#/${n.key}`} className={active === n.key ? "active" : ""} aria-current={active === n.key ? "page" : undefined}>
                  <n.icon size={18} aria-hidden />{n.label}{badge(n.key)}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <a className={`sidebar-user ${active === "profile" ? "active" : ""}`} href="#/profile" aria-current={active === "profile" ? "page" : undefined}>
          <span className="avatar">{name.slice(0, 1).toUpperCase()}</span>
          <span className="grow"><strong>{name}</strong><small>Perfil y configuración</small></span>
          <ChevronRight size={16} className="muted" aria-hidden />
        </a>
      </aside>
      <main className="content" id="main">{role.owner && data.center && <SupportBar data={data} go={go} />}{screen}</main>
      <nav className="tabbar" aria-label="Navegación principal">{tabs.map((n) => (
        <a key={n.key} href={`#/${n.key}`} className={active === n.key ? "active" : ""} aria-current={active === n.key ? "page" : undefined}>
          <n.icon size={22} strokeWidth={active === n.key ? 2.4 : 1.8} aria-hidden /><span>{n.short ?? n.label}</span>{badge(n.key)}
        </a>
      ))}</nav>
    </div>
  );
}

/** The platform owner inside a center as support: always visible, one tap to leave and get their own account back. */
function SupportBar({ data, go }: { data: Data; go: (p: string) => void }) {
  const [busy, setBusy] = useState(false);
  async function leave() {
    setBusy(true);
    try {
      const me = (await supabase.auth.getSession()).data.session!.user.id;
      await api(`/api/center/members/${me}`, { method: "DELETE" });
      data.reload(); go("/admin");
    } finally { setBusy(false); }
  }
  return (
    <div className="notice support-bar" role="status">
      <span className="grow">Estás dentro de <b>{data.center!.center_name}</b> como soporte. Todo lo que hagas queda en su registro.</span>
      <button className="btn small" disabled={busy} onClick={leave}>{busy ? <span className="spinner" /> : "Salir"}</button>
    </div>
  );
}
