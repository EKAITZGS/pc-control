import { isUuid } from "@pc-control/protocol";
import { newPairingCode, normalizePairingCode, sha256Hex } from "./auth";
import { db, type SupabaseEnv } from "./supabase";

const TTL_MS = 10 * 60_000;
const err = (status: number, error: string) => Response.json({ error }, { status });
const hex = (bytes: number) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Agent, no session: asks for a request code `r` to show as a QR, plus a secret to poll with. */
export async function createPairRequest(env: SupabaseEnv): Promise<Response> {
  await db(env, `pair_requests?expires_at=lt.${new Date().toISOString()}`, { method: "DELETE", headers: { Prefer: "return=minimal" } }); // keeps the table small
  const r = newPairingCode(), poll = hex(16), expires_at = new Date(Date.now() + TTL_MS).toISOString();
  const res = await db(env, "pair_requests", { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ r, poll_hash: await sha256Hex(poll), expires_at }) });
  if (!res.ok) throw new Error(`pair_request insert failed: ${res.status} ${await res.text()}`);
  return Response.json({ r, poll, expires_at }, { status: 201 });
}

/** Agent: 200 {code} once the phone claimed it (and the code is deleted), 204 still waiting, 404 expired. */
export async function pollPairRequest(env: SupabaseEnv, poll: string): Promise<Response> {
  if (!/^[0-9a-f]{32}$/.test(poll)) return err(400, "INVALID_REQUEST");
  const h = await sha256Hex(poll), now = encodeURIComponent(new Date().toISOString());
  const got = await db(env, `pair_requests?poll_hash=eq.${h}&code=not.is.null&expires_at=gt.${now}`, { method: "DELETE", headers: { Prefer: "return=representation" } });
  if (!got.ok) throw new Error(`pair_request poll failed: ${got.status} ${await got.text()}`);
  const [row] = (await got.json()) as { code: string }[];
  if (row) return Response.json({ code: row.code });
  const waiting = await db(env, `pair_requests?poll_hash=eq.${h}&expires_at=gt.${now}&select=r`);
  if (!waiting.ok) throw new Error(`pair_request status failed: ${waiting.status}`);
  return ((await waiting.json()) as unknown[]).length ? new Response(null, { status: 204 }) : err(404, "EXPIRED");
}

/** Signed-in user scanned the QR: leaves a normal one-use pairing code (optionally into one of their groups) for that PC. */
export async function claimPairRequest(env: SupabaseEnv, userId: string, body: { r?: unknown; group_id?: unknown } | null): Promise<Response> {
  const r = normalizePairingCode(body?.r);
  const group = body?.group_id ?? null;
  if (!r) return err(400, "INVALID_CODE");
  if (group !== null && !isUuid(group)) return err(400, "INVALID_REQUEST");
  if (group) {
    const own = await db(env, `device_groups?id=eq.${group}&user_id=eq.${userId}&select=id`);
    if (!own.ok || !((await own.json()) as unknown[]).length) return err(404, "NOT_FOUND");
  }
  const code = newPairingCode();
  // Atomic: only the first claim of a live request gets through.
  const won = await db(env, `pair_requests?r=eq.${r}&code=is.null&expires_at=gt.${encodeURIComponent(new Date().toISOString())}`,
    { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ code }) });
  if (!won.ok) throw new Error(`pair_request claim failed: ${won.status} ${await won.text()}`);
  if (!((await won.json()) as unknown[]).length) return err(400, "INVALID_CODE");
  const ins = await db(env, "pairing_codes", { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ user_id: userId, code_hash: await sha256Hex(code), expires_at: new Date(Date.now() + TTL_MS).toISOString(), group_id: group, max_uses: 1 }) });
  if (!ins.ok) {
    await db(env, `pair_requests?r=eq.${r}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ code: null }) }); // let it be scanned again
    throw new Error(`pairing insert failed: ${ins.status} ${await ins.text()}`);
  }
  return new Response(null, { status: 204 });
}
