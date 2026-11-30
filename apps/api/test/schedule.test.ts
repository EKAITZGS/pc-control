import { describe, expect, it } from "vitest";
import { isTimeZone, nextWeeklyRun } from "../src/schedule";

const iso = (d: Date | null) => d?.toISOString();

describe("nextWeeklyRun", () => {
  it("later today (Madrid winter, UTC+1)", () =>
    // Mon 30 Nov 2026 21:00 local → Mon 23:30 local
    expect(iso(nextWeeklyRun("23:30", [1], "Europe/Madrid", new Date("2026-11-30T20:00:00Z")))).toBe("2026-11-30T22:30:00.000Z"));
  it("rolls to next week once today's time has passed", () =>
    expect(iso(nextWeeklyRun("23:30", [1], "Europe/Madrid", new Date("2026-11-30T23:00:00Z")))).toBe("2026-12-07T22:30:00.000Z"));
  it("summer time (UTC+2)", () =>
    expect(iso(nextWeeklyRun("08:00", [3], "Europe/Madrid", new Date("2026-07-01T00:00:00Z")))).toBe("2026-07-01T06:00:00.000Z"));
  it("keeps wall-clock time across the DST change", () =>
    // Sat 24 Oct 2026 is UTC+2, Sun 25 Oct after 03:00 is UTC+1
    expect(iso(nextWeeklyRun("22:00", [0], "Europe/Madrid", new Date("2026-10-24T12:00:00Z")))).toBe("2026-10-25T21:00:00.000Z"));
  it("picks the nearest of several days", () =>
    expect(iso(nextWeeklyRun("07:15", [1, 5], "Europe/Madrid", new Date("2026-12-01T12:00:00Z")))).toBe("2026-12-04T06:15:00.000Z"));
  it("is strictly after `from`", () =>
    expect(iso(nextWeeklyRun("23:30", [1], "Europe/Madrid", new Date("2026-11-30T22:30:00Z")))).toBe("2026-12-07T22:30:00.000Z"));
  it("rejects bad input", () => {
    expect(nextWeeklyRun("7pm", [1], "Europe/Madrid", new Date())).toBeNull();
    expect(nextWeeklyRun("10:00", [], "Europe/Madrid", new Date())).toBeNull();
  });
});

describe("isTimeZone", () => {
  it("accepts IANA zones and rejects garbage", () => {
    expect(isTimeZone("Europe/Madrid")).toBe(true);
    expect(isTimeZone("Mars/Olympus")).toBe(false);
    expect(isTimeZone(5)).toBe(false);
  });
});
