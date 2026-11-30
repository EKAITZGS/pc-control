import { createRemoteJWKSet, jwtVerify } from "jose";
import { AUTH_MAX_SKEW_MS, authPayload } from "@pc-control/protocol";

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;
let jwksFor = "";

/** Verifies a Supabase access token against the project's JWKS. Returns the user id or null. */
export async function verifyUser(req: Request, supabaseUrl: string): Promise<string | null> {
  const h = req.headers.get("Authorization");
  if (!h?.startsWith("Bearer ")) return null;
  if (jwksFor !== supabaseUrl) {
    jwks = createRemoteJWKSet(new URL(`${supabaseUrl}/auth/v1/.well-known/jwks.json`));
    jwksFor = supabaseUrl;
  }
  try {
    const { payload } = await jwtVerify(h.slice(7), jwks!, { issuer: `${supabaseUrl}/auth/v1`, audience: "authenticated" });
    return typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}

export const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const importKey = (spkiB64: string) =>
  crypto.subtle.importKey("spki", fromB64(spkiB64), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);

export async function isValidPublicKey(spkiB64: unknown): Promise<boolean> {
  if (typeof spkiB64 !== "string" || spkiB64.length > 400) return false;
  try { await importKey(spkiB64); return true; } catch { return false; }
}

/** Verifies the agent handshake: ECDSA P-256/SHA-256, IEEE P1363 signature (the .NET ECDsa.SignData default). */
export async function verifyAgentSignature(
  spkiB64: string, deviceId: string, timestampMs: string, nonce: string, signatureB64: string, now = Date.now(),
): Promise<boolean> {
  if (!/^\d{13}$/.test(timestampMs) || Math.abs(now - Number(timestampMs)) > AUTH_MAX_SKEW_MS) return false;
  if (!/^[A-Za-z0-9+/=]{16,88}$/.test(nonce)) return false;
  try {
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" }, await importKey(spkiB64), fromB64(signatureB64),
      new TextEncoder().encode(authPayload(deviceId, timestampMs, nonce)),
    );
  } catch {
    return false;
  }
}

export async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 32 symbols without 0/O/1/I; 256 % 32 === 0 so `byte % 32` has no modulo bias. 8 chars = 40 bits.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function newPairingCode(): string {
  return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => ALPHABET[b % 32]).join("");
}
/** Accepts "abcd-2345" style input; returns the canonical code or null. */
export function normalizePairingCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const c = input.toUpperCase().replace(/[\s-]/g, "");
  return /^[A-HJ-NP-Z2-9]{8}$/.test(c) ? c : null;
}
