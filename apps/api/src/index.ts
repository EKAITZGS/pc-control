import { COMMAND_TTL_MS, CONFIRM_REQUIRED, isOperation, isUuid, parseParams, type CommandParams } from "@pc-control/protocol";
import { isValidPublicKey, newPairingCode, normalizePairingCode, sha256Hex, verifyAgentSignature, verifyUser } from "./auth";
import { DeviceHub } from "./device-hub";
import { groupRoute } from "./groups";
import { claimPairRequest, createPairRequest, pollPairRequest } from "./pair-request";
import { accountOf, adminOnly, audit, centerRoute, isOwner } from "./center";
import { deviceAccess, guestAllowed, leaveShare, shareRoute } from "./share";
import { IMPORTANT_ALERTS, lockPatch, notify, parseSettingsPatch, PUSH_HOSTS, PUSH_LEVELS, type PushEnv } from "./parental";
import { isTimeZone, nextWeeklyRun } from "./schedule";
import { db, patch, type SupabaseEnv } from "./supabase";

export { DeviceHub };

interface Env extends PushEnv {
  DEVICE_HUB: DurableObjectNamespace<DeviceHub>;
  ALLOWED_ORIGIN: string;
  USER_LIMITER: RateLimit;
  AGENT_LIMITER: RateLimit;
}

const PAIRING_TTL_MS = 10 * 60_000;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const cors = {
      "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN,
      "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key",
      "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
      Vary: "Origin",
    };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    try {
      const res = await route(req, env);
      if (res.status === 101) return res; // WebSocket upgrade: headers are immutable
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
      return out;
    } catch (e) {
      console.error(e);
      return Response.json({ error: "INTERNAL" }, { status: 500, headers: cors });
    }
  },

  // Cron Trigger (every minute): runs due automations server-side, whether or not the phone is open.
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runDueSchedules(env));
  },
} satisfies ExportedHandler<Env>;

const err = (status: number, error: string) => Response.json({ error }, { status });
const hub = (env: Env, deviceId: string) => env.DEVICE_HUB.get(env.DEVICE_HUB.idFromName(deviceId));

async function route(req: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(req.url);
  const ip = req.headers.get("CF-Connecting-IP") ?? "unknown";

  if (pathname === "/health") return Response.json({ ok: true });

  // ---------- Agent endpoints (no user session) ----------
  if (pathname === "/api/agent/pair" && req.method === "POST") {
    if (!(await env.AGENT_LIMITER.limit({ key: `pair:${ip}` })).success) return err(429, "RATE_LIMITED");
    const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const code = normalizePairingCode(b?.code);
    const name = typeof b?.device_name === "string" ? b.device_name.trim().slice(0, 64) : "";
    if (!code || !name || !(await isValidPublicKey(b?.public_key))) return err(400, "INVALID_REQUEST");
    const res = await db(env, "rpc/pair_device", {
      method: "POST",
      body: JSON.stringify({
        p_code_hash: await sha256Hex(code), p_public_key: b!.public_key, p_name: name,
        p_os_version: String(b!.os_version ?? "").slice(0, 128) || null,
        p_agent_version: String(b!.agent_version ?? "").slice(0, 32) || null,
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      if (text.includes("INVALID_CODE")) return err(400, "INVALID_CODE");
      if (text.includes("DEVICE_LIMIT")) return err(403, "DEVICE_LIMIT");
      throw new Error(`pair_device failed: ${res.status} ${text}`);
    }
    return Response.json({ device_id: await res.json() }, { status: 201 });
  }

  // Pairing by QR (see pair-request.ts): the PC shows a QR, the phone claims it, the PC picks up a normal pairing code.
  if (pathname === "/api/agent/pair-request" && (req.method === "POST" || req.method === "GET")) {
    if (!(await env.AGENT_LIMITER.limit({ key: `pairreq:${ip}` })).success) return err(429, "RATE_LIMITED");
    return req.method === "POST" ? createPairRequest(env) : pollPairRequest(env, new URL(req.url).searchParams.get("poll") ?? "");
  }

  if (pathname === "/api/agent/connect") {
    if (req.headers.get("Upgrade") !== "websocket") return err(426, "WEBSOCKET_REQUIRED");
    if (!(await env.AGENT_LIMITER.limit({ key: `connect:${ip}` })).success) return err(429, "RATE_LIMITED");
    const deviceId = req.headers.get("X-Device-Id");
    const ts = req.headers.get("X-Timestamp") ?? "";
    const nonce = req.headers.get("X-Nonce") ?? "";
    const sig = req.headers.get("X-Signature") ?? "";
    if (!isUuid(deviceId)) return err(401, "UNAUTHORIZED");
    // Only non-revoked credentials (unlink_device revokes them). A PC unlinked while it was off still signs with its old key:
    // tell it (X-Revoked) so it stops for good and lets administrators uninstall it, instead of retrying forever.
    const res = await db(env, `device_credentials?device_id=eq.${deviceId}&select=public_key,revoked_at&order=revoked_at.desc.nullsfirst&limit=1`);
    const cred = res.ok ? ((await res.json()) as { public_key: string; revoked_at: string | null }[])[0] : undefined;
    if (!cred || !(await verifyAgentSignature(cred.public_key, deviceId, ts, nonce, sig))) return err(401, "UNAUTHORIZED");
    if (cred.revoked_at) return Response.json({ error: "REVOKED" }, { status: 401, headers: { "X-Revoked": "1" } });
    return hub(env, deviceId).fetch("https://hub/connect", {
      headers: { Upgrade: "websocket", "X-Device-Id": deviceId, "X-Nonce": nonce },
    });
  }

  // Live screen viewer. Browsers can't send headers on a WebSocket, so the auth is a one-time 30 s ticket that
  // POST /api/devices/:id/live gave to the owner (checked and consumed by the hub).
  const live = pathname.match(/^\/api\/live\/([^/]+)$/);
  if (live) {
    if (req.headers.get("Upgrade") !== "websocket") return err(426, "WEBSOCKET_REQUIRED");
    const t = new URL(req.url).searchParams.get("t") ?? "";
    if (!isUuid(live[1]) || !/^[0-9a-f]{32}$/.test(t)) return err(401, "UNAUTHORIZED");
    return hub(env, live[1]).fetch(`https://hub/live?t=${t}`, { headers: { Upgrade: "websocket" } });
  }

  // Service worker → text of the newest notification for that phone. The id (sha256 of the push endpoint) is the
  // only key: it never leaves that phone and the endpoint is secret. Answers the oldest not-yet-shown one.
  if (pathname === "/api/push/next" && req.method === "GET") {
    if (!(await env.AGENT_LIMITER.limit({ key: `push:${ip}` })).success) return err(429, "RATE_LIMITED");
    const id = new URL(req.url).searchParams.get("id") ?? "";
    if (!/^[0-9a-f]{32}$/.test(id)) return err(400, "INVALID_REQUEST");
    const sres = await db(env, `push_subscriptions?id=eq.${id}&select=user_id,last_seen_at,level`);
    const [sub] = sres.ok ? ((await sres.json()) as { user_id: string; last_seen_at: string; level: string }[]) : [];
    if (!sub) return Response.json({});
    // A device set to "only important" skips the rest, or it would show an older unimportant one instead.
    const only = sub.level === "important" ? `&title=in.(${encodeURIComponent(IMPORTANT_ALERTS.map((t) => `"${t}"`).join(","))})` : "";
    const nres = await db(env, `notifications?user_id=eq.${await accountOf(env, sub.user_id)}&created_at=gt.${encodeURIComponent(sub.last_seen_at)}${only}&select=title,body,created_at&order=created_at.asc&limit=1`);
    const [n] = nres.ok ? ((await nres.json()) as { title: string; body: string; created_at: string }[]) : [];
    if (!n) return Response.json({});
    await db(env, `push_subscriptions?id=eq.${id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ last_seen_at: n.created_at }) });
    return Response.json({ title: n.title, body: n.body });
  }

  // ---------- User endpoints (Supabase session) ----------
  if (!pathname.startsWith("/api/")) return err(404, "NOT_FOUND");
  const me = await verifyUser(req, env.SUPABASE_URL);
  if (!me) return err(401, "UNAUTHORIZED");
  if (!(await env.USER_LIMITER.limit({ key: me })).success) return err(429, "RATE_LIMITED");
  // Everything below works on `userId`'s data: the center's for a teacher, with fewer rights.
  let userId = await accountOf(env, me);
  // The platform owner inside a center as support keeps the administrator's powers (except inviting, see centerRoute).
  if (userId !== me && adminOnly(req.method, pathname) && !(await isOwner(env, me))) return err(403, "ADMIN_ONLY");
  if (pathname.startsWith("/api/center/")) return centerRoute(req, env, me, userId);
  const shared = await shareRoute(req, env, me, userId);
  if (shared) return shared;

  if (pathname === "/api/notifications" && req.method === "DELETE") {
    // ?group_id= erases just that classroom/sector: the alerts of the PCs in it.
    const group = new URL(req.url).searchParams.get("group_id");
    let only = "";
    if (group !== null) {
      if (!isUuid(group)) return err(400, "INVALID_REQUEST");
      const pcs = await db(env, `devices?user_id=eq.${userId}&group_id=eq.${group}&select=id`);
      if (!pcs.ok) throw new Error(`group devices failed: ${pcs.status}`);
      const ids = ((await pcs.json()) as { id: string }[]).map((d) => d.id);
      if (!ids.length) return new Response(null, { status: 204 });
      only = `&device_id=in.(${ids.join(",")})`;
    }
    const res = await db(env, `notifications?user_id=eq.${userId}${only}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
    if (!res.ok) throw new Error(`alerts delete failed: ${res.status} ${await res.text()}`);
    return new Response(null, { status: 204 });
  }
  // Clears the activity log: its own rows, and who sent each order (the orders stay, for status and counts).
  if (pathname === "/api/activity" && req.method === "DELETE") {
    const [a, c] = await Promise.all([
      db(env, `activity_logs?user_id=eq.${userId}`, { method: "DELETE", headers: { Prefer: "return=minimal" } }),
      db(env, `commands?user_id=eq.${userId}&actor_id=not.is.null`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ actor_id: null }) }),
    ]);
    if (!a.ok || !c.ok) throw new Error(`activity delete failed: ${a.status} ${c.status}`);
    return new Response(null, { status: 204 });
  }

  if (pathname === "/api/pair-requests/claim" && req.method === "POST")
    return claimPairRequest(env, userId, (await req.json().catch(() => null)) as { r?: unknown; group_id?: unknown } | null);

  if (pathname === "/api/pairing-codes" && req.method === "POST") {
    const code = newPairingCode();
    const expires_at = new Date(Date.now() + PAIRING_TTL_MS).toISOString();
    const res = await db(env, "pairing_codes", {
      method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ user_id: userId, code_hash: await sha256Hex(code), expires_at }),
    });
    if (!res.ok) throw new Error(`pairing insert failed: ${res.status} ${await res.text()}`);
    return Response.json({ code, expires_at }, { status: 201 });
  }

  if (pathname === "/api/push/subscribe" && req.method === "POST") {
    const b = (await req.json().catch(() => null)) as { endpoint?: unknown; level?: unknown } | null, endpoint = b?.endpoint, level = b?.level ?? "all";
    if (!PUSH_LEVELS.includes(level as (typeof PUSH_LEVELS)[number])) return err(400, "INVALID_REQUEST");
    let host = "";
    try { host = typeof endpoint === "string" && endpoint.length <= 1024 && endpoint.startsWith("https://") ? new URL(endpoint).hostname : ""; } catch { /* invalid */ }
    if (!PUSH_HOSTS.test(host)) return err(400, "INVALID_REQUEST");
    const id = (await sha256Hex(endpoint as string)).slice(0, 32);
    const res = await db(env, "push_subscriptions?on_conflict=id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ id, user_id: me, endpoint, level, last_seen_at: new Date().toISOString() }) });
    if (!res.ok) throw new Error(`push subscribe failed: ${res.status} ${await res.text()}`);
    return Response.json({ id }, { status: 201 });
  }
  if (pathname === "/api/push/test" && req.method === "POST") {
    await notify(env, userId, null, "Avisos activados", "Así te llegarán los avisos de PC CONTROL.", me);
    return new Response(null, { status: 204 });
  }

  if (pathname === "/api/groups" || pathname.startsWith("/api/groups/")) return groupRoute(req, env, userId, (id) => hub(env, id), me);

  if (pathname === "/api/schedules" && req.method === "POST") return createSchedule(env, userId, me, (await req.json().catch(() => null)) as Record<string, unknown> | null);
  const sm = pathname.match(/^\/api\/schedules\/([^/]+)$/);
  if (sm && req.method === "PATCH") {
    // Toggle on/off. Turning a weekly one back on recomputes its next run; a past one-off cannot be re-enabled.
    const enabled = ((await req.json().catch(() => null)) as { enabled?: unknown } | null)?.enabled;
    if (!isUuid(sm[1]) || typeof enabled !== "boolean") return err(400, "INVALID_REQUEST");
    const cur = await db(env, `schedules?id=eq.${sm[1]}&user_id=eq.${userId}&select=*`);
    const [s] = cur.ok ? ((await cur.json()) as (ScheduleRow & { next_run_at: string | null })[]) : [];
    if (!s || !(await ownsDevice(env, me, s.device_id))) return err(404, "NOT_FOUND");
    let next: string | null = null;
    if (enabled) {
      if (s.kind === "weekly") next = nextWeeklyRun(s.time_of_day!, s.days!, s.timezone, new Date())!.toISOString();
      else if (s.next_run_at && Date.parse(s.next_run_at) > Date.now()) next = s.next_run_at;
      else return err(400, "SCHEDULE_IN_PAST");
    }
    const res = await db(env, `schedules?id=eq.${s.id}&user_id=eq.${userId}`, {
      method: "PATCH", headers: { Prefer: "return=representation" },
      body: JSON.stringify(enabled ? { enabled, next_run_at: next } : { enabled }),
    });
    if (!res.ok) throw new Error(`schedule update failed: ${res.status} ${await res.text()}`);
    return Response.json(((await res.json()) as unknown[])[0]);
  }
  if (sm && req.method === "DELETE") {
    if (!isUuid(sm[1])) return err(404, "NOT_FOUND");
    const cur = await db(env, `schedules?id=eq.${sm[1]}&user_id=eq.${userId}&select=device_id`);
    const [one] = cur.ok ? ((await cur.json()) as { device_id: string }[]) : [];
    if (!one || !(await ownsDevice(env, me, one.device_id))) return err(404, "NOT_FOUND");
    const res = await db(env, `schedules?id=eq.${sm[1]}&user_id=eq.${userId}`, { method: "DELETE", headers: { Prefer: "return=representation" } });
    if (!res.ok) throw new Error(`schedule delete failed: ${res.status} ${await res.text()}`);
    return ((await res.json()) as unknown[]).length ? new Response(null, { status: 204 }) : err(404, "NOT_FOUND");
  }

  const m = pathname.match(/^\/api\/devices\/([^/]+)(\/commands|\/metrics|\/screen|\/settings|\/usage|\/live|\/watch)?$/);
  if (!m || !isUuid(m[1])) return err(404, "NOT_FOUND");
  const deviceId = m[1];
  // One gate for every PC route: the person signed in (a teacher only for their classrooms), not just their center.
  const access = await deviceAccess(env, me, deviceId);
  if (!access) return err(404, "NOT_FOUND");
  if (access.guest) {
    // Someone else's PC shared with me: "unlink" only leaves it; everything else works on the owner's rows.
    if (!m[2] && req.method === "DELETE") return leaveShare(env, me, deviceId);
    if (!guestAllowed(req.method, m[2], access.control)) return err(403, access.control ? "ADMIN_ONLY" : "VIEW_ONLY");
    userId = access.owner;
  }

  if (m[2] === "/settings" && req.method === "PATCH") {
    const parsed = parseSettingsPatch(await req.json().catch(() => null));
    if ("error" in parsed) return err(400, parsed.error);
    let lockedBy: string | null = null;
    if ("locked" in parsed.patch) {
      const cur = await db(env, `device_settings?device_id=eq.${deviceId}&user_id=eq.${userId}&select=locked_by`);
      if (!cur.ok) throw new Error(`settings lookup failed: ${cur.status}`);
      lockedBy = ((await cur.json()) as { locked_by: string | null }[])[0]?.locked_by ?? null;
    }
    const guarded = lockPatch(parsed.patch, lockedBy, me, userId);
    if ("error" in guarded) return err(403, guarded.error);
    const res = await db(env, `device_settings?device_id=eq.${deviceId}&user_id=eq.${userId}&select=*,devices(name)`, {
      method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ ...guarded.patch, updated_at: new Date().toISOString() }) });
    if (!res.ok) throw new Error(`settings update failed: ${res.status} ${await res.text()}`);
    const [row] = (await res.json()) as unknown[];
    if (!row) return err(404, "NOT_FOUND");
    await hub(env, deviceId).fetch("https://hub/settings", { method: "POST", body: JSON.stringify(row) });
    await audit(env, userId, me, deviceId, "PARENTAL_SETTINGS", { keys: Object.keys(parsed.patch).filter((k) => k !== "timezone") });
    return Response.json(row);
  }
  if (m[2] === "/usage" && (req.method === "GET" || req.method === "DELETE")) {
    return hub(env, deviceId).fetch(`https://hub/usage?days=${Number(new URL(req.url).searchParams.get("days")) || 7}`, { method: req.method });
  }
  if (m[2] === "/live" && req.method === "POST") {
    await audit(env, userId, me, deviceId, "LIVE_VIEW");
    const canControl = !access.guest || access.control; // only a controller's ticket may send mouse/keyboard
    return hub(env, deviceId).fetch(`https://hub/live-ticket?control=${canControl ? 1 : 0}`, { method: "POST" });
  }
  if (m[2] === "/watch" && req.method === "POST") {
    return hub(env, deviceId).fetch("https://hub/watch", { method: "POST" });
  }
  if (m[2] === "/screen" && req.method === "GET") {
    return hub(env, deviceId).fetch("https://hub/screen");
  }
  if (m[2] === "/metrics" && req.method === "GET") {
    const range = new URL(req.url).searchParams.get("range");
    return hub(env, deviceId).fetch(`https://hub/metrics?range=${["15m", "1h", "6h", "24h", "7d", "30d"].includes(range ?? "") ? range : "1h"}`);
  }

  if (!m[2] && req.method === "DELETE") {
    const res = await db(env, "rpc/unlink_device", {
      method: "POST", body: JSON.stringify({ p_device_id: deviceId, p_user_id: userId }),
    });
    if (!res.ok) throw new Error(`unlink_device failed: ${res.status} ${await res.text()}`);
    if (!(await res.json())) return err(404, "NOT_FOUND");
    await hub(env, deviceId).fetch("https://hub/disconnect", { method: "POST" });
    return new Response(null, { status: 204 });
  }

  if (m[2] === "/commands" && req.method === "POST") {
    const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const operation = b?.operation;
    if (!isOperation(operation)) return err(400, "INVALID_OPERATION");
    const params = parseParams(operation, b?.params);
    if (params === undefined) return err(400, "INVALID_PARAMS");
    // Force-closing an app loses unsaved work, so it needs the same explicit confirmation as a shutdown.
    if ((CONFIRM_REQUIRED.includes(operation) || (params && "force" in params && params.force)) && b?.confirm !== true) return err(400, "CONFIRMATION_REQUIRED");
    const idem = req.headers.get("Idempotency-Key");
    if (idem !== null && !/^[\w-]{8,64}$/.test(idem)) return err(400, "INVALID_IDEMPOTENCY_KEY");
    return createCommand(env, userId, deviceId, operation, { idem, params, actor: me });
  }

  return err(405, "METHOD_NOT_ALLOWED");
}

// Authorization: the secret key bypasses RLS, so this is the check. `who` is a person: the owner, or a teacher (only
// the PCs of the classrooms assigned to them). Same SQL rule as RLS (member_sees); fails closed.
// A PC shared with `who` by invitation does not count here: guests never schedule (see the device gate for them).
const ownsDevice = async (env: Env, who: string, deviceId: string) => (await deviceAccess(env, who, deviceId))?.guest === false;

/** Records the order, hands it to the device's Durable Object, returns the order with its new status. */
async function createCommand(env: Env, userId: string, deviceId: string, operation: string,
  opts: { idem?: string | null; scheduleId?: string; params?: CommandParams; actor?: string }): Promise<Response> {
  const access = await deviceAccess(env, opts.actor ?? userId, deviceId);
  if (!access?.control) return err(404, "NOT_FOUND");
  const ins = await db(env, "commands", {
    method: "POST", headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      user_id: userId, actor_id: opts.actor ?? null, device_id: deviceId, operation, client_request_id: opts.idem ?? null, schedule_id: opts.scheduleId ?? null, params: opts.params ?? null,
      expires_at: new Date(Date.now() + COMMAND_TTL_MS).toISOString(),
    }),
  });
  if (ins.status === 409 && opts.idem) {
    // Same Idempotency-Key: return the existing order, never resend it.
    const prev = await db(env, `commands?user_id=eq.${userId}&client_request_id=eq.${encodeURIComponent(opts.idem)}`);
    return Response.json(((await prev.json()) as unknown[])[0], { status: 200 });
  }
  if (!ins.ok) throw new Error(`command insert failed: ${ins.status} ${await ins.text()}`);
  const [cmd] = (await ins.json()) as { id: string; device_id: string; operation: string; expires_at: string }[];
  const sent = (await (await hub(env, deviceId).fetch("https://hub/command", {
    method: "POST", body: JSON.stringify(cmd),
  })).json()) as object;
  return Response.json({ ...cmd, ...sent }, { status: 202 });
}

const SCHEDULE_OPS = ["SHUTDOWN", "RESTART", "SLEEP"];
const MAX_SCHEDULES_PER_USER = 20;

async function createSchedule(env: Env, userId: string, me: string, b: Record<string, unknown> | null): Promise<Response> {
  const deviceId = b?.device_id, operation = b?.operation, kind = b?.kind;
  if (!isUuid(deviceId) || typeof operation !== "string" || !SCHEDULE_OPS.includes(operation)) return err(400, "INVALID_REQUEST");
  const tz = b?.timezone ?? "Europe/Madrid";
  if (!isTimeZone(tz)) return err(400, "INVALID_TIMEZONE");

  const row: Record<string, unknown> = { user_id: userId, device_id: deviceId, operation, kind, timezone: tz };
  if (kind === "once") {
    const at = typeof b?.run_at === "string" ? Date.parse(b.run_at) : NaN;
    if (!Number.isFinite(at) || at < Date.now() + 30_000 || at > Date.now() + 366 * 86_400_000) return err(400, "INVALID_TIME");
    row.next_run_at = new Date(at).toISOString();
  } else if (kind === "weekly") {
    const time = b?.time, days = b?.days;
    if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return err(400, "INVALID_TIME");
    if (!Array.isArray(days) || !days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return err(400, "INVALID_DAYS");
    const uniq = [...new Set(days as number[])].sort();
    Object.assign(row, { time_of_day: time, days: uniq, next_run_at: nextWeeklyRun(time, uniq, tz, new Date())!.toISOString() });
  } else return err(400, "INVALID_KIND");

  if (!(await ownsDevice(env, me, deviceId))) return err(404, "NOT_FOUND");
  const count = await db(env, `schedules?user_id=eq.${userId}&select=id`, { headers: { Prefer: "count=exact", Range: "0-0" } });
  if (Number(count.headers.get("Content-Range")?.split("/")[1] ?? 0) >= MAX_SCHEDULES_PER_USER) return err(403, "SCHEDULE_LIMIT");

  const ins = await db(env, "schedules", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
  if (!ins.ok) throw new Error(`schedule insert failed: ${ins.status} ${await ins.text()}`);
  return Response.json(((await ins.json()) as unknown[])[0], { status: 201 });
}

type ScheduleRow = { id: string; user_id: string; device_id: string; operation: string; kind: string;
  time_of_day: string | null; days: number[] | null; timezone: string; next_run_at: string };

async function runDueSchedules(env: Env) {
  const now = new Date();
  const res = await db(env, `schedules?enabled=eq.true&next_run_at=lte.${now.toISOString()}&select=*&order=next_run_at&limit=50`);
  if (!res.ok) return console.error("schedules query failed", res.status, await res.text());
  for (const s of (await res.json()) as ScheduleRow[]) {
    try {
      const next = s.kind === "weekly" ? nextWeeklyRun(s.time_of_day!, s.days!, s.timezone, now) : null;
      // Claim by compare-and-set on next_run_at, so overlapping cron runs never execute it twice.
      const claim = await db(env, `schedules?id=eq.${s.id}&next_run_at=eq.${encodeURIComponent(s.next_run_at)}`, {
        method: "PATCH", headers: { Prefer: "return=representation" },
        body: JSON.stringify({ next_run_at: next?.toISOString() ?? null, enabled: next !== null, last_run_at: now.toISOString() }),
      });
      if (!claim.ok || !((await claim.json()) as unknown[]).length) continue;
      // A run missed by more than 10 min (outage) is skipped, never executed late: a late shutdown could surprise the user.
      if (now.getTime() - Date.parse(s.next_run_at) > 10 * 60_000) {
        await patch(env, `schedules?id=eq.${s.id}`, { last_status: "SKIPPED_LATE" });
        continue;
      }
      const out = (await (await createCommand(env, s.user_id, s.device_id, s.operation, { scheduleId: s.id })).json()) as { status?: string; error?: string };
      await patch(env, `schedules?id=eq.${s.id}`, { last_status: out.error ? `FAILED: ${out.error}` : out.status ?? "UNKNOWN" });
    } catch (e) {
      console.error("schedule run failed", s.id, e);
    }
  }
}
