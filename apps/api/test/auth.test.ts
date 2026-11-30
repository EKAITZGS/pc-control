import { describe, expect, it } from "vitest";
import { authPayload } from "@pc-control/protocol";
import { isValidPublicKey, newPairingCode, normalizePairingCode, verifyAgentSignature } from "../src/auth";

const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const DEV = "11111111-1111-4111-8111-111111111111";

// Same key type and signature format the .NET agent will use (ECDsa P-256, SPKI export, P1363 signature).
async function agent() {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const spki = b64(await crypto.subtle.exportKey("spki", kp.publicKey));
  const sign = async (deviceId: string, ts: string, nonce: string) => b64(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, kp.privateKey, new TextEncoder().encode(authPayload(deviceId, ts, nonce))));
  return { spki, sign };
}
const nonce = () => b64(crypto.getRandomValues(new Uint8Array(16)).buffer);

describe("agent handshake signature", () => {
  it("accepts a fresh, correctly signed handshake", async () => {
    const a = await agent(); const ts = String(Date.now()); const n = nonce();
    expect(await verifyAgentSignature(a.spki, DEV, ts, n, await a.sign(DEV, ts, n))).toBe(true);
  });
  it("rejects a signature from another device's key", async () => {
    const a = await agent(); const b = await agent(); const ts = String(Date.now()); const n = nonce();
    expect(await verifyAgentSignature(b.spki, DEV, ts, n, await a.sign(DEV, ts, n))).toBe(false);
  });
  it("rejects a signature replayed for a different device id", async () => {
    const a = await agent(); const ts = String(Date.now()); const n = nonce();
    const other = "22222222-2222-4222-8222-222222222222";
    expect(await verifyAgentSignature(a.spki, other, ts, n, await a.sign(DEV, ts, n))).toBe(false);
  });
  it("rejects timestamps outside the ±60 s window", async () => {
    const a = await agent(); const ts = String(Date.now() - 120_000); const n = nonce();
    expect(await verifyAgentSignature(a.spki, DEV, ts, n, await a.sign(DEV, ts, n))).toBe(false);
  });
  it("rejects garbage signatures without throwing", async () => {
    const a = await agent();
    expect(await verifyAgentSignature(a.spki, DEV, String(Date.now()), nonce(), "!!!")).toBe(false);
  });
  it("validates public keys", async () => {
    expect(await isValidPublicKey((await agent()).spki)).toBe(true);
    expect(await isValidPublicKey("bm90IGEga2V5")).toBe(false);
    expect(await isValidPublicKey(42)).toBe(false);
  });
});

describe("pairing codes", () => {
  it("generates 8-char codes from the unambiguous alphabet", () => {
    for (let i = 0; i < 200; i++) expect(normalizePairingCode(newPairingCode())).not.toBeNull();
  });
  it("normalizes user input", () => {
    expect(normalizePairingCode("abcd-2345")).toBe("ABCD2345");
    expect(normalizePairingCode("ABCD-0O1I")).toBeNull();
    expect(normalizePairingCode("short")).toBeNull();
  });
});
