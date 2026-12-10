import { isUuid } from "@pc-control/protocol";
import { newPairingCode, normalizePairingCode, sha256Hex } from "./auth";
import { audit } from "./center";
import { db, type SupabaseEnv } from "./supabase";

const INVITE_TTL_MS = 48 * 3_600_000;
const err = (status: number, error: string) => Response.json({ error }, { status });

/** What `me` may do with a PC: `owner` is the account it belongs to; `guest` came in with an invitation for that PC only. */
export type Access = { owner: string; control: boolean; guest: boolean };

/** Same SQL rule as RLS (member_sees, device_shares). Fails closed. */
export async function deviceAccess(env: SupabaseEnv, me: string, deviceId: string): Promise<Access | null> {
  const res = await db(env, "rpc/device_access", { method: "POST", body: JSON.stringify({ p_me: me, p_device: deviceId }) });
  if (!res.ok) throw new Error(`device_access failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as Access | null;
}

/** A guest watches (status, metrics, screen, usage, live view); with «controlar» also sends orders and changes its
 *  settings. Never unlinks, deletes its usage, schedules or invites. */
export function guestAllowed(method: string, sub: string | undefined, control: boolean): boolean {
  if (method === "GET") return sub === "/metrics" || sub === "/screen" || sub === "/usage";
  if (method === "POST" && (sub === "/watch" || sub === "/live")) return true;
  return control && ((method === "POST" && sub === "/commands") || (method === "PATCH" && sub === "/settings"));
}

/** Invitations for one PC. `me` is who is signed in, `account` whose PCs they manage (teachers are stopped by adminOnly). */
export async function shareRoute(req: Request, env: SupabaseEnv, me: string, account: string): Promise<Response | null> {
  const { pathname } = new URL(req.url);

  if (pathname === "/api/shares/join" && req.method === "POST") {
    const code = normalizePairingCode(((await req.json().catch(() => null)) as { code?: unknown } | null)?.code);
    if (!code) return err(400, "INVALID_CODE");
    const res = await db(env, "rpc/join_device", { method: "POST", body: JSON.stringify({ p_code_hash: await sha256Hex(code), p_user: me }) });
    if (!res.ok) {
      const text = await res.text();
      for (const e of ["INVALID_CODE", "ALREADY_YOURS"]) if (text.includes(e)) return err(e === "INVALID_CODE" ? 400 : 409, e);
      throw new Error(`join_device failed: ${res.status} ${text}`);
    }
    return Response.json({ device_id: await res.json() });
  }

  const m = pathname.match(/^\/api\/devices\/([^/]+)\/(invite|shares\/([^/]+))$/);
  if (!m) return null;
  if (!isUuid(m[1]) || (m[3] !== undefined && !isUuid(m[3]))) return err(404, "NOT_FOUND");
  const own = await db(env, `devices?id=eq.${m[1]}&user_id=eq.${account}&revoked_at=is.null&select=id`);
  if (!own.ok) throw new Error(`device lookup failed: ${own.status}`);
  if (!((await own.json()) as unknown[]).length) return err(404, "NOT_FOUND");

  if (m[2] === "invite" && req.method === "POST") {
    const control = ((await req.json().catch(() => null)) as { control?: unknown } | null)?.control === true;
    const code = newPairingCode(), expires_at = new Date(Date.now() + INVITE_TTL_MS).toISOString();
    const res = await db(env, "device_invites", { method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ code_hash: await sha256Hex(code), device_id: m[1], can_control: control, expires_at }) });
    if (!res.ok) throw new Error(`device invite failed: ${res.status} ${await res.text()}`);
    await audit(env, account, me, m[1], "DEVICE_INVITE", { control });
    return Response.json({ code, expires_at }, { status: 201 });
  }
  if (m[3] && req.method === "DELETE") {
    const res = await db(env, `device_shares?device_id=eq.${m[1]}&user_id=eq.${m[3]}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
    if (!res.ok) throw new Error(`share delete failed: ${res.status} ${await res.text()}`);
    return new Response(null, { status: 204 });
  }
  return err(405, "METHOD_NOT_ALLOWED");
}

/** A guest leaves a shared PC (the owner keeps it). */
export async function leaveShare(env: SupabaseEnv, me: string, deviceId: string): Promise<Response> {
  const res = await db(env, `device_shares?device_id=eq.${deviceId}&user_id=eq.${me}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  if (!res.ok) throw new Error(`share leave failed: ${res.status} ${await res.text()}`);
  return new Response(null, { status: 204 });
}
