import { createClient } from "@supabase/supabase-js";

// Public values: the publishable key is meant to ship to browsers; RLS protects the data.
const SUPABASE_URL = "https://pwpivkgtgcrtkgzukitj.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_7QyrKhHy0vlplyG_2MSyBw_Mc6aarxJ";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
// Public half of the Web Push (VAPID) key pair; the private half is a Worker secret.
export const VAPID_PUBLIC_KEY = "BKzY5s6RKmAMcqY3y5w3SBjdzPX5qJHK-0OWiai41NcmxsJxoQ4RVSnlRWVqBb8Xt8RJVteyW7QTCh0BWPnykgA";
export const AGENT_DOWNLOAD = "https://github.com/EKAITZGS/pc-control/releases/latest/download/PCControl.Agent.exe"; // the file itself, not the release page
/** Ubuntu, Zorin, Mint…: one line in a terminal (agent/install-linux.sh, a release asset). */
export const LINUX_INSTALL = "curl -fsSL https://github.com/EKAITZGS/pc-control/releases/latest/download/install-linux.sh | sudo sh";

export type Device = { id: string; name: string; os_version: string | null; created_at: string; group_id: string | null; user_id?: string };
/** Someone with access to one PC through an invitation. */
export type Share = { device_id: string; user_id: string; can_control: boolean; name: string };
export type OrgKind = "center" | "company";
export type Member = { member_id: string; owner_id: string; name: string; center_name: string; org_kind: OrgKind; all_groups: boolean; center_member_groups: { group_id: string }[] };
export type CenterRequest = { user_id: string; email: string; center_name: string; pcs: number; kind: OrgKind; status: "pending" | "approved" | "rejected"; created_at: string };

/** Words for each kind of account: a school has classrooms and teachers, a company departments and managers. */
export const TERMS = {
  personal: { org: "Cuenta personal", group: "grupo", groups: "Grupos", member: "miembro", members: "Miembros", admin: "titular", control: "Control parental" },
  center: { org: "Centro educativo", group: "aula", groups: "Aulas", member: "profesor", members: "Profesores", admin: "administrador del centro", control: "Control del centro" },
  company: { org: "Empresa", group: "departamento", groups: "Departamentos", member: "responsable", members: "Responsables", admin: "administrador de la empresa", control: "Control de empresa" },
} as const;
export type Terms = (typeof TERMS)[keyof typeof TERMS];
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export type Note = { id: number; device_id: string | null; title: string; body: string; created_at: string };
export type Group = { id: string; name: string; settings: Record<string, unknown> };
export type Status = {
  device_id: string; online: boolean; last_seen_at: string | null; cpu_percent: number | null;
  ram_used_bytes: number | null; ram_total_bytes: number | null; temperature_c: number | null; gpu_temperature_c: number | null;
  uptime_seconds: number | null; disks: { name: string; total_bytes: number; free_bytes: number }[] | null;
  system_info: { os?: string; cpu_model?: string; sleep_supported?: boolean; agent_version?: string } | null;
};
export type Command = {
  id: string; device_id: string; operation: string; status: string; created_at: string; error: string | null;
  result?: Record<string, unknown> | null;
};
export type OpenApp = { pid: number; name: string; title: string; description: string | null; memory_bytes: number; icon?: string | null };

/** Sends an order and follows it until the agent reports a final state (the API only knows it was sent). */
export async function runCommand(deviceId: string, operation: string, opts: { params?: object; confirm?: boolean } = {}): Promise<Command> {
  let c = await api<Command>(`/api/devices/${deviceId}/commands`, {
    method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({ operation, confirm: opts.confirm ?? false, params: opts.params }),
  });
  for (let i = 0; i < 50 && !["COMPLETED", "FAILED", "EXPIRED"].includes(c.status); i++) {
    await new Promise((r) => setTimeout(r, 400));
    const { data } = await supabase.from("commands").select("id,device_id,operation,status,created_at,error,result").eq("id", c.id).single();
    if (data) c = data as Command;
  }
  return c;
}
export type Schedule = {
  id: string; device_id: string; operation: "SHUTDOWN" | "RESTART" | "SLEEP"; kind: "once" | "weekly";
  time_of_day: string | null; days: number[] | null; timezone: string; next_run_at: string | null;
  enabled: boolean; last_run_at: string | null; last_status: string | null; created_at: string;
};
export type MetricPoint = { ts: number; cpu: number | null; ram: number | null; temp: number | null; gpu: number | null; disk: number | null };

/** Calls the PC CONTROL API (same origin) with the current session. Throws with the API error code. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}`, ...init.headers },
  });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body as T;
}

// ---------- formatting (es-ES) ----------
export const OP_LABEL: Record<string, string> = {
  SHUTDOWN: "Apagar", RESTART: "Reiniciar", SLEEP: "Suspender", GET_STATUS: "Estado", GET_METRICS: "Métricas", GET_SYSTEM_INFO: "Información",
  LIST_APPS: "Aplicaciones", CLOSE_APP: "Cerrar aplicación", SCREENSHOT: "Captura de pantalla", LIST_SHORTCUTS: "Menú Inicio", LAUNCH_APP: "Abrir aplicación", OPEN_URL: "Abrir enlace", SHOW_MESSAGE: "Mensaje", UPDATE_AGENT: "Actualizar agente",
};
const ERRORS: Record<string, string> = {
  DEVICE_OFFLINE: "El ordenador no está conectado", TIMEOUT: "El ordenador no respondió a tiempo", RATE_LIMITED: "Demasiadas peticiones, espera un minuto",
  DEVICE_LIMIT: "Has llegado al límite de ordenadores de tu cuenta", SLEEP_NOT_SUPPORTED: "Este equipo no admite suspensión",
  SCHEDULE_LIMIT: "Has llegado al máximo de 20 automatizaciones", SCHEDULE_IN_PAST: "Esa hora ya ha pasado, crea una nueva",
  INVALID_TIME: "Hora no válida", EXPIRED: "La orden caducó", DEVICE_UNLINKED: "El ordenador se desvinculó",
  NO_USER_SESSION: "No hay nadie con la sesión iniciada en el ordenador", MESSAGE_FAILED: "Este PC no tiene cómo mostrar ventanas (en Linux hace falta zenity)", APP_PROTECTED: "Esta aplicación está protegida y no se puede cerrar desde aquí",
  OPERATION_NOT_ALLOWED: "Actualiza el agente del PC a la última versión", INVALID_PARAMS: "Petición no válida",
  INVALID_MINUTES: "Elige entre 15 minutos y 12 horas", INVALID_TIMEZONE: "Zona horaria no válida", INVALID_WEBSITE: "Web no válida (escribe solo el dominio, p. ej. twitch.tv)",
  ADMIN_ONLY: "Solo el administrador de la organización puede hacerlo",
  LOCKED_BY_OTHER: "Lo bloqueó otra persona: solo ella o el administrador pueden desbloquearlo",
  INVALID_KIND: "Elige centro educativo o empresa", INVALID_CODE: "Código no válido o caducado",
  ALREADY_YOURS: "Este ordenador ya es tuyo", VIEW_ONLY: "Solo puedes ver este ordenador",
  CANNOT_JOIN: "Esta cuenta ya tiene ordenadores, profesores o centro: usa una cuenta nueva",
  NOT_APPROVED: "Tu cuenta todavía no está aprobada como centro", ALREADY_CENTER: "Tu cuenta ya es un centro", NOT_PENDING: "Esa solicitud ya estaba resuelta",
  NOT_OWNER: "Solo el propietario puede hacerlo", ALREADY_MEMBER: "Ya estás dentro de una organización: sal primero",
  TEST_MODE: "Quita primero el modo prueba de tu cuenta (tiene miembros)", INVALID_COUNT: "Indica un número de ordenadores entre 1 y 1000",
  INVALID_USES: "Elige entre 1 y 100 ordenadores", INVALID_NAME: "Escribe un nombre de hasta 64 letras",
  APP_NOT_FOUND: "Esa aplicación ya no está en el menú Inicio del PC", BROWSER_NOT_FOUND: "Ese navegador no está instalado en el PC: elige otro",
  OPEN_FAILED: "El PC no pudo abrir el enlace",
  SCREEN_UNAVAILABLE: "No se puede ver la pantalla: el PC está bloqueado, mostrando un aviso del sistema o usa Wayland (en Linux, entra en la sesión «Xorg»)",
};
export const errText = (e: string | null | undefined) => !e ? "" : ERRORS[e]
  ?? (/^HTTP 5\d\d$/.test(e) ? "El servidor no responde ahora mismo. Inténtalo de nuevo en un momento."
    : /^HTTP 4\d\d$/.test(e) ?"No se pudo completar. Recarga la página e inténtalo otra vez."
    : /failed to fetch|networkerror|load failed/i.test(e) ? "Sin conexión con el servidor. Comprueba tu Internet." : e);
export const DAY_SHORT = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const DAY_LONG = ["Domingos", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábados"];

const nf1 = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 });
export const gb = (b: number | null | undefined) => (b == null ? "—" : `${nf1.format(b / 1024 ** 3)} GB`);
export const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v)}%`);
export const hhmm = (t: string | null) => (t ?? "").slice(0, 5);

/** Problems worth a glance, from real readings only (a missing sensor is never a problem nor a 0). */
export function issues(s: Status | undefined): string[] {
  if (!s?.online) return [];
  const out: string[] = [];
  if (s.temperature_c != null && s.temperature_c >= 85) out.push(`CPU a ${Math.round(s.temperature_c)} °C`);
  if (s.gpu_temperature_c != null && s.gpu_temperature_c >= 85) out.push(`GPU a ${Math.round(s.gpu_temperature_c)} °C`);
  for (const d of s.disks ?? []) if (d.total_bytes > 0 && d.free_bytes / d.total_bytes < 0.1) out.push(`${d.name.replace(/\\$/, "")} casi lleno`);
  return out;
}

/** "2 h 5 min" / "3 d 4 h" from seconds; null when unknown. */
export function uptime(sec: number | null | undefined) {
  if (sec == null) return null;
  const m = Math.floor(sec / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d > 0 ? `${d} d ${h % 24} h` : h > 0 ? `${h} h ${m % 60} min` : `${m} min`;
}

export function ago(iso: string | null) {
  if (!iso) return "nunca";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "hace un momento";
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
  return new Date(iso).toLocaleDateString("es-ES", { day: "numeric", month: "short" });
}

export function when(iso: string) {
  const d = new Date(iso), today = new Date();
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
  const time = d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === today.toDateString()) return `hoy a las ${time}`;
  if (d.toDateString() === tomorrow.toDateString()) return `mañana a las ${time}`;
  return `${d.toLocaleDateString("es-ES", { weekday: "short", day: "numeric", month: "short" })}, ${time}`;
}

export function scheduleText(s: Schedule) {
  if (s.kind === "once") return s.next_run_at ? `Una vez · ${when(s.next_run_at)}` : "Una vez · ya ejecutada";
  const d = [...(s.days ?? [])].sort();
  const days = d.length === 7 ? "Cada día" : d.join() === "1,2,3,4,5" ? "Lunes a viernes" : d.join() === "0,6" ? "Fines de semana"
    : d.length === 1 ? DAY_LONG[d[0]] : d.map((x) => DAY_SHORT[x]).join(", ");
  return `${days} a las ${hhmm(s.time_of_day)}`;
}

export function diskTotals(s?: Status) {
  const d = s?.disks;
  if (!d?.length) return null;
  const total = d.reduce((a, x) => a + x.total_bytes, 0), free = d.reduce((a, x) => a + x.free_bytes, 0);
  return { total, used: total - free, free, pct: total ? ((total - free) / total) * 100 : 0 };
}
export const ramPct = (s?: Status) => (s?.ram_total_bytes ? ((s.ram_used_bytes ?? 0) / s.ram_total_bytes) * 100 : null);

/** Averages over connected PCs that actually report each reading (offline or missing ones never count as 0); `n` says how many took part. */
export function fleetHealth(statuses: (Status | undefined)[]) {
  const live = statuses.filter((s): s is Status => !!s?.online);
  const avg = (vals: (number | null)[]) => {
    const v = vals.filter((x): x is number => x != null);
    return v.length ? { v: v.reduce((a, b) => a + b, 0) / v.length, n: v.length } : null;
  };
  return { online: live.length, cpu: avg(live.map((s) => s.cpu_percent)), ram: avg(live.map(ramPct)), disk: avg(live.map((s) => diskTotals(s)?.pct ?? null)) };
}
export const osShort = (d: Device, s?: Status) => (s?.system_info?.os ?? d.os_version ?? "Windows").replace(/\s*\(build.*\)/, "").replace(/ (Professional|Pro)\b.*/, " Pro");
