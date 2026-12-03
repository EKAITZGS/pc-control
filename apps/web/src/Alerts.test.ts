import { describe, expect, it } from "vitest";
import { byDay } from "./Alerts";

describe("alerts by day", () => {
  it("puts today first even when empty, then yesterday and older days", () => {
    const now = new Date(2026, 11, 3, 10), at = (d: number, h: number) => ({ id: d * 100 + h, device_id: null, title: "t", body: "b", created_at: new Date(2026, 11, d, h).toISOString() });
    const days = byDay([at(2, 23), at(2, 1), at(1, 12)], now);
    expect(days.map((d) => [d.label === "Hoy" || d.label === "Ayer" ? d.label : "otro", d.notes.length])).toEqual([["Hoy", 0], ["Ayer", 2], ["otro", 1]]);
    expect(byDay([at(3, 9)], now)).toHaveLength(1);
  });
});
