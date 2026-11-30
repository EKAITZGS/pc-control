import { COMMAND_TTL_MS, CONFIRM_REQUIRED, isOperation, isUuid } from "@pc-control/protocol";
import { isValidPublicKey, newPairingCode, normalizePairingCode, sha256Hex, verifyAgentSignature, verifyUser } from "./auth";
import { DeviceHub } from "./device-hub";
import { db, type SupabaseEnv } from "./supabase";

export { DeviceHub };

interface Env extends SupabaseEnv {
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
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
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

  if (pathname === "/api/agent/connect") {
    if (req.headers.get("Upgrade") !== "websocket") return err(426, "WEBSOCKET_REQUIRED");
    if (!(await env.AGENT_LIMITER.limit({ key: `connect:${ip}` })).success) return err(429, "RATE_LIMITED");
    const deviceId = req.headers.get("X-Device-Id");
    const ts = req.headers.get("X-Timestamp") ?? "";
    const nonce = req.headers.get("X-Nonce") ?? "";
    const sig = req.headers.get("X-Signature") ?? "";
    if (!isUuid(deviceId)) return err(401, "UNAUTHORIZED");
    // Only non-revoked credentials (unlink_device revokes them).
    const res = await db(env, `device_credentials?device_id=eq.${deviceId}&revoked_at=is.null&select=public_key`);
    const cred = res.ok ? ((await res.json()) as { public_key: string }[])[0] : undefined;
    if (!cred || !(await verifyAgentSignature(cred.public_key, deviceId, ts, nonce, sig))) return err(401, "UNAUTHORIZED");
    return hub(env, deviceId).fetch("https://hub/connect", {
      headers: { Upgrade: "websocket", "X-Device-Id": deviceId, "X-Nonce": nonce },
    });
  }

  // ---------- User endpoints (Supabase session) ----------
  if (!pathname.startsWith("/api/")) return err(404, "NOT_FOUND");
  const userId = await verifyUser(req, env.SUPABASE_URL);
  if (!userId) return err(401, "UNAUTHORIZED");
  if (!(await env.USER_LIMITER.limit({ key: userId })).success) return err(429, "RATE_LIMITED");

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

  const m = pathname.match(/^\/api\/devices\/([^/]+)(\/commands)?$/);
  if (!m || !isUuid(m[1])) return err(404, "NOT_FOUND");
  const deviceId = m[1];

  if (!m[2] && req.method === "DELETE") {
    const res = await db(env, "rpc/unlink_device", {
      method: "POST", body: JSON.stringify({ p_device_id: deviceId, p_user_id: userId }),
    });
    if (!res.ok) throw new Error(`unlink_device failed: ${res.status} ${await res.text()}`);
    if (!(await res.json())) return err(404, "NOT_FOUND");
    await hub(env, deviceId).fetch("https://hub/disconnect", { method: "POST" });
    return new Response(null, { status: 204 });
  }

  if (m[2] && req.method === "POST") {
    const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const operation = b?.operation;
    if (!isOperation(operation)) return err(400, "INVALID_OPERATION");
    if (CONFIRM_REQUIRED.includes(operation) && b?.confirm !== true) return err(400, "CONFIRMATION_REQUIRED");
    const idem = req.headers.get("Idempotency-Key");
    if (idem !== null && !/^[\w-]{8,64}$/.test(idem)) return err(400, "INVALID_IDEMPOTENCY_KEY");

    // Ownership check: the secret key bypasses RLS, so this filter is the authorization.
    const own = await db(env, `devices?id=eq.${deviceId}&user_id=eq.${userId}&revoked_at=is.null&select=id`);
    if (!own.ok || !((await own.json()) as unknown[]).length) return err(404, "NOT_FOUND");

    const ins = await db(env, "commands", {
      method: "POST", headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        user_id: userId, device_id: deviceId, operation, client_request_id: idem,
        expires_at: new Date(Date.now() + COMMAND_TTL_MS).toISOString(),
      }),
    });
    if (ins.status === 409 && idem) {
      // Same Idempotency-Key: return the existing order, never resend it.
      const prev = await db(env, `commands?user_id=eq.${userId}&client_request_id=eq.${encodeURIComponent(idem)}`);
      return Response.json(((await prev.json()) as unknown[])[0], { status: 200 });
    }
    if (!ins.ok) throw new Error(`command insert failed: ${ins.status} ${await ins.text()}`);
    const [cmd] = (await ins.json()) as { id: string; device_id: string; operation: string; expires_at: string }[];
    const sent = (await (await hub(env, deviceId).fetch("https://hub/command", {
      method: "POST", body: JSON.stringify(cmd),
    })).json()) as object;
    return Response.json({ ...cmd, ...sent }, { status: 202 });
  }

  return err(405, "METHOD_NOT_ALLOWED");
}
