import { afterEach, describe, expect, it, vi } from "vitest";
import { groupRoute } from "../src/groups";
import { computePolicy, GROUP_DEFAULTS, parseSettingsPatch, type Settings } from "../src/parental";

const G = "11111111-1111-1111-1111-111111111111";
const ids = Array.from({ length: 250 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`);
const env = { SUPABASE_URL: "https://sb.test", SUPABASE_SECRET_KEY: "k" };

/** Fake PostgREST: one group, 250 PCs. Records every query. */
function fake(owned = true) {
  const calls: string[] = [], hubs: string[] = [], bodies: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = decodeURIComponent(String(url)), method = init.method ?? "GET";
    calls.push(`${method} ${u}`);
    if (init.body) bodies.push(JSON.parse(init.body as string));
    const inList = u.match(/in\.\(([^)]*)\)/)?.[1].split(",") ?? [];
    if (u.includes("/device_groups")) return Response.json(owned ? [{ id: G, name: "Aula 1", settings: GROUP_DEFAULTS }] : []);
    if (u.includes("/device_settings")) return Response.json(inList.map((device_id) => ({ device_id })));
    if (u.includes("/commands")) return Response.json((JSON.parse(init.body as string) as object[]).map((c, i) => ({ ...c, id: `c${i}` })));
    return Response.json((inList.length ? inList : ids).map((id) => ({ id })));
  });
  const hub = (id: string) => ({ fetch: async () => { hubs.push(id); if (id === ids[7]) throw new Error("boom"); return Response.json({ status: "SENT" }); } });
  const call = (path: string, body: object, method = "POST") =>
    groupRoute(new Request(`https://x/api/groups/${G}${path}`, { method, body: JSON.stringify(body) }), env, "u", hub);
  return { calls, hubs, bodies, call };
}
afterEach(() => vi.unstubAllGlobals());

describe("groups", () => {
  it("orders a whole class with 3 queries; one broken PC does not stop the rest", async () => {
    const f = fake();
    const { results } = (await (await f.call("/commands", { operation: "SHUTDOWN", confirm: true })).json()) as { results: { status: string }[] };
    expect(f.calls).toHaveLength(3);
    expect(results).toHaveLength(250);
    expect(results.filter((r) => r.status === "FAILED")).toHaveLength(1);
  });
  it("needs confirmation to shut down and only allows power operations", async () => {
    const f = fake();
    expect((await f.call("/commands", { operation: "SHUTDOWN" })).status).toBe(400);
    expect((await f.call("/commands", { operation: "CLOSE_APP", confirm: true })).status).toBe(400);
    expect(f.hubs).toHaveLength(0);
  });
  it("copies a settings change to every PC in batches, filtered by owner", async () => {
    const f = fake();
    expect(await (await f.call("/settings", { locked: true }, "PATCH")).json()).toMatchObject({ applied: 249, failed: 1 });
    expect(f.calls.filter((c) => c.includes("/device_settings"))).toHaveLength(3);
    expect(f.calls.every((c) => c.includes("user_id=eq.u"))).toBe(true);
  });
  it("a PC that joins takes the group's settings; ids are validated", async () => {
    const f = fake();
    expect(await (await f.call("/devices", { add: [ids[0], ids[1]] })).json()).toEqual({ applied: 2, failed: 0 });
    expect((await f.call("/devices", { add: ["x) or 1=1"] })).status).toBe(400);
  });
  it("a PC taken out of the group, or left by a deleted group, loses the group's rules", async () => {
    const f = fake();
    expect(await (await f.call("/devices", { remove: [ids[0]] })).json()).toEqual({ applied: 1, failed: 0 });
    expect(f.bodies.at(-1)).toMatchObject({ locked: false, locked_by: null, games_blocked: false, web_mode: null, web_block: [], study_from: null });
    expect(f.bodies.at(-1)).not.toHaveProperty("timezone");
    const d = fake();
    expect((await d.call("", {}, "DELETE")).status).toBe(204);
    expect(d.calls.filter((c) => c.startsWith("PATCH") && c.includes("/device_settings"))).toHaveLength(3); // 250 PCs, 100 per query
  });
  it("a classroom code cancels the previous one, stores only its hash and limits the uses", async () => {
    const f = fake();
    const r = await f.call("/pairing-code", { uses: 30 });
    const { code } = (await r.json()) as { code: string };
    expect(r.status).toBe(201);
    expect(code).toMatch(/^[A-Z2-9]{8}$/);
    expect(f.calls.map((c) => c.split(" ")[0])).toEqual(["GET", "PATCH", "POST"]);
    expect(f.bodies.at(-1)).toMatchObject({ group_id: G, user_id: "u", max_uses: 30 });
    expect(JSON.stringify(f.bodies)).not.toContain(code);
    for (const uses of [0, 101, 2.5, "30"]) expect((await f.call("/pairing-code", { uses })).status).toBe(400);
  });
  it("someone else's group does not exist", async () => {
    const f = fake(false);
    expect((await f.call("/commands", { operation: "SLEEP" })).status).toBe(404);
    expect(f.hubs).toHaveLength(0);
  });
  it("defaults are valid settings and keep a PC quiet; time rules make it report", () => {
    expect(parseSettingsPatch(GROUP_DEFAULTS)).toHaveProperty("patch");
    const s = { ...GROUP_DEFAULTS, device_id: "d", user_id: "u" } as unknown as Settings;
    expect(computePolicy(s, 600, 0).report).toBe(false);
    for (const on of [{ tracking: true }, { notify_night: true }, { allowed_from: "08:00", allowed_to: "15:00" },
      { study_from: "08:00", study_to: "15:00" }, { games_from: "08:00", games_to: "15:00" }])
      expect(computePolicy({ ...s, ...on }, 600, 0).report).toBe(true);
  });
});
