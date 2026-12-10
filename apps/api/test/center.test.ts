import { afterEach, describe, expect, it, vi } from "vitest";
import { accountOf, adminOnly, centerRoute } from "../src/center";
import { notify } from "../src/parental";

const env = { SUPABASE_URL: "https://sb.test", SUPABASE_SECRET_KEY: "k", ALLOWED_ORIGIN: "x" };
const U = "00000000-0000-0000-0000-000000000001", T = "00000000-0000-0000-0000-000000000002";
function fake(reply: (url: string) => Response) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => { calls.push(`${init.method ?? "GET"} ${url}`); return reply(String(url)); });
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe("center", () => {
  it("only the platform owner enters an approved center as support, visibly, with every classroom", async () => {
    const C = "00000000-0000-0000-0000-000000000003";
    const enter = (me: string, account = me) => centerRoute(new Request(`https://x/api/center/support/${C}`, { method: "POST" }), env, me, account);
    fake((u) => u.includes("app_admins") ? Response.json([]) : Response.json([]));
    expect((await enter(T)).status).toBe(403);
    const calls = fake((u) => u.includes("app_admins") ? Response.json([{ user_id: U }]) : u.includes("center_requests") ? Response.json([{ center_name: "IES", kind: "center" }])
      : u.includes("center_members?owner_id") || u.includes("push_subscriptions") || u.includes("devices?") ? Response.json([]) : new Response(null, { status: 201 }));
    expect((await enter(U)).status).toBe(204);
    expect(calls.some((c) => c.startsWith("POST") && c.endsWith("/center_members"))).toBe(true);
    expect(calls.some((c) => c.startsWith("POST") && c.endsWith("/activity_logs"))).toBe(true);
    expect((await enter(U, C)).status).toBe(409); // already inside one
  });
  it("an organization can stop being one; a teacher cannot do it for them", async () => {
    const quit = (me: string, account = me) => centerRoute(new Request("https://x/api/center/quit", { method: "POST" }), env, me, account);
    fake(() => Response.json([]));
    expect((await quit(T, U)).status).toBe(403);
    const calls = fake((u) => u.includes("select=member_id") ? Response.json([{ member_id: T, center_name: "IES" }]) : Response.json([]));
    expect((await quit(U)).status).toBe(204);
    for (const t of ["center_members", "center_invites", "center_requests"]) expect(calls.some((c) => c.startsWith("DELETE") && c.includes(`/${t}?`))).toBe(true);
  });
  it("a teacher works on the center's account; a failed lookup never grants one", async () => {
    fake(() => Response.json([{ owner_id: U }]));
    expect(await accountOf(env, T)).toBe(U);
    fake(() => Response.json([]));
    expect(await accountOf(env, T)).toBe(T);
    fake(() => new Response("down", { status: 500 }));
    await expect(accountOf(env, T)).rejects.toThrow();
  });
  it("teachers cannot pair, unlink, manage groups or invite", () => {
    for (const [m, p] of [["POST", "/api/pairing-codes"], ["POST", "/api/pair-requests/claim"], ["DELETE", `/api/devices/${U}`], ["POST", "/api/groups"], ["DELETE", `/api/groups/${U}`],
      ["POST", `/api/groups/${U}/devices`], ["POST", `/api/groups/${U}/pairing-code`], ["POST", "/api/center/invite"], ["DELETE", "/api/notifications"], ["DELETE", "/api/activity"], ["DELETE", `/api/devices/${U}/usage`], ["POST", `/api/devices/${U}/invite`], ["DELETE", `/api/devices/${U}/shares/${T}`]])
      expect(adminOnly(m, p), p).toBe(true);
    for (const [m, p] of [["POST", `/api/devices/${U}/commands`], ["PATCH", `/api/devices/${U}/settings`], ["POST", `/api/groups/${U}/commands`],
      ["PATCH", `/api/groups/${U}/settings`], ["POST", "/api/schedules"], ["GET", `/api/devices/${U}/usage`], ["POST", "/api/center/join"], ["POST", "/api/shares/join"], ["DELETE", `/api/center/members/${T}`]])
      expect(adminOnly(m, p), p).toBe(false);
  });
  it("only the administrator or the teacher themselves can remove a membership", async () => {
    const calls = fake(() => Response.json([]));
    const del = (id: string, me: string) => centerRoute(new Request(`https://x/api/center/members/${id}`, { method: "DELETE" }), env, me, me);
    expect((await del(T, U)).status).toBe(404);
    expect(calls.at(-1)).toContain(`member_id=eq.${T}&owner_id=eq.${U}`);
    await del(T, T);
    expect(calls.at(-1)).toContain(`member_id=eq.${T}`);
    expect(calls.at(-1)).not.toContain("owner_id");
  });
  it("only approved centers invite; requests and decisions are validated and checked by the database", async () => {
    const call = (path: string, body?: object) => centerRoute(new Request(`https://x/api/center/${path}`, { method: "POST", body: body && JSON.stringify(body) }), env, U, U);
    fake(() => Response.json([]));
    expect((await call("invite")).status).toBe(403);
    fake((u) => u.includes("app_admins") ? Response.json([{ user_id: U }]) : Response.json([]));
    expect((await call("invite")).status).toBe(403); // the platform owner approves centers but is not one
    fake((u) => u.includes("center_requests") ? Response.json([{ user_id: U }]) : u.includes("center_invites") ? new Response(null, { status: 201 }) : Response.json([]));
    expect((await call("invite")).status).toBe(201);
    const calls = fake(() => new Response("NOT_OWNER", { status: 400 }));
    expect((await call("request", { name: "Centro", kind: "club" })).status).toBe(400); // only "center" or "company"
    expect(calls).toHaveLength(0);
    expect((await call(`requests/${T}`, { approve: true })).status).toBe(403);
  });
  it("test mode is for the platform owner only, and turning it off removes test members and invitations", async () => {
    const call = (body: object, me = U) => centerRoute(new Request("https://x/api/center/test-mode", { method: "POST", body: JSON.stringify(body) }), env, me, me);
    let calls = fake(() => Response.json([]));
    expect((await call({ kind: "company" })).status).toBe(403); // not the owner
    expect(calls.every((c) => c.startsWith("GET"))).toBe(true);
    calls = fake((u) => u.includes("app_admins") ? Response.json([{ user_id: U }]) : new Response(null, { status: 204 }));
    expect((await call({ kind: "club" })).status).toBe(400);
    expect((await call({ kind: "company" })).status).toBe(204);
    expect(calls.some((c) => c.includes("rpc/request_org"))).toBe(true);
    calls = fake((u) => u.includes("app_admins") ? Response.json([{ user_id: U }]) : new Response(null, { status: 204 }));
    expect((await call({ kind: null })).status).toBe(204);
    expect(calls.some((c) => c.startsWith("DELETE") && c.includes(`center_members?owner_id=eq.${U}`))).toBe(true);
    expect(calls.some((c) => c.startsWith("DELETE") && c.includes(`center_invites?owner_id=eq.${U}`))).toBe(true);
  });
  it("an alert is stored for the center and reaches the teachers' phones too", async () => {
    const calls = fake((u) => u.includes("center_members") ? Response.json([{ member_id: T }]) : u.includes("push_subscriptions") ? Response.json([]) : new Response(null, { status: 201 }));
    await notify(env, U, null, "t", "b");
    expect(calls.some((c) => c.includes(`push_subscriptions?user_id=in.(${U},${T})`))).toBe(true);
  });
  it("only the owner sees an approved center's PCs, read-only", async () => {
    const get = (me: string) => centerRoute(new Request(`https://x/api/center/overview/${T}`), env, me, me);
    fake(() => Response.json([]));
    expect((await get(U)).status).toBe(403); // not an owner
    fake((u) => u.includes("app_admins") ? Response.json([{ user_id: U }]) : Response.json([]));
    expect((await get(U)).status).toBe(404); // not an approved center
    const calls = fake((u) => u.includes("app_admins") ? Response.json([{ user_id: U }]) : u.includes("center_requests") ? Response.json([{ center_name: "IES" }]) : Response.json([]));
    const out = (await (await get(U)).json()) as { center: string };
    expect(out.center).toBe("IES");
    expect(calls.every((c) => c.startsWith("GET"))).toBe(true);
    expect(calls.some((c) => c.includes(`devices?user_id=eq.${T}`))).toBe(true);
  });
});
