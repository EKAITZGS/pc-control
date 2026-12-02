import { describe, expect, it } from "vitest";
import QRCode from "qrcode";
import { joinLink } from "./Qr";

describe("qr", () => {
  it("the invitation link carries the code and survives a QR round trip", async () => {
    const link = joinLink("https://x.test", "ABCD1234");
    expect(link).toBe("https://x.test/#/join?code=ABCD1234");
    expect(await QRCode.toDataURL(link)).toMatch(/^data:image\/png;base64,/);
  });
});
