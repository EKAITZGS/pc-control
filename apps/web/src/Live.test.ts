import { describe, expect, it } from "vitest";
import { pcmChunk } from "./Live";

describe("pcmChunk", () => {
  it("reads the agent's [u16 rate][PCM16 LE] audio chunk, also at an odd offset inside the frame", () => {
    const frame = new Uint8Array([2, 0xc0, 0x5d, 0x00, 0x40, 0x00, 0xc0, 0xff, 0x7f]); // flags, 24000, 16384, -16384, 32767
    const { rate, samples } = pcmChunk(frame.subarray(1));
    expect(rate).toBe(24000);
    expect([...samples]).toEqual([0.5, -0.5, 32767 / 32768]);
  });
});
