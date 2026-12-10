import { afterEach, describe, expect, it, vi } from "vitest";
import { guestAllowed, shareRoute } from "../src/share";

const D = "11111111-1111-1111-1111-111111111111", U = "22222222-2222-2222-2222-222222222222";
const env = { SUPABASE_URL: "https://sb.test", SUPABASE_SECRET_KEY: "k" };
afterEach(() => vi.unstubAllGlobals());

describe("shared PCs", () => {
  it("a viewer only watches; «controlar» adds orders and settings, never unlink, usage delete or schedules", () => {
    for (const [m, sub] of [["GET", "/metrics"], ["GET", "/screen"], ["GET", "/usage"], ["POST", "/watch"], ["POST", "/live"]])
      expect(guestAllowed(m!, sub, false), `${m} ${sub}`).toBe(true);
    for (const [m, sub] of [["POST", "/commands"], ["PATCH", "/settings"], ["DELETE", "/usage"], ["DELETE", undefined]])
      expect(guestAllowed(m!, sub, false), `${m} ${sub}`).toBe(false);
    expect(guestAllowed("POST", "/commands", true)).toBe(true);
    expect(guestAllowed("PATCH", "/settings", true)).toBe(true);
    expect(guestAllowed("DELETE", "/usage", true)).toBe(false);
    expect(guestAllowed("DELETE", undefined, true)).toBe(false);
  });
  it("only the PC's account invites; the code is stored hashed with its permission", async () => {
    const bodies: Record<string, unknown>[] = [];
    let owns = false;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      if (init.body) bodies.push(JSON.parse(init.body as string));
      return String(url).includes("/devices?") ? Response.json(owns ? [{ id: D }] : []) : new Response(null, { status: 201 });
    });
    const call = () => shareRoute(new Request(`https://x/api/devices/${D}/invite`, { method: "POST", body: JSON.stringify({ control: true }) }), env, U, U);
    expect((await call())!.status).toBe(404);
    owns = true;
    const res = await call();
    const { code } = (await res!.json()) as { code: string };
    expect(res!.status).toBe(201);
    const row = bodies.find((b) => "code_hash" in b)!;
    expect(row).toMatchObject({ device_id: D, can_control: true });
    expect(row.code_hash).not.toContain(code);
  });
  it("other routes are not handled here", async () => {
    expect(await shareRoute(new Request(`https://x/api/devices/${D}/commands`, { method: "POST" }), env, U, U)).toBeNull();
  });
});
