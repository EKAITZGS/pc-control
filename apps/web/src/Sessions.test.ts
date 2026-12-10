import { describe, expect, it } from "vitest";
import { uaLabel } from "./Sessions";

describe("session labels", () => {
  it("tells the phone from the computer", () => {
    expect(uaLabel("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36")).toEqual({ text: "Chrome · Android", phone: true });
    expect(uaLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0")).toEqual({ text: "Edge · Windows", phone: false });
    expect(uaLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1").text).toBe("Safari · iPhone/iPad");
    expect(uaLabel(null).text).toBe("Dispositivo desconocido");
  });
});
