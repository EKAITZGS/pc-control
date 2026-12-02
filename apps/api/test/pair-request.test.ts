import { afterEach, describe, expect, it, vi } from "vitest";
import { claimPairRequest, createPairRequest, pollPairRequest } from "../src/pair-request";

const env = { SUPABASE_URL: "https://sb.test", SUPABASE_SECRET_KEY: "k", ALLOWED_ORIGIN: "x" };
const U = "00000000-0000-0000-0000-000000000001", G = "00000000-0000-0000-0000-0000000000a1";
function fake(reply: (method: string, url: string) => Response) {
  const calls: { method: string; url: string; body?: string }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => { const method = init.method ?? "GET"; calls.push({ method, url: String(url), body: init.body as string }); return reply(method, String(url)); });
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe("pair by QR", () => {
  it("the agent gets a request code and a secret; only the secret's hash is stored", async () => {
    const calls = fake(() => new Response(null, { status: 201 }));
    const out = (await (await createPairRequest(env)).json()) as { r: string; poll: string };
    expect(out.r).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(out.poll).toMatch(/^[0-9a-f]{32}$/);
    const stored = calls.find((c) => c.method === "POST")!.body!;
    expect(stored).not.toContain(out.poll);
    expect(stored).toContain(out.r);
  });
  it("polling: code once, then waiting / expired", async () => {
    const poll = "a".repeat(32);
    fake((m) => m === "DELETE" ? Response.json([{ code: "ABCD2345" }]) : Response.json([]));
    expect(await (await pollPairRequest(env, poll)).json()).toEqual({ code: "ABCD2345" });
    fake((m) => Response.json(m === "DELETE" ? [] : [{ r: "X" }]));
    expect((await pollPairRequest(env, poll)).status).toBe(204);
    fake(() => Response.json([]));
    expect((await pollPairRequest(env, poll)).status).toBe(404);
    expect((await pollPairRequest(env, "nope")).status).toBe(400);
  });
  it("claiming: validates, checks the group is the user's, and only the first claim wins", async () => {
    expect((await claimPairRequest(env, U, { r: "bad" })).status).toBe(400);
    expect((await claimPairRequest(env, U, { r: "ABCD2345", group_id: "x" })).status).toBe(400);
    fake((_m, u) => u.includes("device_groups") ? Response.json([]) : Response.json([]));
    expect((await claimPairRequest(env, U, { r: "ABCD2345", group_id: G })).status).toBe(404);
    const calls = fake((m, u) => u.includes("pair_requests") && m === "PATCH" ? Response.json([]) : new Response(null, { status: 201 }));
    expect((await claimPairRequest(env, U, { r: "ABCD2345" })).status).toBe(400); // already claimed or expired
    expect(calls.some((c) => c.url.includes("pairing_codes"))).toBe(false);
    const ok = fake((m, u) => u.includes("pair_requests") && m === "PATCH" ? Response.json([{ r: "ABCD2345" }]) : u.includes("device_groups") ? Response.json([{ id: G }]) : new Response(null, { status: 201 }));
    expect((await claimPairRequest(env, U, { r: "abcd-2345", group_id: G })).status).toBe(204);
    const body = JSON.parse(ok.find((c) => c.url.includes("pairing_codes"))!.body!);
    expect(body).toMatchObject({ user_id: U, group_id: G, max_uses: 1 });
  });
});
