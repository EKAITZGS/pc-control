// Local UI review helper: a throwaway user with two simulated PCs (one online streaming metrics, one offline)
// and two automations, against a local `wrangler dev`. Writes a magic sign-in link to <linkFile>; Ctrl+C deletes everything.
// Usage: node tests/e2e/demo.mjs <linkFile> [apiBase=http://127.0.0.1:8787] [appUrl=http://localhost:5173]
import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes, webcrypto as wc } from "node:crypto";

const [LINK_FILE, API = "http://127.0.0.1:8787", APP = "http://localhost:5173"] = process.argv.slice(2);
const vars = Object.fromEntries(readFileSync("apps/api/.dev.vars", "utf8").split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const SB = readFileSync("apps/api/wrangler.jsonc", "utf8").match(/"SUPABASE_URL":\s*"([^"]+)"/)[1];
const admin = { apikey: vars.SUPABASE_SECRET_KEY, "Content-Type": "application/json" };
const b64 = (buf) => Buffer.from(buf).toString("base64");

const email = `demo-${Date.now()}@pccontrol.test`, password = randomBytes(18).toString("base64url");
const u = await (await fetch(`${SB}/auth/v1/admin/users`, { method: "POST", headers: admin,
  body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { display_name: "Alejandro" } }) })).json();
const cleanup = async () => { await fetch(`${SB}/auth/v1/admin/users/${u.id}`, { method: "DELETE", headers: admin }); console.log("demo user deleted"); process.exit(0); };
process.on("SIGINT", cleanup); process.on("SIGTERM", cleanup);

const { access_token } = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST",
  headers: { apikey: vars.SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) })).json();
const H = { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" };

async function pair(name) {
  const kp = await wc.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const { code } = await (await fetch(`${API}/api/pairing-codes`, { method: "POST", headers: H })).json();
  const { device_id } = await (await fetch(`${API}/api/agent/pair`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, public_key: b64(await wc.subtle.exportKey("spki", kp.publicKey)), device_name: name, os_version: "Windows 11 Pro 25H2 (build 26200)" }) })).json();
  return { id: device_id, kp };
}

const casa = await pair("PC Casa"), oficina = await pair("PC Oficina");
const env = (type, commandId, payload) => JSON.stringify({ message_id: crypto.randomUUID(), protocol_version: 1, device_id: casa.id,
  command_id: commandId, timestamp: new Date().toISOString(), type, payload });
const metrics = () => ({ cpu_percent: Math.round(8 + Math.random() * 20), ram_used_bytes: 7.4e9 + Math.random() * 6e8, ram_total_bytes: 17.18e9,
  temperature_c: null, uptime_seconds: 5000, disks: [{ name: "C:\\", total_bytes: 512e9, free_bytes: 170e9 }] });

const ts = String(Date.now()), nonce = b64(randomBytes(16));
const sig = b64(await wc.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, casa.kp.privateKey, new TextEncoder().encode(`PCCONTROL-AUTH-v1\n${casa.id}\n${ts}\n${nonce}`)));
const ws = new WebSocket(API.replace(/^http/, "ws") + "/api/agent/connect", { headers: { "X-Device-Id": casa.id, "X-Timestamp": ts, "X-Nonce": nonce, "X-Signature": sig } });
ws.onopen = () => {
  ws.send(env("STATUS_UPDATE", null, { ...metrics(), system_info: { hostname: "PC-CASA", os: "Windows 11 Pro 25H2 (build 26200)", cpu_model: "AMD Ryzen 7 7800X3D 8-Core Processor", sleep_supported: true } }));
  setInterval(() => ws.send(env("METRICS_UPDATE", null, metrics())), 20_000);
  setInterval(() => ws.send('{"type":"HEARTBEAT"}'), 30_000);
};
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.type !== "COMMAND_REQUEST") return;
  console.log("command received (simulated, not executed):", m.payload.operation);
  ws.send(env("COMMAND_RECEIVED", m.command_id, {})); ws.send(env("COMMAND_EXECUTING", m.command_id, {}));
  ws.send(env("COMMAND_COMPLETED", m.command_id, { result: { simulated: true } }));
};

const tz = "Europe/Madrid";
await fetch(`${API}/api/schedules`, { method: "POST", headers: H, body: JSON.stringify({ device_id: casa.id, operation: "SHUTDOWN", kind: "weekly", time: "23:30", days: [0, 1, 2, 3, 4, 5, 6], timezone: tz }) });
const r = await (await fetch(`${API}/api/schedules`, { method: "POST", headers: H, body: JSON.stringify({ device_id: oficina.id, operation: "RESTART", kind: "weekly", time: "06:00", days: [1], timezone: tz }) })).json();
await fetch(`${API}/api/schedules/${r.id}`, { method: "PATCH", headers: H, body: JSON.stringify({ enabled: false }) });

const link = await (await fetch(`${SB}/auth/v1/admin/generate_link`, { method: "POST", headers: admin,
  body: JSON.stringify({ type: "magiclink", email, redirect_to: APP }) })).json();
// Resolve the magic link here so the browser only has to open the local app URL (with the session in its hash).
const verify = await fetch(link.action_link ?? link.properties?.action_link, { redirect: "manual" });
writeFileSync(LINK_FILE, verify.headers.get("location") ?? "");
console.log("demo ready; magic link written. Ctrl+C to delete the demo user.");
