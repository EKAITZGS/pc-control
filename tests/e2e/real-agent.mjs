// PHYSICAL PC TEST: drives the real Windows agent (installed as a service) through the deployed API.
// Read-only operations only (GET_*). Power operations must be triggered by a person.
// Usage: node tests/e2e/real-agent.mjs <apiBase> <codeFile>
//   1. writes a pairing code to <codeFile>; 2. waits up to 5 min for the agent to pair and connect;
//   3. runs GET_SYSTEM_INFO, GET_METRICS, GET_STATUS; 4. unlinks the device (agent must stop); 5. deletes the temp user.
import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const [API, CODE_FILE] = process.argv.slice(2);
const vars = Object.fromEntries(readFileSync("apps/api/.dev.vars", "utf8").split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const SB = readFileSync("apps/api/wrangler.jsonc", "utf8").match(/"SUPABASE_URL":\s*"([^"]+)"/)[1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, ok, x = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : "  " + x}`); };

const email = `real-agent-${Date.now()}@pccontrol.test`, password = randomBytes(18).toString("base64url");
const u = await (await fetch(`${SB}/auth/v1/admin/users`, { method: "POST", headers: { apikey: vars.SUPABASE_SECRET_KEY, "Content-Type": "application/json" },
  body: JSON.stringify({ email, password, email_confirm: true }) })).json();
const { access_token: token } = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST",
  headers: { apikey: vars.SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) })).json();
const H = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
const rest = (p) => fetch(`${SB}/rest/v1/${p}`, { headers: { ...H, apikey: vars.SUPABASE_PUBLISHABLE_KEY } }).then((r) => r.json());

try {
  const { code } = await (await fetch(`${API}/api/pairing-codes`, { method: "POST", headers: H })).json();
  writeFileSync(CODE_FILE, code);
  console.log("pairing code written; waiting for the agent…");

  let dev;
  for (const end = Date.now() + 300_000; Date.now() < end && !dev; await sleep(2000)) {
    const [s] = await rest("device_status?select=*,devices!inner(name,os_version)&online=eq.true");
    if (s) dev = s;
  }
  check("real agent paired and connected (online)", !!dev);
  if (!dev) throw new Error("agent never came online");
  console.log(`device: ${dev.devices.name} — ${dev.devices.os_version}`);
  check("STATUS_UPDATE on connect stored real metrics", dev.cpu_percent !== null && dev.ram_total_bytes > 0, JSON.stringify(dev));

  for (const op of ["GET_SYSTEM_INFO", "GET_METRICS", "GET_STATUS"]) {
    const t0 = Date.now();
    const c = await (await fetch(`${API}/api/devices/${dev.device_id}/commands`, { method: "POST", headers: H, body: JSON.stringify({ operation: op }) })).json();
    let r;
    for (const end = Date.now() + 15_000; Date.now() < end; await sleep(300)) {
      [r] = await rest(`commands?id=eq.${c.id}&select=*`);
      if (["COMPLETED", "FAILED", "EXPIRED"].includes(r?.status)) break;
    }
    check(`${op} completed by the real agent in ${Date.now() - t0} ms`, r?.status === "COMPLETED" && !!r.received_at && !!r.executing_at, JSON.stringify(r));
    console.log(`   result: ${JSON.stringify(r?.result)}`);
  }

  const del = await fetch(`${API}/api/devices/${dev.device_id}`, { method: "DELETE", headers: H });
  check("unlink accepted", del.status === 204);
} catch (e) { fail++; console.error("ERROR", e.message); }
finally {
  await fetch(`${SB}/auth/v1/admin/users/${u.id}`, { method: "DELETE", headers: { apikey: vars.SUPABASE_SECRET_KEY } });
  console.log(`\n${pass} passed, ${fail} failed (temp user deleted)`);
  process.exit(fail ? 1 : 0);
}
