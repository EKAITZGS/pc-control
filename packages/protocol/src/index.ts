// PC CONTROL protocol v1 — shared by the Worker, the web app and (mirrored in C#) the Windows agent.
// See docs/ARCHITECTURE.md#protocolo-v1.

export const PROTOCOL_VERSION = 1;
export const AUTH_CONTEXT = "PCCONTROL-AUTH-v1";
export const AUTH_MAX_SKEW_MS = 60_000;
export const COMMAND_TTL_MS = 60_000;

// Exact strings so the Durable Object can auto-respond without waking up.
export const HEARTBEAT = '{"type":"HEARTBEAT"}';
export const HEARTBEAT_ACK = '{"type":"HEARTBEAT_ACK"}';

export const OPERATIONS = ["SHUTDOWN", "RESTART", "SLEEP", "GET_STATUS", "GET_METRICS", "GET_SYSTEM_INFO", "LIST_APPS", "CLOSE_APP", "SCREENSHOT", "LIST_SHORTCUTS", "LAUNCH_APP", "OPEN_URL", "SHOW_MESSAGE", "UPDATE_AGENT"] as const;
/** SHOW_MESSAGE: longest text shown in the window on the PC's screen. */
export const MESSAGE_MAX = 500;
/** OPEN_URL: which browser opens the link; "default" is the one Windows uses. */
export const BROWSERS = ["default", "chrome", "firefox", "msedge"] as const;
export type Browser = (typeof BROWSERS)[number];
export type Operation = (typeof OPERATIONS)[number];
export const CONFIRM_REQUIRED: readonly Operation[] = ["SHUTDOWN", "RESTART"];

export type CommandStatus = "PENDING" | "SENT" | "RECEIVED" | "EXECUTING" | "COMPLETED" | "FAILED" | "EXPIRED";

export const AGENT_MESSAGE_TYPES = [
  "COMMAND_RECEIVED", "COMMAND_EXECUTING", "COMMAND_COMPLETED", "COMMAND_FAILED", "STATUS_UPDATE", "METRICS_UPDATE",
  "ACTIVITY", "EVENT",
] as const;
/** EVENT kinds an agent may report. */
export const AGENT_EVENTS = ["UNLOCK_ATTEMPT", "GAME_BLOCKED", "BROWSER_BLOCKED", "AGENT_STOPPED", "AGENT_GAP"] as const;

/** Server → agent: what the agent must enforce. Sent on connect and whenever it changes. */
export type AgentPolicy = { lock: boolean; reason: "MANUAL" | "SCHEDULE" | null; tracking: boolean;
  /** Close games as soon as they are in the foreground (outside game hours or daily limit reached); the PC stays usable. */
  block_games: boolean; games_reason: "MANUAL" | "STUDY" | "SCHEDULE" | "LIMIT" | null;
  games_extra: string[]; games_ignored: string[];
  /** Send ACTIVITY every minute: only when a rule needs the foreground app or a clock. Otherwise the PC stays quiet. */
  report: boolean;
  /** Websites, enforced through the browsers' own policies: BLOCK = block web_block; STUDY = only web_allow. */
  web_mode: "BLOCK" | "STUDY" | null; web_block: string[]; web_allow: string[] };
export type AgentMessageType = (typeof AGENT_MESSAGE_TYPES)[number];

export interface Envelope<T extends string = string, P = Record<string, unknown>> {
  message_id: string;
  protocol_version: number;
  device_id: string;
  command_id: string | null;
  timestamp: string;
  type: T;
  payload: P;
}

export interface Metrics {
  cpu_percent: number | null;
  ram_used_bytes: number | null;
  ram_total_bytes: number | null;
  temperature_c: number | null; // null = sensor not available, never 0
  uptime_seconds: number | null;
  disks: { name: string; total_bytes: number; free_bytes: number }[] | null;
}

/** CLOSE_APP: pid from a LIST_APPS result; force=false asks the app to close (it may ask to save), true kills it. */
/** LAUNCH_APP: id of a Start-menu shortcut from a LIST_SHORTCUTS result (16 hex chars), never a path. */
/** OPEN_URL: an http(s) link only (never file:, javascript: or a path), opened in the signed-in user's browser. */
/** SHOW_MESSAGE: plain text (line breaks kept, other control characters removed) shown in a window on the PC's screen. */
export type CommandParams = { pid: number; force: boolean } | { id: string } | { url: string; browser: Browser } | { text: string } | null;
export type CommandRequest = Envelope<"COMMAND_REQUEST", { operation: Operation; expires_at: string; params?: CommandParams }>;

/** Validates params for an operation; returns the canonical params or undefined when invalid. */
export function parseParams(operation: Operation, raw: unknown): CommandParams | undefined {
  if (operation === "OPEN_URL") {
    const { url, browser = "default" } = (raw ?? {}) as Record<string, unknown>;
    if (typeof url !== "string" || url.length > 2048 || !BROWSERS.includes(browser as Browser)) return undefined;
    let u: URL;
    try { u = new URL(url); } catch { return undefined; }
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? { url: u.href, browser: browser as Browser } : undefined;
  }
  if (operation === "SHOW_MESSAGE") {
    const text = (raw as Record<string, unknown> | null)?.text;
    if (typeof text !== "string") return undefined;
    const clean = text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim();
    return clean.length > 0 && clean.length <= MESSAGE_MAX ? { text: clean } : undefined;
  }
  if (operation === "LAUNCH_APP") {
    const id = (raw as Record<string, unknown> | null)?.id;
    return typeof id === "string" && /^[0-9a-f]{16}$/.test(id) ? { id } : undefined;
  }
  if (operation !== "CLOSE_APP") return raw == null ? null : undefined;
  if (typeof raw !== "object" || raw === null) return undefined;
  const { pid, force } = raw as Record<string, unknown>;
  if (!Number.isInteger(pid) || (pid as number) <= 4 || (pid as number) > 0x7fffffff) return undefined; // 0 and 4 are System
  if (force !== undefined && typeof force !== "boolean") return undefined;
  return { pid: pid as number, force: force === true };
}

/** Status transitions an agent message may perform, and which current states it may advance from. */
export const TRANSITIONS: Record<string, { to: CommandStatus; from: CommandStatus[]; stamp: string }> = {
  COMMAND_RECEIVED: { to: "RECEIVED", from: ["PENDING", "SENT"], stamp: "received_at" },
  COMMAND_EXECUTING: { to: "EXECUTING", from: ["PENDING", "SENT", "RECEIVED"], stamp: "executing_at" },
  COMMAND_COMPLETED: { to: "COMPLETED", from: ["PENDING", "SENT", "RECEIVED", "EXECUTING"], stamp: "finished_at" },
  COMMAND_FAILED: { to: "FAILED", from: ["PENDING", "SENT", "RECEIVED", "EXECUTING"], stamp: "finished_at" },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
export const isOperation = (v: unknown): v is Operation => OPERATIONS.includes(v as Operation);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const numOrNull = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  v === null || (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max);

export function authPayload(deviceId: string, timestampMs: string, nonce: string): string {
  return `${AUTH_CONTEXT}\n${deviceId}\n${timestampMs}\n${nonce}`;
}

export type ValidationResult = { ok: true; msg: Envelope<AgentMessageType> } | { ok: false; error: string };

/** Validates a message received from an agent. `deviceId` is the authenticated socket's device. */
export function validateAgentMessage(raw: string, deviceId: string, now = Date.now()): ValidationResult {
  // 512 KB: app lists carry one small PNG icon per app (~2.5 KB each) and SCREENSHOT a ≤180 KB JPEG (Cloudflare caps a message at 1 MB).
  if (raw.length > 512 * 1024) return { ok: false, error: "TOO_LARGE" };
  let m: unknown;
  try { m = JSON.parse(raw); } catch { return { ok: false, error: "INVALID_JSON" }; }
  if (!isObj(m)) return { ok: false, error: "NOT_OBJECT" };
  if (m.protocol_version !== PROTOCOL_VERSION) return { ok: false, error: "UNSUPPORTED_VERSION" };
  if (!isUuid(m.message_id)) return { ok: false, error: "BAD_MESSAGE_ID" };
  if (m.device_id !== deviceId) return { ok: false, error: "DEVICE_MISMATCH" };
  if (!AGENT_MESSAGE_TYPES.includes(m.type as AgentMessageType)) return { ok: false, error: "UNKNOWN_TYPE" };
  const ts = typeof m.timestamp === "string" ? Date.parse(m.timestamp) : NaN;
  if (!Number.isFinite(ts) || Math.abs(now - ts) > 5 * 60_000) return { ok: false, error: "STALE_TIMESTAMP" };
  if (!isObj(m.payload)) return { ok: false, error: "BAD_PAYLOAD" };

  const type = m.type as AgentMessageType;
  const p = m.payload;
  if (type === "ACTIVITY") {
    // One per minute: the app in the foreground (null = locked / nobody signed in). Only names, never window titles.
    const okStr = (v: unknown) => v === null || (typeof v === "string" && v.length <= 120);
    if (!okStr(p.app ?? null) || !okStr(p.exe ?? null) || typeof p.game !== "boolean") return { ok: false, error: "BAD_PAYLOAD" };
  } else if (type === "EVENT") {
    if (!AGENT_EVENTS.includes(p.kind as (typeof AGENT_EVENTS)[number])) return { ok: false, error: "BAD_PAYLOAD" };
    if (p.app != null && (typeof p.app !== "string" || p.app.length > 120)) return { ok: false, error: "BAD_PAYLOAD" };
    // AGENT_GAP: minutes the PC was awake without the agent connected; down = the agent itself was not running.
    if (p.kind === "AGENT_GAP" && (!Number.isInteger(p.minutes) || (p.minutes as number) < 1 || (p.minutes as number) > 525_600 || typeof p.down !== "boolean"))
      return { ok: false, error: "BAD_PAYLOAD" };
  } else if (type.startsWith("COMMAND_")) {
    if (!isUuid(m.command_id)) return { ok: false, error: "BAD_COMMAND_ID" };
    if (type === "COMMAND_FAILED" && (typeof p.error !== "string" || p.error.length > 500))
      return { ok: false, error: "BAD_PAYLOAD" };
  } else {
    const ok = numOrNull(p.cpu_percent ?? null, 0, 100) && numOrNull(p.ram_used_bytes ?? null)
      && numOrNull(p.ram_total_bytes ?? null) && numOrNull(p.temperature_c ?? null, -50, 150)
      && numOrNull(p.gpu_temperature_c ?? null, -50, 150)
      && numOrNull(p.uptime_seconds ?? null) && (p.disks == null || Array.isArray(p.disks))
      && (p.system_info == null || isObj(p.system_info));
    if (!ok) return { ok: false, error: "BAD_PAYLOAD" };
  }
  return { ok: true, msg: m as unknown as Envelope<AgentMessageType> };
}

export function commandRequest(deviceId: string, commandId: string, operation: Operation, expiresAt: string, params: CommandParams = null): CommandRequest {
  return {
    message_id: crypto.randomUUID(), protocol_version: PROTOCOL_VERSION, device_id: deviceId,
    command_id: commandId, timestamp: new Date().toISOString(), type: "COMMAND_REQUEST",
    payload: { operation, expires_at: expiresAt, ...(params ? { params } : {}) },
  };
}
