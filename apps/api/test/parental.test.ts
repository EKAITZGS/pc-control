import { describe, expect, it } from "vitest";
import { computePolicy, inWindow, localParts, lockPatch, parseSettingsPatch, pushWanted, STUDY_BLOCK, type Settings } from "../src/parental";

describe("lockPatch", () => {
  const BOSS = "boss", AI_LEAD = "ai-lead", SECRETARY = "secretary";
  it("whoever locks owns the lock", () => {
    expect(lockPatch({ locked: true }, null, AI_LEAD, BOSS)).toEqual({ patch: { locked: true, locked_by: AI_LEAD } });
  });
  it("only the one who locked, or the administrator, can unlock", () => {
    expect(lockPatch({ locked: false }, AI_LEAD, SECRETARY, BOSS)).toEqual({ error: "LOCKED_BY_OTHER" });
    expect(lockPatch({ locked: false }, AI_LEAD, AI_LEAD, BOSS)).toEqual({ patch: { locked: false, locked_by: null } });
    expect(lockPatch({ locked: false }, AI_LEAD, BOSS, BOSS)).toEqual({ patch: { locked: false, locked_by: null } });
  });
  it("old locks without an owner and other settings are not affected", () => {
    expect(lockPatch({ locked: false }, null, SECRETARY, BOSS)).toEqual({ patch: { locked: false, locked_by: null } });
    expect(lockPatch({ games_blocked: true }, AI_LEAD, SECRETARY, BOSS)).toEqual({ patch: { games_blocked: true } });
  });
});

const base: Settings = {
  device_id: "d", user_id: "u", timezone: "Europe/Madrid", locked: false, tracking: true, notify_game_start: false,
  notify_game_minutes: null, daily_game_limit: null, allowed_from: null, allowed_to: null, notify_night: false,
  night_from: "23:00", night_to: "07:00", notify_unlock_attempt: true, games_extra: [], games_ignored: [],
  games_blocked: false, games_from: null, games_to: null, notify_power_on: false, notify_power_off: false,
  web_mode: null, web_block: [], web_allow: [], study_from: null, study_to: null,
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
  it("closes games (not the PC) at the daily game limit, only when tracking is on", () => {
    expect(computePolicy({ ...base, daily_game_limit: 60 }, 600, 60)).toMatchObject({ lock: false, block_games: true, games_reason: "LIMIT" });
    expect(computePolicy({ ...base, daily_game_limit: 60 }, 600, 59)).toMatchObject({ block_games: false });
    expect(computePolicy({ ...base, tracking: false, daily_game_limit: 60 }, 600, 90)).toMatchObject({ block_games: false });
  });
  it("closes games outside game hours, PC stays usable", () => {
    const s = { ...base, games_from: "17:00", games_to: "20:00" };
    expect(computePolicy(s, 12 * 60, 0)).toMatchObject({ lock: false, block_games: true, games_reason: "SCHEDULE" });
    expect(computePolicy(s, 18 * 60, 0)).toMatchObject({ block_games: false, games_reason: null });
  });
  it("blocks games by hand, PC stays usable", () =>
    expect(computePolicy({ ...base, games_blocked: true }, 600, 0)).toMatchObject({ lock: false, block_games: true, games_reason: "MANUAL" }));
  it("accepts the game window and power alerts", () => {
    expect(parseSettingsPatch({ games_from: "17:00", games_to: "20:00", notify_power_on: true }))
      .toEqual({ patch: { games_from: "17:00", games_to: "20:00", notify_power_on: true } });
    expect(parseSettingsPatch({ games_from: "17:00" })).toEqual({ error: "INVALID_TIME" });
  });
  it("blocks the parent's list; study mode adds known game and entertainment sites, nothing else is blocked", () => {
    expect(computePolicy({ ...base, web_mode: "BLOCK", web_block: ["ejemplo.com"] }, 600, 0)).toMatchObject({ web_mode: "BLOCK", web_block: ["ejemplo.com"], web_allow: [] });
    const study = computePolicy({ ...base, web_mode: "STUDY", web_block: ["ejemplo.com", "roblox.com"] }, 600, 0);
    expect(study.web_mode).toBe("BLOCK");
    expect(study.web_block).toEqual(expect.arrayContaining(["ejemplo.com", "roblox.com", "youtube.com", "kick.com", "poki.com"]));
    expect(new Set(study.web_block).size).toBe(study.web_block.length);
    expect(study.web_block).not.toContain("google.com");
    expect(computePolicy(base, 600, 0)).toMatchObject({ web_mode: null });
  });
  it("blocked games also block game websites, but not the parent's list nor other sites", () => {
    for (const s of [{ games_blocked: true }, { games_from: "17:00", games_to: "20:00" }]) {
      const p = computePolicy({ ...base, ...s, web_block: ["ejemplo.com"] }, 12 * 60, 0);
      expect(p.web_mode).toBe("BLOCK");
      expect(p.web_block).toEqual(expect.arrayContaining(["poki.com", "roblox.com", "crazygames.com"]));
      expect(p.web_block).not.toContain("youtube.com");
      expect(p.web_block).not.toContain("ejemplo.com");
    }
    expect(computePolicy({ ...base, games_from: "17:00", games_to: "20:00" }, 18 * 60, 0).web_mode).toBe(null); // game time: open
    expect(computePolicy({ ...base, games_blocked: true, web_allow: ["minecraft.net"] }, 600, 0).web_block).not.toContain("minecraft.net");
  });
  it("allowed sites are exceptions: open even in study/work mode", () => {
    const p = computePolicy({ ...base, web_mode: "STUDY", web_allow: ["youtube.com"] }, 600, 0);
    expect(p.web_block).not.toContain("youtube.com");
    expect(p.web_block).toContain("twitch.tv");
  });
  it("study mode also closes games, by hand or during study hours", () => {
    expect(computePolicy({ ...base, web_mode: "STUDY" }, 600, 0)).toMatchObject({ block_games: true, games_reason: "STUDY" });
    const s = { ...base, study_from: "16:00", study_to: "19:00" };
    expect(computePolicy(s, 17 * 60, 0)).toMatchObject({ block_games: true, games_reason: "STUDY" });
    expect(computePolicy(s, 20 * 60, 0)).toMatchObject({ block_games: false, games_reason: null });
  });
  it("study hours turn study mode on only inside the window", () => {
    const s = { ...base, study_from: "16:00", study_to: "19:00" };
    expect(computePolicy(s, 17 * 60, 0).web_block).toContain("roblox.com");
    expect(computePolicy(s, 17 * 60, 0).web_mode).toBe("BLOCK");
    expect(computePolicy(s, 20 * 60, 0)).toMatchObject({ web_mode: null });
    expect(parseSettingsPatch({ study_from: "16:00" })).toEqual({ error: "INVALID_TIME" });
    expect(parseSettingsPatch({ study_from: "16:00", study_to: "19:00" })).toEqual({ patch: { study_from: "16:00", study_to: "19:00" } });
  });
  it("study list entries are valid domains", () => expect(parseSettingsPatch({ web_block: STUDY_BLOCK })).toHaveProperty("patch"));
});

describe("websites", () => {
  it("accepts domains and the two modes", () =>
    expect(parseSettingsPatch({ web_mode: "BLOCK", web_block: ["twitch.tv", "kick.com", "twitch.tv"], web_allow: ["docs.google.com"] }))
      .toEqual({ patch: { web_mode: "BLOCK", web_block: ["twitch.tv", "kick.com"], web_allow: ["docs.google.com"] } }));
  it("rejects anything that is not a plain domain", () => {
    for (const bad of ["*", "https://twitch.tv", "twitch", "TWITCH.TV", "twitch.tv/x", "a b.com", "-x.com", "x..com"])
      expect(parseSettingsPatch({ web_block: [bad] }), bad).toEqual({ error: "INVALID_WEBSITE" });
    expect(parseSettingsPatch({ web_mode: "ALL" })).toEqual({ error: "INVALID_REQUEST" });
    expect(parseSettingsPatch({ web_allow: Array.from({ length: 101 }, (_, i) => `s${i}.com`) })).toEqual({ error: "INVALID_WEBSITE" });
  });
});

describe("pushWanted", () => {
  it("each device gets all, only the important or no alerts", () => {
    expect(pushWanted("all", "Juego cerrado")).toBe(true);
    expect(pushWanted("important", "Juego cerrado")).toBe(false);
    expect(pushWanted("important", "PC CONTROL desactivado")).toBe(true);
    expect(pushWanted("important", "Avisos activados")).toBe(true);
    expect(pushWanted("none", "PC CONTROL desactivado")).toBe(false);
  });
});
