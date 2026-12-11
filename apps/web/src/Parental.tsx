import { useEffect, useState, type ReactNode } from "react";
import { Ban, Bell, BookOpen, Clock, Gamepad2, Globe, Lock, LockOpen, Moon, Power, PowerOff, ShieldCheck, X } from "lucide-react";
import { ago, api, errText, supabase, VAPID_PUBLIC_KEY, type Group } from "./api";
import { orgOf, termsOf, type Data } from "./data";
import { Header, Sheet, Toggle } from "./ui";

type Settings = {
  device_id: string; timezone: string; locked: boolean; tracking: boolean; notify_game_start: boolean;
  notify_game_minutes: number | null; daily_game_limit: number | null; allowed_from: string | null; allowed_to: string | null;
  notify_night: boolean; night_from: string; night_to: string; notify_unlock_attempt: boolean; games_extra: string[]; games_ignored: string[];
  games_blocked: boolean; games_from: string | null; games_to: string | null; notify_power_on: boolean; notify_power_off: boolean;
  web_mode: "BLOCK" | "STUDY" | null; web_block: string[]; web_allow: string[]; study_from: string | null; study_to: string | null;
  locked_by?: string | null;
};
type UsageRow = { day: string; exe: string; app: string; game: number; minutes: number };
type DeviceNote = { id: number; title: string; body: string; created_at: string };
type Confirm = { title: string; text: string; patch?: Partial<Settings>; run?: () => Promise<void>; danger?: boolean; ok?: string };

const hm = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`);
const t5 = (t: string | null) => (t ?? "").slice(0, 5);
const LIMITS = [30, 60, 90, 120, 180, 240];

/** Parental control for one PC, or the shared settings of a group. Every change asks for confirmation first. */
export function Parental({ data, id, group }: { data: Data; id: string; group?: Group }) {
  const device = group ?? data.devices.find((d) => d.id === id);
  // Organization settings only for a group or a PC inside one; a PC taken out of its classroom is back to normal control.
  const inOrg = orgOf(data) !== "personal" && (!!group || !!data.devices.find((d) => d.id === id)?.group_id);
  const title = group ? `Ajustes: ${group.name}` : inOrg ? termsOf(data).control : "Control parental";
  const [s, setS] = useState<Settings | null>(null);
  const [usage, setUsage] = useState<UsageRow[]>([]);
  const [week, setWeek] = useState(false);
  const [notes, setNotes] = useState<DeviceNote[]>([]);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const [win, setWin] = useState({ from: "08:00", to: "22:00" }), [night, setNight] = useState({ from: "23:00", to: "07:00" });
  const [gwin, setGwin] = useState({ from: "17:00", to: "20:00" }), [swin, setSwin] = useState({ from: "16:00", to: "19:00" });
  const [me, setMe] = useState("");
  useEffect(() => { supabase.auth.getSession().then(({ data: d }) => setMe(d.session?.user.id ?? "")); }, []);

  useEffect(() => {
    const load = (row: any) => {
      if (!row) return;
      setS(row as Settings);
      if (row.allowed_from) setWin({ from: t5(row.allowed_from), to: t5(row.allowed_to) });
      if (row.games_from) setGwin({ from: t5(row.games_from), to: t5(row.games_to) });
      if (row.study_from) setSwin({ from: t5(row.study_from), to: t5(row.study_to) });
      setNight({ from: t5(row.night_from), to: t5(row.night_to) });
    };
    if (group) return load(group.settings);
    supabase.from("device_settings").select("*").eq("device_id", id).single().then(({ data: row }) => load(row));
    supabase.from("notifications").select("id,title,body,created_at").eq("device_id", id).order("created_at", { ascending: false }).limit(10)
      .then(({ data: n }) => setNotes((n ?? []) as DeviceNote[]));
  }, [id]);
  // Only today unless the week is asked for: less to download each time.
  useEffect(() => { if (!group) api<UsageRow[]>(`/api/devices/${id}/usage?days=${week ? 7 : 1}`).then(setUsage).catch(() => {}); }, [id, week]);
  // A group: today's usage of each of its PCs, so a classroom or office sees at a glance who is playing.
  const members = group ? data.devices.filter((d) => d.group_id === group.id) : [];
  const [perPc, setPerPc] = useState<Record<string, UsageRow[]>>({});
  const groupTracking = !!s?.tracking && !!group;
  useEffect(() => {
    if (!groupTracking) return;
    members.forEach((d) => api<UsageRow[]>(`/api/devices/${d.id}/usage?days=1`).then((r) => setPerPc((x) => ({ ...x, [d.id]: r }))).catch(() => {}));
  }, [id, members.length, groupTracking]);

  if (!device) return <><Header title={title} back /><div className="card empty"><p>Ese ordenador no existe.</p></div></>;
  if (!s) return <><Header title={title} back sub={device.name} /><div className="apps-loading"><span className="spinner" /> Cargando…</div></>;

  async function save(patch: Partial<Settings>) {
    setBusy(true); setErr("");
    try {
      // The device's time zone is the phone's: schedules and "today" follow the family's clock.
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const body = JSON.stringify(tz !== s!.timezone ? { ...patch, timezone: tz } : patch);
      if (!group) setS(await api<Settings>(`/api/devices/${id}/settings`, { method: "PATCH", body }));
      else {
        const r = await api<{ settings: Settings; failed: number }>(`/api/groups/${group.id}/settings`, { method: "PATCH", body });
        setS(r.settings); data.reload();
        if (r.failed) setErr(`${r.failed} ordenadores no han recibido el cambio: vuelve a guardarlo.`);
      }
    } catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false); setConfirm(null);
  }
  const ask = (c: Confirm) => setConfirm(c);
  async function act(task: () => Promise<void>) {
    setBusy(true); setErr("");
    try { await task(); } catch (e) { setErr(errText((e as Error).message)); }
    setBusy(false); setConfirm(null);
  }
  const toggle = (key: keyof Settings, label: string, on: boolean) =>
    ask({ title: `${on ? "¿Activar" : "¿Desactivar"} «${label}»?`, text: on ? "Se aplicará en el PC en menos de un minuto." : "Dejará de aplicarse.", patch: { [key]: on } });

  // ---------- lock owner (the server enforces it: only who locked, or the administrator, unlocks) ----------
  const by = s.locked ? s.locked_by ?? null : null;
  const canUnlock = !by || by === me || !data.center;
  const byText = !by ? "" : by === me ? "Bloqueado por ti" : by === data.center?.owner_id ? `Bloqueado por el ${termsOf(data).admin}`
    : `Bloqueado por ${data.teachers.find((x) => x.member_id === by)?.name.split(" · ")[0] || `otro ${termsOf(data).member}`}`;

  // ---------- school / company ----------
  const org = inOrg ? orgOf(data) as Exclude<ReturnType<typeof orgOf>, "personal"> : null;
  const workName = org === "company" ? "Modo trabajo" : "Modo estudio";
  const studyOn = s.web_mode === "STUDY" || !!s.study_from;
  const pcHours = (
    <>
      <Row icon={<ShieldCheck size={22} />} title={org ? "Horario de uso" : "Horario del PC"} sub={s.allowed_from ? `Solo de ${t5(s.allowed_from)} a ${t5(s.allowed_to)}; fuera de ese horario se bloquea entero` : "Sin horario: se puede usar a cualquier hora"}>
        <Toggle on={!!s.allowed_from} label="Horario de uso" onChange={(on) => ask(on
          ? { title: `¿Usar solo de ${win.from} a ${win.to}?`, text: "Fuera de ese horario el ordenador entero se bloqueará solo (no solo los juegos).", patch: { allowed_from: win.from, allowed_to: win.to }, danger: true }
          : { title: "¿Quitar el horario?", text: "Se podrá usar a cualquier hora.", patch: { allowed_from: null, allowed_to: null } })} />
      </Row>
      <div className="time-pair">
        <label>Desde<input type="time" value={win.from} onChange={(e) => setWin({ ...win, from: e.target.value })} /></label>
        <label>Hasta<input type="time" value={win.to} onChange={(e) => setWin({ ...win, to: e.target.value })} /></label>
        {s.allowed_from && (win.from !== t5(s.allowed_from) || win.to !== t5(s.allowed_to)) &&
          <button className="btn small primary" onClick={() => ask({ title: `¿Cambiar el horario a ${win.from}–${win.to}?`, text: "Fuera de ese horario se bloqueará solo.", patch: { allowed_from: win.from, allowed_to: win.to } })}>Guardar</button>}
      </div>
    </>
  );

  // ---------- usage ----------
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: s.timezone }).format(new Date()); // the day as the PC logs it
  const todayRows = usage.filter((u) => u.day === today);
  const todayTotal = todayRows.reduce((a, u) => a + u.minutes, 0), todayGames = todayRows.filter((u) => u.game).reduce((a, u) => a + u.minutes, 0);
  const days = [...new Set(usage.map((u) => u.day))].slice(0, 7).reverse();
  const perDay = days.map((d) => ({ d, g: usage.filter((u) => u.day === d && u.game).reduce((a, u) => a + u.minutes, 0),
    t: usage.filter((u) => u.day === d).reduce((a, u) => a + u.minutes, 0) }));
  const maxDay = Math.max(60, ...perDay.map((x) => x.t));
  const isGame = (u: UsageRow) => (s.games_ignored.includes(u.exe) ? false : s.games_extra.includes(u.exe) || !!u.game);
  function markGame(u: UsageRow) {
    const game = !isGame(u);
    ask({ title: game ? `¿Contar «${u.app}» como juego?` : `¿«${u.app}» no es un juego?`, text: "Cuenta para el límite diario y los avisos de juego.",
      patch: game ? { games_extra: [...new Set([...s!.games_extra, u.exe])], games_ignored: s!.games_ignored.filter((x) => x !== u.exe) }
        : { games_ignored: [...new Set([...s!.games_ignored, u.exe])], games_extra: s!.games_extra.filter((x) => x !== u.exe) } });
  }

  return (
    <>
      <Header title={title} back sub={device.name} />
      {err && <p className="notice bad">{err}</p>}

      {/* Lock */}
      <div className={`card parental-lock ${s.locked ? "locked" : ""}`}>
        {s.locked ? <Lock size={28} /> : <LockOpen size={28} />}
        <div className="grow">
          <strong>{s.locked ? byText || "Bloqueado" : "Desbloqueado"}</strong>
          <small className="muted">{!s.locked ? "Bloquéalo cuando quieras; se desbloquea solo desde aquí."
            : canUnlock ? "Aunque sepa la contraseña, se vuelve a bloquear al momento. Solo quien lo bloqueó o el administrador pueden desbloquearlo."
            : "Solo quien lo bloqueó o el administrador pueden desbloquearlo."}</small>
        </div>
        <button className={`btn small ${s.locked ? "" : "danger-fill"}`} disabled={busy || (s.locked && !canUnlock)} onClick={() => ask(s.locked
          ? { title: `¿Desbloquear ${device.name}?`, text: "Se podrá volver a usar con normalidad (si no está fuera de horario o sin tiempo de juego).", patch: { locked: false }, ok: "Desbloquear" }
          : { title: `¿Bloquear ${device.name}?`, text: "La sesión del ordenador se bloqueará ahora y no se podrá usar hasta que lo desbloquees desde aquí. No se cierra nada ni se pierde nada.", patch: { locked: true }, danger: true, ok: "Bloquear" })}>
          {s.locked ? "Desbloquear" : "Bloquear"}
        </button>
      </div>

      {org ? (<>
        {/* Schools and companies: one all-day mode, games, lists and a few notices. No family-style hours or limits. */}
        <h2 className="section-title">Control</h2>
        <div className="card settings-list">
          <Row icon={<BookOpen size={22} />} title={workName} sub={studyOn ? `Activo todo el día: juegos, redes sociales, vídeo y streaming bloqueados${s.web_allow.length ? " (salvo las webs permitidas)" : ""}` : `Bloquea juegos y entretenimiento; lo de ${org === "company" ? "trabajo" : "clase"} se usa con normalidad`}>
            <Toggle on={studyOn} label={workName} onChange={(on) => ask(on
              ? { title: `¿Activar el ${workName.toLowerCase()}?`, text: "Se cierran los juegos (Epic, Steam…) y se bloquean webs de juegos, redes sociales, vídeo y streaming. Sigue activo todo el día hasta que lo quites. Las webs permitidas se pueden abrir siempre.", patch: { web_mode: "STUDY", study_from: null, study_to: null }, danger: true, ok: "Activar" }
              : { title: `¿Quitar el ${workName.toLowerCase()}?`, text: "Se podrán abrir juegos y cualquier web otra vez.", patch: { web_mode: null, study_from: null, study_to: null } })} />
          </Row>
          <Row icon={<Ban size={22} />} title="Bloquear juegos" sub={s.games_blocked ? "Se cierran los juegos y no abren las webs de juegos" : "Juegos instalados y webs de juegos (Poki, Roblox…)"}>
            <Toggle on={s.games_blocked} label="Bloquear juegos" onChange={(on) => ask(on
              ? { title: "¿Bloquear los juegos?", text: "Si alguien abre un juego, se cerrará solo y te llegará un aviso. Las webs de juegos (Poki, Roblox, CrazyGames…) tampoco se abrirán.", patch: { games_blocked: true }, danger: true, ok: "Bloquear juegos" }
              : { title: "¿Permitir los juegos?", text: "Se podrán abrir juegos otra vez.", patch: { games_blocked: false } })} />
          </Row>
          {!studyOn && <Row icon={<Globe size={22} />} title="Bloquear webs de la lista" sub={s.web_mode === "BLOCK" ? "Las webs de la lista no se abren" : "Solo las webs que pongas abajo"}>
            <Toggle on={s.web_mode === "BLOCK"} label="Bloquear webs" onChange={(on) => ask(on
              ? { title: "¿Bloquear las webs de la lista?", text: `${s.web_block.join(", ") || "(lista vacía)"}. Cualquier navegador que no sea Chrome, Edge, Brave o Firefox se cerrará.`, patch: { web_mode: "BLOCK" }, danger: true, ok: "Bloquear webs" }
              : { title: "¿Desbloquear las webs?", text: "Se podrán abrir otra vez.", patch: { web_mode: null } })} />
          </Row>}
          <p className="site-label">Webs bloqueadas <span className="muted">· además de las del {workName.toLowerCase()}</span></p>
          <SiteList sites={s.web_block} busy={busy} placeholder="p. ej. twitch.tv" onChange={(list, what) => ask({ title: what, text: "Lista de webs bloqueadas.", patch: { web_block: list } })} />
          <p className="site-label">Webs permitidas <span className="muted">· se abren siempre, aunque el {workName.toLowerCase()} las bloquee</span></p>
          <SiteList sites={s.web_allow} busy={busy} placeholder="p. ej. youtube.com" onChange={(list, what) => ask({ title: what, text: "Excepción: esta web se podrá abrir aunque esté bloqueada.", patch: { web_allow: list } })} />
        </div>

        <h2 className="section-title">Horario</h2>
        <div className="card settings-list">{pcHours}</div>

        <h2 className="section-title">Avisos al móvil</h2>
        <div className="card settings-list">
          <Row icon={<Power size={22} />} title="Se enciende un ordenador" sub="Cada vez que se encienda.">
            <Toggle on={s.notify_power_on} label="Aviso al encender" onChange={(on) => toggle("notify_power_on", "Aviso al encender", on)} /></Row>
          <Row icon={<PowerOff size={22} />} title="Se apaga un ordenador" sub="Si se apaga o se queda sin conexión más de 3 minutos.">
            <Toggle on={s.notify_power_off} label="Aviso al apagar" onChange={(on) => toggle("notify_power_off", "Aviso al apagar", on)} /></Row>
          <Row icon={<Lock size={22} />} title="Intentos de desbloqueo" sub="Si alguien entra con la contraseña mientras está bloqueado.">
            <Toggle on={s.notify_unlock_attempt} label="Aviso de intento de desbloqueo" onChange={(on) => toggle("notify_unlock_attempt", "Aviso de intento de desbloqueo", on)} /></Row>
          <PushSetup />
        </div>

        <button className="btn danger-outline" disabled={busy} onClick={() => ask({ title: "¿Quitar todos los bloqueos?", danger: true, ok: "Quitar todo",
          text: "Se desbloquea, se quitan el modo, los juegos bloqueados, las webs bloqueadas y el horario.",
          patch: { locked: false, games_blocked: false, web_mode: null, study_from: null, study_to: null, allowed_from: null, allowed_to: null } })}>
          Quitar todos los bloqueos
        </button>
        <p className="muted small center-text">Para que no se pueda saltar, las cuentas de los usuarios en el ordenador deben ser <b>estándar</b> (sin permisos de administrador).</p>
      </>) : (<>
      {/* Today */}
      {(!group || !s.tracking) && <h2 className="section-title">{group ? "Registro" : "Hoy"}</h2>}
      {!s.tracking ? <div className="card settings-list"><Row icon={<Gamepad2 size={22} />} title="Registrar apps y juegos" sub="Actívalo para ver el tiempo de uso, poner límites y recibir avisos de juego.">
        <Toggle on={false} label="Registrar apps y juegos" onChange={() => toggle("tracking", "Registrar apps y juegos", true)} /></Row></div>
        : group ? (
          <div className="card usage-card">
            <h3>Hoy en cada ordenador</h3>
            {members.length === 0 ? <p className="muted small">No hay ordenadores en este grupo.</p> : (
              <ul className="usage-list">{members.map((d) => {
                const r = (perPc[d.id] ?? []).filter((u) => u.day === today), top = r[0];
                const g = r.filter(isGame).reduce((a, u) => a + u.minutes, 0), all = r.reduce((a, u) => a + u.minutes, 0);
                return <li key={d.id}><a href={`#/parental/${d.id}`}>
                  {g > 0 ? <Gamepad2 size={18} className="accent" /> : <span className="dot-space" />}
                  <span className="grow">{d.name}{top && <small className="muted"> · {top.app}</small>}</span>
                  <span className="muted">{all ? `${hm(all)}${g ? ` (${hm(g)} jugando)` : ""}` : "Sin uso"}</span></a></li>;
              })}</ul>
            )}
            <small className="muted">Toca un ordenador para ver el detalle y marcar qué cuenta como juego.</small>
          </div>
        ) : (
          <div className="card usage-card">
            <div className="usage-totals"><div><span className="muted">Uso total</span><strong>{hm(todayTotal)}</strong></div>
              <div><span className="muted">Jugando</span><strong>{hm(todayGames)}{s.daily_game_limit ? <small className="muted"> / {hm(s.daily_game_limit)}</small> : null}</strong></div></div>
            {perDay.length > 1 && (
              <div className="usage-week" aria-label="Uso de los últimos días">{perDay.map((x) => (
                <div key={x.d} title={`${x.d}: ${hm(x.t)} (${hm(x.g)} jugando)`}>
                  <div className="bars"><span style={{ height: `${(x.t / maxDay) * 100}%` }} /><span className="g" style={{ height: `${(x.g / maxDay) * 100}%` }} /></div>
                  <small>{new Date(x.d + "T12:00").toLocaleDateString("es-ES", { weekday: "narrow" })}</small>
                </div>))}</div>
            )}
            {todayRows.length === 0 ? <p className="muted small">Todavía no hay uso registrado hoy.</p> : (
              <ul className="usage-list">{todayRows.slice(0, 8).map((u) => (
                <li key={u.exe}><button onClick={() => markGame(u)} aria-label={`${u.app}: cambiar si cuenta como juego`}>
                  {isGame(u) ? <Gamepad2 size={18} className="accent" /> : <span className="dot-space" />}
                  <span className="grow">{u.app}</span><span className="muted">{hm(u.minutes)}</span></button></li>))}</ul>
            )}
            <small className="muted">Toca una app para marcarla o desmarcarla como juego.</small>
            <div className="two-buttons">
              <button className="btn small" onClick={() => setWeek(!week)}>{week ? "Solo hoy" : "Ver la semana"}</button>
              {!data.center && <button className="btn small danger-outline" disabled={busy || !usage.length} onClick={() => ask({ title: "¿Borrar el registro de actividad?", danger: true, ok: "Borrar",
                text: "Se borra todo el uso guardado de este ordenador y no se puede recuperar. El límite diario de juego de hoy vuelve a empezar de cero.",
                run: async () => { await api(`/api/devices/${id}/usage`, { method: "DELETE" }); setUsage([]); } })}>Borrar registro</button>}
            </div>
          </div>
        )}

      {/* Rules */}
      <h2 className="section-title">Juegos</h2>
      <div className="card settings-list">
        <Row icon={<Ban size={22} />} title="Bloquear juegos" sub={s.games_blocked ? "Puede usar el PC, pero los juegos y las webs de juegos se cierran" : "Los juegos se pueden abrir"}>
          <Toggle on={s.games_blocked} label="Bloquear juegos" onChange={(on) => ask(on
            ? { title: "¿Bloquear los juegos?", text: "Podrá usar el PC para todo lo demás. Si abre un juego, se cerrará solo y te llegará un aviso. Las webs de juegos (Poki, Roblox, CrazyGames…) tampoco se abrirán.", patch: { games_blocked: true }, danger: true, ok: "Bloquear juegos" }
            : { title: "¿Permitir los juegos?", text: "Se podrán abrir juegos otra vez (respetando el horario y el límite, si los hay).", patch: { games_blocked: false } })} />
        </Row>
        <Row icon={<Clock size={22} />} title="Horario de juegos" sub={s.games_from ? `Solo se puede jugar de ${t5(s.games_from)} a ${t5(s.games_to)}` : "Sin horario: puede jugar a cualquier hora"}>
          <Toggle on={!!s.games_from} label="Horario de juegos" onChange={(on) => ask(on
            ? { title: `¿Juegos solo de ${gwin.from} a ${gwin.to}?`, text: "Fuera de ese horario los juegos se cierran solos; el PC se puede seguir usando.", patch: { games_from: gwin.from, games_to: gwin.to } }
            : { title: "¿Quitar el horario de juegos?", text: "Podrá jugar a cualquier hora (respetando el límite, si lo hay).", patch: { games_from: null, games_to: null } })} />
        </Row>
        <div className="time-pair">
          <label>Desde<input type="time" value={gwin.from} onChange={(e) => setGwin({ ...gwin, from: e.target.value })} /></label>
          <label>Hasta<input type="time" value={gwin.to} onChange={(e) => setGwin({ ...gwin, to: e.target.value })} /></label>
          {s.games_from && (gwin.from !== t5(s.games_from) || gwin.to !== t5(s.games_to)) &&
            <button className="btn small primary" onClick={() => ask({ title: `¿Juegos de ${gwin.from} a ${gwin.to}?`, text: "Fuera de ese horario los juegos se cierran solos.", patch: { games_from: gwin.from, games_to: gwin.to } })}>Guardar</button>}
        </div>

        <Row icon={<Gamepad2 size={22} />} title="Límite diario de juegos" sub={s.daily_game_limit ? `${hm(s.daily_game_limit)} al día; al llegar, los juegos se cierran hasta mañana` : s.tracking ? "Sin límite" : "Necesita «Registrar apps y juegos»"}>
          <select aria-label="Límite diario de juegos" value={s.daily_game_limit ?? ""} disabled={!s.tracking || busy} onChange={(e) => {
            const v = e.target.value ? Number(e.target.value) : null;
            ask({ title: v ? `¿Límite de ${hm(v)} de juego al día?` : "¿Quitar el límite de juego?", text: v ? "Al llegar al límite los juegos se cerrarán hasta el día siguiente; el PC se puede seguir usando." : "Podrá jugar sin límite.", patch: { daily_game_limit: v } });
          }}><option value="">Sin límite</option>{LIMITS.map((m) => <option key={m} value={m}>{hm(m)}</option>)}</select>
        </Row>
      </div>

      <h2 className="section-title">Ordenador</h2>
      <div className="card settings-list">
        {s.tracking && <Row icon={<Gamepad2 size={22} />} title="Registrar apps y juegos" sub="Qué programa se usa cada minuto (solo el nombre).">
          <Toggle on label="Registrar apps y juegos" onChange={() => toggle("tracking", "Registrar apps y juegos", false)} /></Row>}
        {pcHours}
      </div>

      <h2 className="section-title">Internet</h2>
      <div className="card settings-list">
        <Row icon={<Globe size={22} />} title="Bloquear webs" sub={s.web_mode === "BLOCK" ? "Las webs de la lista no se abren; cualquier otro navegador se cierra" : "Las webs de la lista se pueden abrir"}>
          <Toggle on={s.web_mode === "BLOCK"} label="Bloquear webs" onChange={(on) => ask(on
            ? { title: "¿Bloquear las webs de la lista?", text: `${s.web_block.join(", ") || "(lista vacía)"}. Saldrá «bloqueado por el administrador» en Chrome, Edge, Brave y Firefox (en Firefox, al volver a abrirlo). Cualquier otro navegador, también los que se instalen después, se cerrará al abrirlo.`, patch: { web_mode: "BLOCK" }, danger: true, ok: "Bloquear webs" }
            : { title: "¿Desbloquear las webs?", text: "Se podrán abrir otra vez.", patch: { web_mode: null } })} />
        </Row>
        <p className="site-label">Webs bloqueadas <span className="muted">· también en el modo estudio</span></p>
        <SiteList sites={s.web_block} busy={busy} placeholder="p. ej. twitch.tv" onChange={(list, what) => ask({ title: what, text: "Tu lista de webs bloqueadas (también se bloquea en el modo estudio).", patch: { web_block: list } })} />
        <Row icon={<BookOpen size={22} />} title="Modo estudio" sub={s.web_mode === "STUDY" ? "Bloqueados juegos, redes sociales, vídeos y streaming conocidos (y tu lista); lo demás se abre" : "Bloquea juegos y entretenimiento conocidos; lo demás se puede usar"}>
          <Toggle on={s.web_mode === "STUDY"} label="Modo estudio" onChange={(on) => ask(on
            ? { title: "¿Activar el modo estudio?", text: "Se bloquean las webs de juegos (Roblox, Poki, Friv, Steam, Epic…), redes sociales (TikTok, Instagram, X, Discord…), vídeo y streaming (YouTube, Twitch, Kick, Netflix…) y las de tu lista. Lo demás (Drive, Word, Classroom, buscar…) se puede usar. En Firefox, al volver a abrirlo; cualquier otro navegador se cerrará.", patch: { web_mode: "STUDY" }, danger: true, ok: "Activar" }
            : { title: "¿Quitar el modo estudio?", text: "Se podrá entrar a cualquier web.", patch: { web_mode: null } })} />
        </Row>
        <Row icon={<Clock size={22} />} title="Horas de estudio" sub={s.study_from ? `Modo estudio solo de ${t5(s.study_from)} a ${t5(s.study_to)}, todos los días` : "Sin horario: el modo estudio solo a mano"}>
          <Toggle on={!!s.study_from} label="Horas de estudio" onChange={(on) => ask(on
            ? { title: `¿Modo estudio de ${swin.from} a ${swin.to}?`, text: "Cada día, a esas horas, se activa solo el modo estudio y después se quita.", patch: { study_from: swin.from, study_to: swin.to } }
            : { title: "¿Quitar las horas de estudio?", text: "El modo estudio ya no se activará solo.", patch: { study_from: null, study_to: null } })} />
        </Row>
        <div className="time-pair">
          <label>Desde<input type="time" value={swin.from} onChange={(e) => setSwin({ ...swin, from: e.target.value })} /></label>
          <label>Hasta<input type="time" value={swin.to} onChange={(e) => setSwin({ ...swin, to: e.target.value })} /></label>
          {s.study_from && (swin.from !== t5(s.study_from) || swin.to !== t5(s.study_to)) &&
            <button className="btn small primary" onClick={() => ask({ title: `¿Estudio de ${swin.from} a ${swin.to}?`, text: "A esas horas se activa solo el modo estudio.", patch: { study_from: swin.from, study_to: swin.to } })}>Guardar</button>}
        </div>
      </div>

      {/* Alerts */}
      <h2 className="section-title">Avisos al móvil</h2>
      <div className="card settings-list">
        <Row icon={<Gamepad2 size={22} />} title="Cuando empiece a jugar" sub="Con el nombre del juego.">
          <Toggle on={s.notify_game_start} disabled={!s.tracking} label="Aviso al empezar a jugar" onChange={(on) => toggle("notify_game_start", "Aviso al empezar a jugar", on)} /></Row>
        <Row icon={<Gamepad2 size={22} />} title="Tiempo jugando" sub={s.notify_game_minutes ? `Aviso al llevar ${hm(s.notify_game_minutes)} hoy` : "Sin aviso"}>
          <select aria-label="Aviso de tiempo jugando" value={s.notify_game_minutes ?? ""} disabled={!s.tracking || busy} onChange={(e) => {
            const v = e.target.value ? Number(e.target.value) : null;
            ask({ title: v ? `¿Avisar al llevar ${hm(v)} jugando?` : "¿Quitar el aviso de tiempo?", text: "Una vez al día.", patch: { notify_game_minutes: v } });
          }}><option value="">No avisar</option>{LIMITS.map((m) => <option key={m} value={m}>{hm(m)}</option>)}</select></Row>
        <Row icon={<Moon size={22} />} title="Uso de noche" sub={`Aviso (no bloquea) si se usa entre ${t5(s.night_from)} y ${t5(s.night_to)}`}>
          <Toggle on={s.notify_night} label="Aviso de uso de noche" onChange={(on) => ask({ title: `${on ? "¿Activar" : "¿Desactivar"} el aviso de noche?`,
            text: `Entre ${night.from} y ${night.to}, una vez por noche.`, patch: on ? { notify_night: true, night_from: night.from, night_to: night.to } : { notify_night: false } })} /></Row>
        <div className="time-pair">
          <label>Desde<input type="time" value={night.from} onChange={(e) => setNight({ ...night, from: e.target.value })} /></label>
          <label>Hasta<input type="time" value={night.to} onChange={(e) => setNight({ ...night, to: e.target.value })} /></label>
          {(night.from !== t5(s.night_from) || night.to !== t5(s.night_to)) &&
            <button className="btn small primary" onClick={() => ask({ title: `¿Noche de ${night.from} a ${night.to}?`, text: "Para el aviso de uso de noche.", patch: { night_from: night.from, night_to: night.to } })}>Guardar</button>}
        </div>
        <Row icon={<Power size={22} />} title="Se enciende el PC" sub="Cada vez que se encienda.">
          <Toggle on={s.notify_power_on} label="Aviso al encender" onChange={(on) => toggle("notify_power_on", "Aviso al encender el PC", on)} /></Row>
        <Row icon={<PowerOff size={22} />} title="Se apaga el PC" sub="Si se apaga o se queda sin conexión más de 3 minutos.">
          <Toggle on={s.notify_power_off} label="Aviso al apagar" onChange={(on) => toggle("notify_power_off", "Aviso al apagar el PC", on)} /></Row>
        <Row icon={<Lock size={22} />} title="Intentos de desbloqueo" sub="Si entra con la contraseña mientras está bloqueado.">
          <Toggle on={s.notify_unlock_attempt} label="Aviso de intento de desbloqueo" onChange={(on) => toggle("notify_unlock_attempt", "Aviso de intento de desbloqueo", on)} /></Row>
        <PushSetup />
      </div>

      {notes.length > 0 && (
        <details className="card fold">
          <summary>Últimos avisos <span className="muted">· {notes.length}</span></summary>
          <ul className="notes-list">{notes.map((n) => <li key={n.id}><strong>{n.title}</strong><span>{n.body}</span><small className="muted">{ago(n.created_at)}</small></li>)}</ul>
        </details>
      )}

      <button className="btn danger-outline" disabled={busy} onClick={() => ask({ title: "¿Desactivar todo el control parental?", danger: true, ok: "Desactivar todo",
        text: "Se desbloquea el PC, los juegos y las webs, y se quitan límites, horarios, registro y avisos de este ordenador.",
        patch: { locked: false, tracking: false, daily_game_limit: null, allowed_from: null, allowed_to: null, notify_game_start: false, notify_game_minutes: null,
          notify_night: false, games_blocked: false, games_from: null, games_to: null, notify_power_on: false, notify_power_off: false, web_mode: null, study_from: null, study_to: null } })}>
        Desactivar todo
      </button>
      <p className="muted small center-text">Para que no se pueda saltar, la cuenta del niño en el ordenador debe ser <b>estándar</b> (sin permisos de administrador; en Linux, sin sudo).</p>
      </>)}

      {confirm && (
        <Sheet title={confirm.title} onClose={() => setConfirm(null)}>
          <p className="muted">{confirm.text}</p>
          <button className={`btn ${confirm.danger ? "danger-fill" : "primary"}`} disabled={busy} onClick={() => (confirm.run ? act(confirm.run) : save(confirm.patch!))}>
            {busy ? <span className="spinner" /> : confirm.ok ?? "Aceptar"}</button>
          <button className="btn" onClick={() => setConfirm(null)}>Cancelar</button>
        </Sheet>
      )}
    </>
  );
}

/** "https://www.Twitch.tv/x" → "twitch.tv" (what the browsers' policies expect). */
const domain = (t: string) => t.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").split(/[/?#:]/)[0];

/** A list of websites: tap × to remove, type a domain to add. Each change goes through the Aceptar/Cancelar sheet. */
function SiteList({ sites, busy, placeholder, onChange }: { sites: string[]; busy: boolean; placeholder: string; onChange: (list: string[], what: string) => void }) {
  const [text, setText] = useState("");
  const add = () => { const d = domain(text); if (d && !sites.includes(d)) onChange([...sites, d], `¿Añadir ${d}?`); setText(""); };
  return (
    <div className="site-list">
      {sites.map((x) => <span key={x} className="chip">{x}<button aria-label={`Quitar ${x}`} disabled={busy} onClick={() => onChange(sites.filter((y) => y !== x), `¿Quitar ${x}?`)}><X size={14} /></button></span>)}
      <form className="site-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label="Añadir web" inputMode="url" autoCapitalize="none" />
        <button className="btn small primary" disabled={busy || !domain(text)}>Añadir</button>
      </form>
    </div>
  );
}

function Row({ icon, title, sub, children }: { icon: ReactNode; title: string; sub: string; children?: ReactNode }) {
  return <div className="setting-row"><span className="accent">{icon}</span><span className="grow"><strong>{title}</strong><small className="muted">{sub}</small></span>{children}</div>;
}

export type PushLevel = "all" | "important" | "none";
const LEVELS: [PushLevel, string][] = [["all", "Todos"], ["important", "Solo importantes"], ["none", "Ninguno"]];
/** What this browser asked for; the server keeps the real value, this only remembers the choice on screen. */
export const pushLevel = (): PushLevel => (localStorage.getItem("pushLevel") as PushLevel | null) ?? "all";

/** Turns on notifications on this device (needs the app on the home screen on iPhone) and picks which ones it gets. */
export function PushSetup() {
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const [state, setState] = useState<"idle" | "busy" | "on" | "error">(supported && Notification.permission === "granted" ? "on" : "idle");
  const [msg, setMsg] = useState(""), [level, setLevel] = useState(pushLevel);
  async function enable(next: PushLevel = level) {
    setState("busy"); setMsg("");
    try {
      if ((await Notification.requestPermission()) !== "granted") throw new Error("Has rechazado los avisos. Actívalos en los ajustes del navegador o del móvil.");
      const reg = await navigator.serviceWorker.ready;
      const key = Uint8Array.from(atob(VAPID_PUBLIC_KEY.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
      await api("/api/push/subscribe", { method: "POST", body: JSON.stringify({ endpoint: sub.endpoint, level: next }) });
      localStorage.setItem("pushLevel", next); setLevel(next);
      if (next !== "none") await api("/api/push/test", { method: "POST" });
      setState("on");
      setMsg(next === "none" ? "Aquí no llegará ningún aviso. Los verás igual en Alertas." : "Listo: te acaba de llegar un aviso de prueba.");
    } catch (e) { setState("error"); setMsg(errText((e as Error).message)); }
  }
  const title = "Avisos en este dispositivo";
  if (!supported) return <Row icon={<Bell size={22} />} title={title}
    sub="En iPhone, primero añade PC CONTROL a la pantalla de inicio (Compartir → Añadir a inicio) y ábrela desde ahí." />;
  const sub = msg || (state !== "on" ? "Para recibir aquí los avisos." : level === "important"
    ? "Solo lo importante: PC CONTROL desactivado, intentos de desbloqueo y PC apagado." : level === "none" ? "Aquí no llega ninguno." : "Llegan todos.");
  return (
    <>
      <Row icon={<Bell size={22} />} title={title} sub={sub}>
        <button className="btn small" disabled={state === "busy"} onClick={() => enable()}>{state === "busy" ? <span className="spinner" /> : state === "on" ? "Probar" : "Activar"}</button>
      </Row>
      {state === "on" && (
        <div className="segmented push-level" role="group" aria-label="Qué avisos llegan a este dispositivo">{LEVELS.map(([k, l]) => (
          <button key={k} aria-pressed={level === k} className={level === k ? "active" : ""} disabled={level === k} onClick={() => enable(k)}>{l}</button>
        ))}</div>
      )}
    </>
  );
}
