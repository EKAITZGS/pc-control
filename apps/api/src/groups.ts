import { newPairingCode, sha256Hex } from "./auth";
import { COMMAND_TTL_MS, CONFIRM_REQUIRED, isUuid, parseParams, type Operation } from "@pc-control/protocol";
import { memberSees } from "./center";
import { GROUP_DEFAULTS, lockPatch, parseSettingsPatch, RELEASED_SETTINGS } from "./parental";
import { db, type SupabaseEnv } from "./supabase";

type Hub = (deviceId: string) => { fetch(url: string, init?: RequestInit): Promise<Response> };
type Group = { id: string; name: string; settings: Record<string, unknown> };

const GROUP_OPS = ["SHUTDOWN", "RESTART", "SLEEP", "OPEN_URL"];
const MAX_IDS = 1000;
const CLASS_CODE_TTL_MS = 8 * 3_600_000; // a school day to walk round the classroom
const err = (status: number, error: string) => Response.json({ error }, { status });
const chunks = <T>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** Supabase calls count against the Worker's per-request limit, so everything here works on many PCs per query. */
async function rows<T>(env: SupabaseEnv, path: string, init: RequestInit = {}): Promise<T[]> {
  const res = await db(env, path, { ...init, headers: { Prefer: "return=representation" } });
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path.split("?")[0]} failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as T[];
}

/** Saves the settings on every listed PC (the caller has already checked they are the user's) and tells each hub. */
async function applySettings(env: SupabaseEnv, userId: string, hub: Hub, ids: string[], settings: object) {
  let applied = 0, failed = 0;
  for (const part of chunks(ids, 100)) { // 100 ids per query keeps the URL short
    const saved = await rows<{ device_id: string }>(env, `device_settings?device_id=in.(${part})&user_id=eq.${userId}&select=*,devices(name)`,
      { method: "PATCH", body: JSON.stringify({ ...settings, updated_at: new Date().toISOString() }) });
    for (const batch of chunks(saved, 50))
      await Promise.all(batch.map((row) => hub(row.device_id).fetch("https://hub/settings", { method: "POST", body: JSON.stringify(row) })
        .then((r) => { if (r.ok) applied++; else failed++; }, () => { failed++; })));
  }
  return { applied, failed };
}

const members = async (env: SupabaseEnv, userId: string, groupId: string) =>
  (await rows<{ id: string }>(env, `devices?group_id=eq.${groupId}&user_id=eq.${userId}&revoked_at=is.null&select=id`)).map((d) => d.id);

/** Everything under /api/groups. The secret key bypasses RLS, so every query filters by user_id. */
export async function groupRoute(req: Request, env: SupabaseEnv, userId: string, hub: Hub, me: string = userId): Promise<Response> {
  const { pathname } = new URL(req.url);
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const name = typeof b?.name === "string" ? b.name.trim() : "";

  if (pathname === "/api/groups" && req.method === "POST") {
    if (!name || name.length > 64) return err(400, "INVALID_NAME");
    const [g] = await rows<Group>(env, "device_groups", { method: "POST", body: JSON.stringify({ user_id: userId, name, settings: GROUP_DEFAULTS }) });
    return Response.json(g, { status: 201 });
  }

  const m = pathname.match(/^\/api\/groups\/([^/]+)(\/settings|\/devices|\/commands|\/pairing-code)?$/);
  if (!m || !isUuid(m[1])) return err(404, "NOT_FOUND");
  const mine = `device_groups?id=eq.${m[1]}&user_id=eq.${userId}`;
  const [group] = await rows<Group>(env, `${mine}&select=*`);
  if (!group) return err(404, "NOT_FOUND");
  // A teacher only touches the classrooms the center assigned to them (same rule as RLS: member_sees).
  if (!(await memberSees(env, me, userId, group.id))) return err(404, "NOT_FOUND");

  if (!m[2] && req.method === "DELETE") { // its PCs leave it and lose its rules (no classroom block left behind)
    const ids = await members(env, userId, group.id);
    await rows(env, mine, { method: "DELETE" });
    await applySettings(env, userId, hub, ids, RELEASED_SETTINGS);
    return new Response(null, { status: 204 });
  }

  if (m[2] === "/settings" && req.method === "PATCH") {
    const parsed = parseSettingsPatch(b);
    if ("error" in parsed) return err(400, parsed.error);
    // A classroom/department lock belongs to whoever set it: only they or the administrator undo it.
    const guarded = lockPatch(parsed.patch, group.settings.locked_by as string | null | undefined, me, userId);
    if ("error" in guarded) return err(403, guarded.error);
    const settings = { ...group.settings, ...guarded.patch };
    await rows(env, mine, { method: "PATCH", body: JSON.stringify({ settings }) });
    // Only what changed is copied, so a per-PC exception on another setting survives.
    const result = await applySettings(env, userId, hub, await members(env, userId, group.id), guarded.patch);
    return Response.json({ settings, ...result });
  }

  if (m[2] === "/devices" && req.method === "POST") {
    const add = b?.add ?? [], remove = b?.remove ?? [];
    if (![add, remove].every((l) => Array.isArray(l) && l.length <= MAX_IDS && l.every(isUuid))) return err(400, "INVALID_REQUEST");
    const joined: string[] = [];
    for (const part of chunks(add as string[], 100))
      joined.push(...(await rows<{ id: string }>(env, `devices?id=in.(${part})&user_id=eq.${userId}&revoked_at=is.null&select=id`,
        { method: "PATCH", body: JSON.stringify({ group_id: group.id }) })).map((d) => d.id));
    const left: string[] = [];
    for (const part of chunks(remove as string[], 100))
      left.push(...(await rows<{ id: string }>(env, `devices?id=in.(${part})&user_id=eq.${userId}&group_id=eq.${group.id}&select=id`,
        { method: "PATCH", body: JSON.stringify({ group_id: null }) })).map((d) => d.id));
    // A PC that joins takes all of the group's settings; one that leaves is set free of them.
    const a = await applySettings(env, userId, hub, joined, group.settings);
    const r = await applySettings(env, userId, hub, left, RELEASED_SETTINGS);
    return Response.json({ applied: a.applied + r.applied, failed: a.failed + r.failed });
  }

  if (m[2] === "/pairing-code" && (req.method === "POST" || req.method === "DELETE")) {
    const uses = b?.uses;
    if (req.method === "POST" && !(Number.isInteger(uses) && (uses as number) >= 1 && (uses as number) <= 100)) return err(400, "INVALID_USES");
    // One live code per group: a new one (or DELETE) cancels the previous one at once.
    await rows(env, `pairing_codes?group_id=eq.${group.id}&user_id=eq.${userId}&used_at=is.null&select=id`,
      { method: "PATCH", body: JSON.stringify({ used_at: new Date().toISOString() }) });
    if (req.method === "DELETE") return new Response(null, { status: 204 });
    const code = newPairingCode(), expires_at = new Date(Date.now() + CLASS_CODE_TTL_MS).toISOString();
    await rows(env, "pairing_codes?select=id", { method: "POST",
      body: JSON.stringify({ user_id: userId, group_id: group.id, max_uses: uses, code_hash: await sha256Hex(code), expires_at }) });
    return Response.json({ code, expires_at, uses }, { status: 201 });
  }

  if (m[2] === "/commands" && req.method === "POST") {
    const operation = b?.operation;
    if (typeof operation !== "string" || !GROUP_OPS.includes(operation)) return err(400, "INVALID_OPERATION");
    if (CONFIRM_REQUIRED.includes(operation as Operation) && b?.confirm !== true) return err(400, "CONFIRMATION_REQUIRED");
    const params = parseParams(operation as Operation, b?.params);
    if (params === undefined) return err(400, "INVALID_PARAMS");
    const ids = await members(env, userId, group.id);
    if (!ids.length) return Response.json({ results: [] });
    const expires_at = new Date(Date.now() + COMMAND_TTL_MS).toISOString();
    const orders = await rows<{ id: string; device_id: string }>(env, "commands",
      { method: "POST", body: JSON.stringify(ids.map((device_id) => ({ user_id: userId, actor_id: me, device_id, operation, expires_at, params }))) });
    const results: { id: string; device_id: string; status: string; error?: string }[] = [];
    for (const batch of chunks(orders, 50))
      await Promise.all(batch.map(async (cmd) => {
        const sent = await hub(cmd.device_id).fetch("https://hub/command", { method: "POST", body: JSON.stringify(cmd) })
          .then((r) => r.json() as Promise<{ status: string; error?: string }>)
          .catch(() => ({ status: "FAILED", error: "INTERNAL" })); // one broken PC never stops the rest of the class
        results.push({ id: cmd.id, device_id: cmd.device_id, ...sent });
      }));
    return Response.json({ results }, { status: 202 });
  }
  return err(405, "METHOD_NOT_ALLOWED");
}
