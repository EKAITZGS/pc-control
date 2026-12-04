import { isUuid } from "@pc-control/protocol";
import { newPairingCode, normalizePairingCode, sha256Hex } from "./auth";
import { notify, type PushEnv } from "./parental";
import { db, type SupabaseEnv } from "./supabase";

const INVITE_TTL_MS = 48 * 3_600_000;
const err = (status: number, error: string) => Response.json({ error }, { status });

/** The account a user works on: their center's if they are a teacher, otherwise their own. */
export async function accountOf(env: SupabaseEnv, userId: string): Promise<string> {
  const res = await db(env, `center_members?member_id=eq.${userId}&select=owner_id`);
  // Never fall back to "own account" on a failed lookup: a teacher would then act with administrator rights.
  if (!res.ok) throw new Error(`center lookup failed: ${res.status}`);
  return ((await res.json()) as { owner_id: string }[])[0]?.owner_id ?? userId;
}

/** Teacher scoping, same rule as RLS (`member_sees`): the owner always; a teacher only their classrooms (or all, if
 *  the administrator ticked «todas»). Fails closed: a failed lookup throws instead of granting access. */
export async function memberSees(env: SupabaseEnv, me: string, owner: string, groupId: string | null): Promise<boolean> {
  if (me === owner) return true;
  return rpcBool(env, "member_sees", { p_me: me, p_owner: owner, p_group: groupId });
}

/** Can `me` (the person signed in, not their center) use this PC? Owner of a non-revoked PC, or a teacher of its room. */
export const canAccessDevice = (env: SupabaseEnv, me: string, deviceId: string) => rpcBool(env, "can_access_device", { p_me: me, p_device: deviceId });

async function rpcBool(env: SupabaseEnv, fn: string, args: Record<string, unknown>): Promise<boolean> {
  const res = await db(env, `rpc/${fn}`, { method: "POST", body: JSON.stringify(args) });
  if (!res.ok) throw new Error(`${fn} failed: ${res.status} ${await res.text()}`);
  return (await res.json()) === true;
}

/** Activity log for the administrator (activity_logs, readable only by the account owner): who did what, on which PC.
 *  A failed write is logged, never shown to the user: the action itself already happened. */
export async function audit(env: SupabaseEnv, account: string, me: string, deviceId: string | null, event: string, details: Record<string, unknown> = {}) {
  const res = await db(env, "activity_logs", { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ user_id: account, device_id: deviceId, event, details: { ...details, actor_id: me } }) });
  if (!res.ok) console.error("audit failed", event, res.status, await res.text());
}

/** What only the administrator may do. Teachers can watch, send orders, change settings and see alerts. */
export function adminOnly(method: string, pathname: string): boolean {
  if (pathname === "/api/pairing-codes" || pathname === "/api/pair-requests/claim" || pathname === "/api/center/invite") return true;
  if (pathname === "/api/groups") return method === "POST";
  if (/^\/api\/groups\/[^/]+$/.test(pathname)) return true; // delete
  if (/^\/api\/groups\/[^/]+\/(devices|pairing-code)$/.test(pathname)) return true;
  // unlink a PC, or erase the account's alerts or activity log, or a PC's usage log
  return method === "DELETE" && (pathname === "/api/notifications" || pathname === "/api/activity" || /^\/api\/devices\/[^/]+(\/usage)?$/.test(pathname));
}

/** Everything under /api/center. `me` is who is signed in; `account` is whose PCs they work on. */
export async function centerRoute(req: Request, env: SupabaseEnv & PushEnv, me: string, account: string): Promise<Response> {
  const { pathname } = new URL(req.url);

  if (pathname === "/api/center/invite" && req.method === "POST") {
    if (me !== account) return err(403, "ADMIN_ONLY");
    // Only approved centers invite teachers. The platform owner approves centers but is not one (owner's decision 2026-12-02).
    const ok = await db(env, `center_requests?user_id=eq.${me}&status=eq.approved&select=user_id`);
    if (!ok.ok) throw new Error(`center status failed: ${ok.status}`);
    if (!((await ok.json()) as unknown[]).length) return err(403, "NOT_APPROVED");
    // The invitation can already carry what the new member will see: all groups, or some of the administrator's own.
    const b = (await req.json().catch(() => null)) as { all_groups?: unknown; group_ids?: unknown } | null;
    const all = b?.all_groups === true, ids = b?.group_ids ?? [];
    if (!Array.isArray(ids) || ids.length > 200 || !ids.every(isUuid)) return err(400, "INVALID_REQUEST");
    const own = ids.length ? await db(env, `device_groups?id=in.(${[...new Set(ids)]})&user_id=eq.${me}&select=id`) : null;
    if (own && !own.ok) throw new Error(`groups lookup failed: ${own.status}`);
    const group_ids = own ? ((await own.json()) as { id: string }[]).map((g) => g.id) : [];
    const code = newPairingCode(), expires_at = new Date(Date.now() + INVITE_TTL_MS).toISOString();
    const res = await db(env, "center_invites", { method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ owner_id: me, code_hash: await sha256Hex(code), expires_at, all_groups: all, group_ids }) });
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

  // Test mode, platform owner only: their own account becomes a real school or company to try the flow, and back.
  // Turning it off also removes the test members and invitations, so nobody keeps seeing the owner's PCs.
  if (pathname === "/api/center/test-mode" && req.method === "POST") {
    const owner = await db(env, `app_admins?user_id=eq.${me}&select=user_id`);
    if (!owner.ok) throw new Error(`owner lookup failed: ${owner.status}`);
    if (!((await owner.json()) as unknown[]).length || me !== account) return err(403, "NOT_OWNER");
    const kind = ((await req.json().catch(() => null)) as { kind?: unknown } | null)?.kind ?? null;
    if (kind !== null && kind !== "center" && kind !== "company") return err(400, "INVALID_KIND");
    const del = await db(env, `center_requests?user_id=eq.${me}`, { method: "DELETE" });
    if (!del.ok) throw new Error(`test mode reset failed: ${del.status}`);
    if (kind === null) {
      for (const t of ["center_members", "center_invites"]) {
        const r = await db(env, `${t}?owner_id=eq.${me}`, { method: "DELETE" });
        if (!r.ok) throw new Error(`test mode cleanup failed: ${t} ${r.status}`);
      }
      return new Response(null, { status: 204 });
    }
    const name = kind === "company" ? "Empresa de prueba" : "Centro de prueba";
    const ins = await db(env, "rpc/request_org", { method: "POST", body: JSON.stringify({ p_user: me, p_name: name, p_kind: kind }) });
    if (!ins.ok) throw new Error(`test mode request failed: ${ins.status} ${await ins.text()}`);
    const ok = await db(env, `center_requests?user_id=eq.${me}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ status: "approved" }) });
    if (!ok.ok) throw new Error(`test mode approve failed: ${ok.status}`);
    return new Response(null, { status: 204 });
  }

  // Ask to be a school or a company; the platform owner is told on their phone. Until then the account works as personal.
  if (pathname === "/api/center/request" && req.method === "POST") {
    if (me !== account) return err(403, "ADMIN_ONLY");
    const b = (await req.json().catch(() => null)) as { name?: unknown; kind?: unknown } | null;
    const name = typeof b?.name === "string" ? b.name.trim() : "", kind = b?.kind ?? "center";
    if (!name || name.length > 80) return err(400, "INVALID_NAME");
    if (kind !== "center" && kind !== "company") return err(400, "INVALID_KIND");
    const res = await db(env, "rpc/request_org", { method: "POST", body: JSON.stringify({ p_user: me, p_name: name, p_kind: kind }) });
    if (!res.ok) {
      const text = await res.text();
      if (text.includes("ALREADY_CENTER")) return err(409, "ALREADY_CENTER");
      throw new Error(`request_org failed: ${res.status} ${text}`);
    }
    const what = kind === "company" ? "empresa" : "centro";
    const owners = await db(env, "app_admins?select=user_id");
    if (owners.ok) for (const o of (await owners.json()) as { user_id: string }[])
      await notify(env, o.user_id, null, `Solicitud de ${what}`, `${name} pide una cuenta de ${what}.`, o.user_id);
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
    const k = await db(env, `center_requests?user_id=eq.${d[1]}&select=kind`);
    const company = k.ok && ((await k.json()) as { kind: string }[])[0]?.kind === "company";
    await notify(env, d[1], null, b.approve ? (company ? "Empresa aprobada" : "Centro aprobado") : "Solicitud rechazada",
      b.approve ? (company ? "Ya puedes crear departamentos, vincular ordenadores e invitar responsables." : "Ya puedes crear aulas, vincular ordenadores e invitar profesores.")
        : `Tu solicitud de ${company ? "empresa" : "centro"} no se ha aceptado.`, d[1]);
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
  // The administrator chooses which classrooms a teacher sees: all of them, or a list of their own groups.
  if (m && req.method === "PATCH" && isUuid(m[1])) {
    if (me !== account) return err(403, "ADMIN_ONLY");
    const b = (await req.json().catch(() => null)) as { all_groups?: unknown; group_ids?: unknown } | null;
    const ids = b?.group_ids;
    if (typeof b?.all_groups !== "boolean" || !Array.isArray(ids) || ids.length > 200 || !ids.every(isUuid)) return err(400, "INVALID_REQUEST");
    const upd = await db(env, `center_members?member_id=eq.${m[1]}&owner_id=eq.${me}`, { method: "PATCH",
      headers: { Prefer: "return=representation" }, body: JSON.stringify({ all_groups: b.all_groups }) });
    if (!upd.ok) throw new Error(`member update failed: ${upd.status} ${await upd.text()}`);
    if (!((await upd.json()) as unknown[]).length) return err(404, "NOT_FOUND");
    // Only the administrator's own classrooms can be assigned.
    const own = ids.length ? await db(env, `device_groups?id=in.(${[...new Set(ids)]})&user_id=eq.${me}&select=id`) : null;
    if (own && !own.ok) throw new Error(`groups lookup failed: ${own.status}`);
    const valid = own ? ((await own.json()) as { id: string }[]).map((g) => g.id) : [];
    const del = await db(env, `center_member_groups?member_id=eq.${m[1]}`, { method: "DELETE" });
    if (!del.ok) throw new Error(`member groups reset failed: ${del.status}`);
    if (valid.length) {
      const ins = await db(env, "center_member_groups", { method: "POST", headers: { Prefer: "return=minimal" },
        body: JSON.stringify(valid.map((group_id) => ({ member_id: m[1], group_id }))) });
      if (!ins.ok) throw new Error(`member groups insert failed: ${ins.status} ${await ins.text()}`);
    }
    await audit(env, me, me, null, "TEACHER_ROOMS", { member_id: m[1], all_groups: b.all_groups, group_ids: valid });
    return Response.json({ member_id: m[1], all_groups: b.all_groups, group_ids: valid });
  }
  return err(404, "NOT_FOUND");
}
