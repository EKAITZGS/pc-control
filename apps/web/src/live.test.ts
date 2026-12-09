import { describe, expect, it } from "vitest";
import { live } from "./data";
import type { Status } from "./api";

describe("live", () => {
  it("a PC silent for 3 minutes is offline even if the server still says online", () => {
    const now = Date.parse("2026-12-09T10:00:00Z");
    const s = (online: boolean, last_seen_at: string | null) => ({ device_id: "d", online, last_seen_at }) as Status;
    expect(live(s(true, "2026-12-09T09:59:00Z"), now).online).toBe(true);
    expect(live(s(true, "2026-12-09T09:56:59Z"), now).online).toBe(false);
    expect(live(s(true, null), now).online).toBe(false);
    expect(live(s(false, "2026-12-09T09:59:59Z"), now).online).toBe(false);
  });
});
