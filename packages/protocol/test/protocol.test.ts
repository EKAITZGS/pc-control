import { describe, expect, it } from "vitest";
import { validateAgentMessage, isOperation, parseParams } from "../src/index";

describe("parseParams", () => {
  it("CLOSE_APP needs a real pid", () => {
    expect(parseParams("CLOSE_APP", { pid: 1234 })).toEqual({ pid: 1234, force: false });
    expect(parseParams("CLOSE_APP", { pid: 1234, force: true })).toEqual({ pid: 1234, force: true });
    expect(parseParams("CLOSE_APP", { pid: 4 })).toBeUndefined();
    expect(parseParams("CLOSE_APP", { pid: "1234" })).toBeUndefined();
    expect(parseParams("CLOSE_APP", { pid: 1234, force: "yes" })).toBeUndefined();
    expect(parseParams("CLOSE_APP", null)).toBeUndefined();
  });
  it("OPEN_URL only takes http(s) links and a known browser", () => {
    expect(parseParams("OPEN_URL", { url: "https://poki.com/es", browser: "chrome" })).toEqual({ url: "https://poki.com/es", browser: "chrome" });
    expect(parseParams("OPEN_URL", { url: "http://a.test/x y" })).toEqual({ url: "http://a.test/x%20y", browser: "default" });
    for (const url of ["file:///C:/Windows/System32/cmd.exe", "javascript:alert(1)", "C:\\x.exe", "--headless", "https://u:p@a.test", "x".repeat(3000)])
      expect(parseParams("OPEN_URL", { url }), url).toBeUndefined();
    expect(parseParams("OPEN_URL", { url: "https://a.test", browser: "cmd" })).toBeUndefined();
    expect(parseParams("OPEN_URL", null)).toBeUndefined();
  });
  it("SHOW_MESSAGE takes plain text up to 500 characters", () => {
    expect(parseParams("SHOW_MESSAGE", { text: "  ¡Gracias, Hugo!\r\nBuen trabajo \u0007 " })).toEqual({ text: "¡Gracias, Hugo!\nBuen trabajo" });
    for (const text of ["", "   ", "x".repeat(501), 5, null]) expect(parseParams("SHOW_MESSAGE", { text }), String(text)).toBeUndefined();
    expect(parseParams("SHOW_MESSAGE", null)).toBeUndefined();
    expect(parseParams("UPDATE_AGENT", null)).toBeNull();
  });
  it("LAUNCH_APP only takes a shortcut id, never a path", () => {
    expect(parseParams("LAUNCH_APP", { id: "0123456789abcdef" })).toEqual({ id: "0123456789abcdef" });
    expect(parseParams("LAUNCH_APP", { id: "C:/Windows/System32/cmd.exe" })).toBeUndefined();
    expect(parseParams("LAUNCH_APP", { id: "0123456789ABCDEF" })).toBeUndefined();
    expect(parseParams("LAUNCH_APP", null)).toBeUndefined();
  });
  it("other operations take no params", () => {
    expect(parseParams("LIST_APPS", undefined)).toBeNull();
    expect(parseParams("SHUTDOWN", { pid: 1 })).toBeUndefined();
  });
});

const DEV = "11111111-1111-4111-8111-111111111111";
const msg = (over: Record<string, unknown> = {}) => JSON.stringify({
  message_id: crypto.randomUUID(), protocol_version: 1, device_id: DEV, command_id: crypto.randomUUID(),
  timestamp: new Date().toISOString(), type: "COMMAND_COMPLETED", payload: {}, ...over,
});

describe("validateAgentMessage", () => {
  it("accepts a valid command ack", () => expect(validateAgentMessage(msg(), DEV).ok).toBe(true));
  it("rejects messages for another device", () =>
    expect(validateAgentMessage(msg({ device_id: crypto.randomUUID() }), DEV)).toEqual({ ok: false, error: "DEVICE_MISMATCH" }));
  it("rejects stale timestamps (replay window)", () =>
    expect(validateAgentMessage(msg({ timestamp: new Date(Date.now() - 10 * 60_000).toISOString() }), DEV))
      .toEqual({ ok: false, error: "STALE_TIMESTAMP" }));
  it("rejects unknown types (no arbitrary operations)", () =>
    expect(validateAgentMessage(msg({ type: "RUN_POWERSHELL" }), DEV)).toEqual({ ok: false, error: "UNKNOWN_TYPE" }));
  it("rejects wrong protocol version", () =>
    expect(validateAgentMessage(msg({ protocol_version: 2 }), DEV)).toEqual({ ok: false, error: "UNSUPPORTED_VERSION" }));
  it("rejects bad JSON", () => expect(validateAgentMessage("{", DEV)).toEqual({ ok: false, error: "INVALID_JSON" }));
  it("requires command_id on command messages", () =>
    expect(validateAgentMessage(msg({ command_id: null }), DEV)).toEqual({ ok: false, error: "BAD_COMMAND_ID" }));
  it("accepts metrics with unavailable (null) sensors", () =>
    expect(validateAgentMessage(msg({ type: "METRICS_UPDATE", command_id: null,
      payload: { cpu_percent: 0, temperature_c: null, ram_used_bytes: 1, ram_total_bytes: 2 } }), DEV).ok).toBe(true));
  it("rejects out-of-range metrics", () =>
    expect(validateAgentMessage(msg({ type: "METRICS_UPDATE", payload: { cpu_percent: 140 } }), DEV).ok).toBe(false));
  it("checks the GPU temperature range", () => {
    expect(validateAgentMessage(msg({ type: "METRICS_UPDATE", command_id: null, payload: { gpu_temperature_c: 47.5 } }), DEV).ok).toBe(true);
    expect(validateAgentMessage(msg({ type: "METRICS_UPDATE", command_id: null, payload: { gpu_temperature_c: 900 } }), DEV).ok).toBe(false);
  });
  it("validates ACTIVITY and EVENT", () => {
    const act = (payload: object) => validateAgentMessage(msg({ type: "ACTIVITY", command_id: null, payload }), DEV).ok;
    expect(act({ app: "Steam", exe: "steam.exe", game: false })).toBe(true);
    expect(act({ app: null, exe: null, game: false })).toBe(true);
    expect(act({ app: "x".repeat(200), exe: null, game: true })).toBe(false);
    expect(act({ app: "Steam", exe: "steam.exe" })).toBe(false);
    expect(validateAgentMessage(msg({ type: "EVENT", command_id: null, payload: { kind: "UNLOCK_ATTEMPT" } }), DEV).ok).toBe(true);
    expect(validateAgentMessage(msg({ type: "EVENT", command_id: null, payload: { kind: "AGENT_STOPPED" } }), DEV).ok).toBe(true);
    expect(validateAgentMessage(msg({ type: "EVENT", command_id: null, payload: { kind: "FORMAT" } }), DEV).ok).toBe(false);
    expect(validateAgentMessage(msg({ type: "EVENT", command_id: null, payload: { kind: "GAME_BLOCKED", app: "Fortnite" } }), DEV).ok).toBe(true);
    expect(validateAgentMessage(msg({ type: "EVENT", command_id: null, payload: { kind: "GAME_BLOCKED", app: 5 } }), DEV).ok).toBe(false);
    expect(validateAgentMessage(msg({ type: "EVENT", command_id: null, payload: { kind: "BROWSER_BLOCKED", app: "Opera" } }), DEV).ok).toBe(true);
    const gap = (payload: object) => validateAgentMessage(msg({ type: "EVENT", command_id: null, payload: { kind: "AGENT_GAP", ...payload } }), DEV).ok;
    expect(gap({ minutes: 12, down: true })).toBe(true);
    expect(gap({ minutes: 12 })).toBe(false);
    expect(gap({ minutes: 1.5, down: false })).toBe(false);
  });
  it("whitelists operations", () => {
    expect(isOperation("SHUTDOWN")).toBe(true);
    expect(isOperation("FORMAT_C")).toBe(false);
  });
});
