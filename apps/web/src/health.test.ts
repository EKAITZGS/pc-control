import { describe, expect, it } from "vitest";
import { issues, uptime, type Status } from "./api";

const base: Status = {
  device_id: "d", online: true, last_seen_at: null, cpu_percent: 10, ram_used_bytes: 1, ram_total_bytes: 2,
  temperature_c: 60, gpu_temperature_c: null, uptime_seconds: 0, system_info: null,
  disks: [{ name: "C:\\", total_bytes: 100, free_bytes: 50 }],
};

describe("issues", () => {
  it("is empty for a healthy PC and when a sensor is missing", () => {
    expect(issues(base)).toEqual([]);
    expect(issues({ ...base, temperature_c: null })).toEqual([]);
  });
  it("flags hot CPU/GPU and nearly full disks", () => {
    expect(issues({ ...base, temperature_c: 91.4, gpu_temperature_c: 88, disks: [{ name: "C:\\", total_bytes: 100, free_bytes: 5 }] }))
      .toEqual(["CPU a 91 °C", "GPU a 88 °C", "C: casi lleno"]);
  });
  it("never reports problems for an offline PC (its readings are old)", () =>
    expect(issues({ ...base, online: false, temperature_c: 99 })).toEqual([]));
});

describe("uptime", () => {
  it("formats minutes, hours and days", () => {
    expect(uptime(null)).toBeNull();
    expect(uptime(125)).toBe("2 min");
    expect(uptime(2 * 3600 + 5 * 60)).toBe("2 h 5 min");
    expect(uptime(3 * 86400 + 4 * 3600)).toBe("3 d 4 h");
  });
});

describe("errText", async () => {
  const { errText } = await import("./api");
  it("never shows raw HTTP or network errors", () => {
    expect(errText("HTTP 502")).toMatch(/servidor no responde/);
    expect(errText("HTTP 404")).toMatch(/Recarga/);
    expect(errText("Failed to fetch")).toMatch(/Sin conexión/);
    expect(errText(null)).toBe("");
  });
});
