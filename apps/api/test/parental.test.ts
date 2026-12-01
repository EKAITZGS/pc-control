import { describe, expect, it } from "vitest";
import { computePolicy, inWindow, localParts, parseSettingsPatch, type Settings } from "../src/parental";

const base: Settings = {
  device_id: "d", user_id: "u", timezone: "Europe/Madrid", locked: false, tracking: true, notify_game_start: false,
  notify_game_minutes: null, daily_game_limit: null, allowed_from: null, allowed_to: null, notify_night: false,
  night_from: "23:00", night_to: "07:00", notify_unlock_attempt: true, games_extra: [], games_ignored: [],
};

describe("parseSettingsPatch", () => {
  it("accepts valid fields and normalizes times and exe names", () => {
    expect(parseSettingsPatch({ locked: true, daily_game_limit: 120, allowed_from: "17:00:00", allowed_to: "21:00", games_extra: ["Minecraft.EXE"] }))
      .toEqual({ patch: { locked: true, daily_game_limit: 120, allowed_from: "17:00", allowed_to: "21:00", games_extra: ["minecraft.exe"] } });
  });
  it("rejects unknown keys, bad values and half a time window", () => {
    expect(parseSettingsPatch({ user_id: "x" })).toEqual({ error: "INVALID_REQUEST" });
    expect(parseSettingsPatch({ locked: "yes" })).toEqual({ error: "INVALID_REQUEST" });
    expect(parseSettingsPatch({ daily_game_limit: 5 })).toEqual({ error: "INVALID_MINUTES" });
    expect(parseSettingsPatch({ allowed_from: "17:00" })).toEqual({ error: "INVALID_TIME" });
    expect(parseSettingsPatch({ allowed_from: null, allowed_to: "21:00" })).toEqual({ error: "INVALID_TIME" });
    expect(parseSettingsPatch({ games_extra: ["C:/x/y.exe"] })).toEqual({ error: "INVALID_REQUEST" });
    expect(parseSettingsPatch({ timezone: "Mars/Base" })).toEqual({ error: "INVALID_TIMEZONE" });
    expect(parseSettingsPatch({})).toEqual({ error: "INVALID_REQUEST" });
  });
  it("clears the allowed window as a pair", () => {
    expect(parseSettingsPatch({ allowed_from: null, allowed_to: null })).toEqual({ patch: { allowed_from: null, allowed_to: null } });
  });
});

describe("time windows", () => {
  it("handles windows inside a day and across midnight", () => {
    expect(inWindow(18 * 60, "17:00", "21:00")).toBe(true);
    expect(inWindow(21 * 60, "17:00", "21:00")).toBe(false);
    expect(inWindow(23 * 60 + 30, "23:00", "07:00")).toBe(true);
    expect(inWindow(3 * 60, "23:00", "07:00")).toBe(true);
    expect(inWindow(12 * 60, "23:00", "07:00")).toBe(false);
  });
  it("uses the device's time zone for day and minute", () => {
    expect(localParts("Europe/Madrid", new Date("2026-12-01T23:30:00Z"))).toEqual({ day: "2026-12-02", minute: 30 });
    expect(localParts("Europe/Madrid", new Date("2026-07-01T12:00:00Z"))).toEqual({ day: "2026-07-01", minute: 14 * 60 }); // summer time
  });
});

describe("computePolicy", () => {
  it("manual lock wins over everything", () =>
    expect(computePolicy({ ...base, locked: true }, 600, 0)).toMatchObject({ lock: true, reason: "MANUAL" }));
  it("locks outside the allowed hours", () => {
    const s = { ...base, allowed_from: "17:00", allowed_to: "21:00" };
    expect(computePolicy(s, 16 * 60, 0)).toMatchObject({ lock: true, reason: "SCHEDULE" });
    expect(computePolicy(s, 18 * 60, 0)).toMatchObject({ lock: false, reason: null });
  });
  it("locks at the daily game limit, only when tracking is on", () => {
    expect(computePolicy({ ...base, daily_game_limit: 60 }, 600, 60)).toMatchObject({ lock: true, reason: "LIMIT" });
    expect(computePolicy({ ...base, daily_game_limit: 60 }, 600, 59)).toMatchObject({ lock: false });
    expect(computePolicy({ ...base, tracking: false, daily_game_limit: 60 }, 600, 90)).toMatchObject({ lock: false });
  });
});
