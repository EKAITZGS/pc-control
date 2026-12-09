import { describe, expect, it } from "vitest";
import { asLink } from "./OpenLink";

describe("asLink", () => {
  it("adds https:// to what people type, leaves other schemes for the server to refuse", () => {
    expect(asLink(" poki.com/es ")).toBe("https://poki.com/es");
    expect(asLink("http://a.test")).toBe("http://a.test");
    expect(asLink("file:///C:/x")).toBe("file:///C:/x");
  });
});
