import { describe, expect, it } from "vitest";
import { requestFromLink } from "./Link";

describe("scanned link", () => {
  it("extracts the request code and ignores anything else", () => {
    expect(requestFromLink("https://x.test/#/link?r=ABCD2345")).toBe("ABCD2345");
    expect(requestFromLink("https://x.test/#/link?g=1&r=ABCD2345&z=2")).toBe("ABCD2345");
    expect(requestFromLink("https://x.test/#/join?code=ABCD2345")).toBeNull();
    expect(requestFromLink("hola")).toBeNull();
  });
});
