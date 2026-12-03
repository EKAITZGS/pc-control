import { isUuid } from "@pc-control/protocol";
import { newPairingCode, normalizePairingCode, sha256Hex } from "./auth";
import { notify, type PushEnv } from "./parental";
import { db, type SupabaseEnv } from "./supabase";

const INVITE_TTL_MS = 48 * 3_600_000;
const err = (status: number, error: string) => Response.json({ error }, { status });
const isCount = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 1000;

/** The account a user works on: their center's if they are a teacher, otherwise their own. */
export async function accountOf(env: SupabaseEnv, userId: string): Promise<string> {
  const res = await db(env, `center_members?member_id=eq.${userId}&select=owner_id`);
  // Never fall back to "own account" on a failed lookup: a teacher would then act with administrator rights.
  if (!res.ok) throw new Error(`center lookup failed: ${res.status}`);
  return ((await res.json()) as { owner_id: string }[])[0]?.owner_id ?? userId;
}

/** What only the administrator may do. Teachers can watch, send orders, change settings and see alerts. */
export function adminOnly(method: string, pathname: string): boolean {
  if (pathname === "/api/pairing-codes" || pathname === "/api/pair-requests/claim" || pathname === "/api/center/invite") return true;
  if (pathname === "/api/groups") return method === "POST";
  if (/^\/api\/groups\/[^/]+$/.test(pathname)) return true; // delete
  if (/^\/api\/groups\/[^/]+\/(devices|pairing-code)$/.test(pathname)) return true;
  // unlink a PC, or erase history (a PC's usage log, the account's alerts)
  return method === "DELETE" && (pathname === "/api/notifications" || /^\/api\/devices\/[^/]+(\/usage)?$/.test(pathname));
}

/** Everything under /api/center. `me` is who is signed in; `account` is whose PCs they work on. */
export async function centerRoute(req: Request, env: SupabaseEnv & PushEnv, me: string, account: string): Promise<Response> {
  const { pathname } = new URL(req.url);

  if (pathname === "/api/center/invite" && req.method === "POST") {
    if (me !== account) return err(403, "ADMIN_ONLY");
    // Approved centers invite; so does the platform owner (who approves the others).
    const ok = await db(env, `center_requests?user_id=eq.${me}&status=eq.approved&select=user_id`);
    const owner = await db(env, `app_admins?user_id=eq.${me}&select=user_id`);
    if (!ok.ok || !owner.ok) throw new Error(`center status failed: ${ok.status} ${owner.status}`);
    if (!((await ok.json()) as unknown[]).length && !((await owner.json()) as unknown[]).length) return err(403, "NOT_APPROVED");
    const code = newPairingCode(), expires_at = new Date(Date.now() + INVITE_TTL_MS).toISOString();
    const res = await db(env, "center_invites", { method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ owner_id: me, code_hash: await sha256Hex(code), expires_at }) });
    if (!res.ok) throw new Error(`invite insert failed: ${res.status} ${await res.text()}`);
    return Response.json({ code, expires_at }, { status: 201 });
  }

  // Read-only view of an approved center's PCs, for the platform owner's support. Never other accounts, never orders.
  const ov = pathname.match(/^\/api\/center\/overview\/([^/]+)$/);
  if (ov && req.method === "GET" && isUuid(ov[1])) {
    const owner = await db(env, `app_admins?user_id=eq.${me}&select=user_id`);
    if (!owner.ok) throw new Error(`owner lookup failed: ${owner.status}`);
    if (!((await owner.json()) as unknown[]).length) return err(403, "NOT_OWNER");
    const ok = await db(env, `center_requests?user_id=eq.${ov[1]}&status=eq.approved&select=center_name`);
    if (!ok.ok) throw new Error(`center lookup failed: ${ok.status}`);
    const center = ((await ok.json()) as { center_name: string }[])[0];
    if (!center) return err(404, "NOT_FOUND");
    const [pcs, rooms] = await Promise.all([
      db(env, `devices?user_id=eq.${ov[1]}&revoked_at=is.null&select=id,name,group_id,device_status(online,last_seen_at)&order=name&limit=1000`),
      db(env, `device_groups?user_id=eq.${ov[1]}&select=id,name&order=name`),
    ]);
    if (!pcs.ok || !rooms.ok) throw new Error(`overview failed: ${pcs.status} ${rooms.status}`);
    type Row = { id: string; name: string; group_id: string | null; device_status: { online: boolean; last_seen_at: string | null } | { online: boolean; last_seen_at: string | null }[] | null };
    const devices = ((await pcs.json()) as Row[]).map((d) => { const st = Array.isArray(d.device_status) ? d.device_status[0] : d.device_status; return { id: d.id, name: d.name, group_id: d.group_id, online: !!st?.online, last_seen_at: st?.last_seen_at ?? null }; });
    return Response.json({ center: center.center_name, devices, groups: await rooms.json() });
  }

  if (pathname === "/api/center/join" && req.method === "POST") {
    const code = normalizePairingCode(((await req.json().catch(() => null)) as { code?: unknown } | null)?.code);
    if (!code) return err(400, "INVALID_CODE");
    const res = await db(env, "rpc/join_center", { method: "POST", body: JSON.stringify({ p_code_hash: await sha256Hex(code), p_user: me }) });
    if (res.ok) return new Response(null, { status: 204 });
    const text = await res.text();
    if (text.includes("INVALID_CODE")) return err(400, "INVALID_CODE");
    if (text.includes("CANNOT_JOIN")) return err(409, "CANNOT_JOIN");
    throw new Error(`join_center failed: ${res.status} ${text}`);
  }

  // Ask to be a center; the platform owner is told on their phone.
  if (pathname === "/api/center/request" && req.method === "POST") {
    if (me !== account) return err(403, "ADMIN_ONLY");
    const b = (await req.json().catch(() => null)) as { name?: unknown; pcs?: unknown } | null;
    const name = typeof b?.name === "string" ? b.name.trim() : "", pcs = b?.pcs ?? 1; // the number of PCs is no longer asked: only the owner's yes counts
    if (!name || name.length > 80) return err(400, "INVALID_NAME");
    if (!isCount(pcs)) return err(400, "INVALID_COUNT");
    const res = await db(env, "rpc/request_center", { method: "POST", body: JSON.stringify({ p_user: me, p_name: name, p_pcs: pcs }) });
    if (!res.ok) {
      const text = await res.text();
      if (text.includes("ALREADY_CENTER")) return err(409, "ALREADY_CENTER");
      throw new Error(`request_center failed: ${res.status} ${text}`);
    }
    const owners = await db(env, "app_admins?select=user_id");
    if (owners.ok) for (const o of (await owners.json()) as { user_id: string }[])
      await notify(env, o.user_id, null, "Solicitud de centro", `${name} pide ser centro.`, o.user_id);
    return new Response(null, { status: 204 });
  }

  // The owner accepts or rejects. The database function checks that `me` really is the owner.
  const d = pathname.match(/^\/api\/center\/requests\/([^/]+)$/);
  if (d && req.method === "POST" && isUuid(d[1])) {
    const b = (await req.json().catch(() => null)) as { approve?: unknown } | null;
    if (typeof b?.approve !== "boolean") return err(400, "INVALID_BODY");
    const res = await db(env, "rpc/decide_center", { method: "POST", body: JSON.stringify({ p_admin: me, p_user: d[1], p_approve: b.approve, p_max: b.approve ? 100000 : 0 }) });
    if (!res.ok) {
      const text = await res.text();
      if (text.includes("NOT_OWNER")) return err(403, "NOT_OWNER");
      if (text.includes("NOT_PENDING")) return err(409, "NOT_PENDING");
      throw new Error(`decide_center failed: ${res.status} ${text}`);
    }
    await notify(env, d[1], null, b.approve ? "Centro aprobado" : "Solicitud rechazada",
      b.approve ? "Ya puedes crear aulas, vincular ordenadores e invitar profesores." : "Tu solicitud de centro no se ha aceptado.", d[1]);
    return new Response(null, { status: 204 });
  }

  // The administrator removes a teacher, or a teacher leaves.
  const m = pathname.match(/^\/api\/center\/members\/([^/]+)$/);
  if (m && req.method === "DELETE" && isUuid(m[1])) {
    const filter = m[1] === me ? `member_id=eq.${me}` : `member_id=eq.${m[1]}&owner_id=eq.${me}`;
    const res = await db(env, `center_members?${filter}`, { method: "DELETE", headers: { Prefer: "return=representation" } });
    if (!res.ok) throw new Error(`member delete failed: ${res.status} ${await res.text()}`);
    return ((await res.json()) as unknown[]).length ? new Response(null, { status: 204 }) : err(404, "NOT_FOUND");
  }
  return err(404, "NOT_FOUND");
}
