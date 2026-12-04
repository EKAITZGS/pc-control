// End-to-end test against a running Worker (`wrangler dev`) and a real Supabase project.
// Simulates the Windows agent (ECDSA P-256 like the .NET agent) and two users. Creates throwaway users, deletes them at the end.
// Usage: node tests/e2e/flow.mjs [apiBase]   (reads apps/api/.dev.vars and apps/api/wrangler.jsonc)
import { readFileSync } from "node:fs";
import { randomBytes, webcrypto as wc } from "node:crypto";

const API = process.argv[2] ?? "http://127.0.0.1:8787";
const vars = Object.fromEntries(readFileSync("apps/api/.dev.vars", "utf8").split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const SB = readFileSync("apps/api/wrangler.jsonc", "utf8").match(/"SUPABASE_URL":\s*"([^"]+)"/)[1];
const SECRET = vars.SUPABASE_SECRET_KEY, PUB = vars.SUPABASE_PUBLISHABLE_KEY;

let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  " + extra}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (buf) => Buffer.from(buf).toString("base64");
const json = async (r) => { try { return await r.json(); } catch { return null; } };

// ---------- users ----------
const users = [];
async function makeUser(tag) {
  const email = `e2e-${tag}-${Date.now()}@pccontrol.test`, password = randomBytes(18).toString("base64url");
  const r = await fetch(`${SB}/auth/v1/admin/users`, { method: "POST", headers: { apikey: SECRET, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, email_confirm: true }) });
  const u = await json(r); if (!r.ok) throw new Error(`create user: ${r.status} ${JSON.stringify(u)}`);
  users.push(u.id);
  const t = await json(await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST",
    headers: { apikey: PUB, "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) }));
  return { id: u.id, token: t.access_token };
}
const api = (user, path, init = {}) => fetch(`${API}${path}`, { ...init,
  headers: { "Content-Type": "application/json", ...(user ? { Authorization: `Bearer ${user.token}` } : {}), ...init.headers } });
const rest = (user, path, init = {}) => fetch(`${SB}/rest/v1/${path}`, { ...init,
  headers: { apikey: PUB, Authorization: `Bearer ${user.token}`, "Content-Type": "application/json", ...init.headers } });

// ---------- fake agent ----------
const kp = await wc.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const spki = b64(await wc.subtle.exportKey("spki", kp.publicKey));
async function handshake(deviceId) {
  const ts = String(Date.now()), nonce = b64(randomBytes(16));
  const sig = b64(await wc.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, kp.privateKey,
    new TextEncoder().encode(`PCCONTROL-AUTH-v1\n${deviceId}\n${ts}\n${nonce}`)));
  return { "X-Device-Id": deviceId, "X-Timestamp": ts, "X-Nonce": nonce, "X-Signature": sig };
}
function connect(headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket(API.replace(/^http/, "ws") + "/api/agent/connect", { headers });
    ws.onopen = () => resolve({ ws, ok: true });
    ws.onerror = () => resolve({ ws, ok: false });
  });
}
const envelope = (deviceId, type, commandId, payload = {}) => JSON.stringify({ message_id: crypto.randomUUID(), protocol_version: 1,
  device_id: deviceId, command_id: commandId, timestamp: new Date().toISOString(), type, payload });

async function waitStatus(user, id, want, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) {
    const [c] = await json(await rest(user, `commands?id=eq.${id}&select=*`)) ?? [];
    if (c && want.includes(c.status)) return c;
  }
  const [c] = await json(await rest(user, `commands?id=eq.${id}&select=*`)) ?? [];
  return c;
}

try {
  const A = await makeUser("a"), B = await makeUser("b");
  check("two test users created and signed in", !!A.token && !!B.token);

  check("API rejects requests without session", (await api(null, "/api/pairing-codes", { method: "POST" })).status === 401);

  // Pairing
  const pc = await json(await api(A, "/api/pairing-codes", { method: "POST" }));
  check("user A gets a pairing code", /^[A-Z2-9]{8}$/.test(pc?.code ?? ""), JSON.stringify(pc));
  const pairBody = { code: pc.code.slice(0, 4) + "-" + pc.code.slice(4).toLowerCase(), public_key: spki, device_name: "E2E-PC",
    os_version: "Windows 11 (simulated)", agent_version: "0.0.0-e2e" };
  const pr = await api(null, "/api/agent/pair", { method: "POST", body: JSON.stringify(pairBody) });
  const { device_id: DEV } = await json(pr);
  check("agent pairs with the code", pr.status === 201 && !!DEV);
  const again = await api(null, "/api/agent/pair", { method: "POST", body: JSON.stringify(pairBody) });
  check("pairing code is single-use", again.status === 400);

  const devsA = await json(await rest(A, "devices?select=id,name"));
  check("device appears for user A (RLS)", devsA?.some((d) => d.id === DEV), JSON.stringify(devsA));

  // Offline command must fail immediately, not queue
  const off = await json(await api(A, `/api/devices/${DEV}/commands`, { method: "POST", body: JSON.stringify({ operation: "GET_STATUS" }) }));
  check("command to offline device fails with DEVICE_OFFLINE", off?.status === "FAILED" && off?.error === "DEVICE_OFFLINE", JSON.stringify(off));

  // Connect
  const bad = await connect({ ...(await handshake(DEV)), "X-Signature": b64(randomBytes(64)) });
  check("connection with bad signature is rejected", !bad.ok);
  const h = await handshake(DEV);
  const { ws, ok } = await connect(h);
  check("agent connects with signed handshake", ok);
  const replay = await connect(h);
  check("replayed handshake (same nonce) is rejected", !replay.ok);

  const inbox = [];
  let closeCode = null;
  ws.onclose = (e) => { closeCode = e.code; };
  ws.onmessage = (e) => {
    inbox.push(e.data);
    const m = JSON.parse(e.data);
    if (m.type !== "COMMAND_REQUEST") return;
    ws.send(envelope(DEV, "COMMAND_RECEIVED", m.command_id));
    ws.send(envelope(DEV, "COMMAND_EXECUTING", m.command_id));
    const result = m.payload.operation === "SCREENSHOT"
      ? { image: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]).toString("base64"), width: 1, height: 1 }
      : { simulated: true, operation: m.payload.operation };
    ws.send(envelope(DEV, "COMMAND_COMPLETED", m.command_id, { result }));
  };

  ws.send('{"type":"HEARTBEAT"}');
  await sleep(500);
  check("heartbeat gets HEARTBEAT_ACK", inbox.includes('{"type":"HEARTBEAT_ACK"}'));

  ws.send(envelope(DEV, "METRICS_UPDATE", null, { cpu_percent: 12.5, ram_used_bytes: 4e9, ram_total_bytes: 16e9, temperature_c: null }));
  await sleep(1500);
  const [st] = await json(await rest(A, `device_status?device_id=eq.${DEV}&select=*`)) ?? [];
  check("device_status shows online + metrics, temperature null (not 0)",
    st?.online === true && st?.cpu_percent === 12.5 && st?.temperature_c === null, JSON.stringify(st));

  // Full command lifecycle
  const c1 = await json(await api(A, `/api/devices/${DEV}/commands`, { method: "POST", body: JSON.stringify({ operation: "GET_STATUS" }) }));
  check("command is SENT to connected device", c1?.status === "SENT", JSON.stringify(c1));
  const done = await waitStatus(A, c1.id, ["COMPLETED"]);
  check("command reaches COMPLETED with agent result and timestamps",
    done?.status === "COMPLETED" && done.result?.simulated === true && !!done.received_at && !!done.executing_at && !!done.finished_at,
    JSON.stringify(done));

  const noConfirm = await api(A, `/api/devices/${DEV}/commands`, { method: "POST", body: JSON.stringify({ operation: "SHUTDOWN" }) });
  check("SHUTDOWN without confirm is rejected", noConfirm.status === 400);
  check("non-whitelisted operation is rejected", (await api(A, `/api/devices/${DEV}/commands`, { method: "POST",
    body: JSON.stringify({ operation: "RUN_POWERSHELL" }) })).status === 400);

  const key = { "Idempotency-Key": `e2e-${Date.now()}` };
  const i1 = await json(await api(A, `/api/devices/${DEV}/commands`, { method: "POST", headers: key, body: JSON.stringify({ operation: "GET_METRICS" }) }));
  const i2r = await api(A, `/api/devices/${DEV}/commands`, { method: "POST", headers: key, body: JSON.stringify({ operation: "GET_METRICS" }) });
  const i2 = await json(i2r);
  check("same Idempotency-Key returns the same order (not resent)", i2r.status === 200 && i1?.id === i2?.id, `${i1?.id} vs ${i2?.id}`);

  // Screenshot: the JPEG stays in the Durable Object, Postgres only gets its size
  const sc = await json(await api(A, `/api/devices/${DEV}/commands`, { method: "POST", body: JSON.stringify({ operation: "SCREENSHOT" }) }));
  const scDone = await waitStatus(A, sc.id, ["COMPLETED"]);
  check("SCREENSHOT completes without storing the image in Postgres",
    scDone?.status === "COMPLETED" && scDone.result?.width === 1 && !("image" in (scDone.result ?? {})), JSON.stringify(scDone));
  const shot = await api(A, `/api/devices/${DEV}/screen`);
  const bytes = new Uint8Array(await shot.arrayBuffer());
  check("owner downloads the latest screenshot as JPEG", shot.status === 200 && shot.headers.get("content-type") === "image/jpeg"
    && bytes[0] === 0xff && bytes[1] === 0xd8, `${shot.status} ${bytes.length}`);
  check("user B cannot see A's screen", (await api(B, `/api/devices/${DEV}/screen`)).status === 404);

  check("LAUNCH_APP never accepts a path or command", (await api(A, `/api/devices/${DEV}/commands`, { method: "POST",
    body: JSON.stringify({ operation: "LAUNCH_APP", params: { id: "C:/Windows/System32/cmd.exe" } }) })).status === 400);

  // Parental control: settings → POLICY to the agent, ACTIVITY → usage, EVENT → notification
  const lockRes = await api(A, `/api/devices/${DEV}/settings`, { method: "PATCH", body: JSON.stringify({ locked: true, tracking: true, timezone: "Europe/Madrid" }) });
  check("owner locks the PC from settings", lockRes.status === 200 && (await json(lockRes))?.locked === true, String(lockRes.status));
  await sleep(800);
  const policy = inbox.map((t) => JSON.parse(t)).filter((m) => m.type === "POLICY").at(-1);
  check("agent receives POLICY lock=MANUAL", policy?.payload?.lock === true && policy.payload.reason === "MANUAL" && policy.payload.tracking === true, JSON.stringify(policy));
  check("invalid settings are rejected", (await api(A, `/api/devices/${DEV}/settings`, { method: "PATCH", body: JSON.stringify({ user_id: B.id }) })).status === 400);
  check("user B cannot change A's settings", (await api(B, `/api/devices/${DEV}/settings`, { method: "PATCH", body: JSON.stringify({ locked: false }) })).status === 404);
  ws.send(envelope(DEV, "ACTIVITY", null, { app: "Juego de prueba", exe: "juego.exe", game: true }));
  ws.send(envelope(DEV, "EVENT", null, { kind: "UNLOCK_ATTEMPT" }));
  await sleep(2000);
  const usage = await json(await api(A, `/api/devices/${DEV}/usage?days=1`));
  check("ACTIVITY is recorded as a game minute", Array.isArray(usage) && usage.some((u) => u.exe === "juego.exe" && u.game === 1 && u.minutes === 1), JSON.stringify(usage));
  const notes = await json(await rest(A, `notifications?device_id=eq.${DEV}&select=title`));
  check("unlock attempt creates a notification", Array.isArray(notes) && notes.some((n) => n.title === "Intento de desbloqueo"), JSON.stringify(notes));
  check("user B cannot see A's notifications (RLS)", (await json(await rest(B, `notifications?device_id=eq.${DEV}`)))?.length === 0);
  check("push subscribe only accepts real push services", (await api(A, "/api/push/subscribe", { method: "POST", body: JSON.stringify({ endpoint: "https://evil.example.com/x" }) })).status === 400);
  const gb = await api(A, `/api/devices/${DEV}/settings`, { method: "PATCH", body: JSON.stringify({ games_blocked: true }) });
  await sleep(800);
  const pg = inbox.map((t) => JSON.parse(t)).filter((m) => m.type === "POLICY").at(-1);
  check("blocking games sends POLICY block_games=MANUAL", gb.status === 200 && pg?.payload?.block_games === true && pg.payload.games_reason === "MANUAL", JSON.stringify(pg));
  ws.send(envelope(DEV, "EVENT", null, { kind: "GAME_BLOCKED", app: "Juego de prueba" }));
  await sleep(1500);
  const gn = await json(await rest(A, `notifications?device_id=eq.${DEV}&select=title,body`));
  check("closed game creates a notification", Array.isArray(gn) && gn.some((n) => n.title === "Juego cerrado" && n.body.includes("Juego de prueba")), JSON.stringify(gn));
  const sm = await api(A, `/api/devices/${DEV}/settings`, { method: "PATCH", body: JSON.stringify({ web_mode: "STUDY", web_allow: ["classroom.google.com", "docs.google.com"] }) });
  await sleep(800);
  const pw = inbox.map((t) => JSON.parse(t)).filter((m) => m.type === "POLICY").at(-1);
  check("study mode sends POLICY that blocks games and entertainment, nothing else", sm.status === 200 && pw?.payload?.web_mode === "BLOCK" && pw.payload.web_block.includes("roblox.com") && pw.payload.web_allow.length === 0
    && pw.payload.web_block.includes("twitch.tv"), JSON.stringify(pw));
  ws.send(envelope(DEV, "EVENT", null, { kind: "BROWSER_BLOCKED", app: "Opera" }));
  await sleep(1500);
  const bn = await json(await rest(A, `notifications?device_id=eq.${DEV}&select=title,body`));
  check("closed browser creates a notification", Array.isArray(bn) && bn.some((n) => n.title === "Navegador cerrado" && n.body.includes("Opera")), JSON.stringify(bn));
  check("websites that are not plain domains are rejected", (await api(A, `/api/devices/${DEV}/settings`, { method: "PATCH", body: JSON.stringify({ web_block: ["*"] }) })).status === 400);
  const unlockRes = await api(A, `/api/devices/${DEV}/settings`, { method: "PATCH", body: JSON.stringify({ locked: false }) });
  await sleep(800);
  const policy2 = inbox.map((t) => JSON.parse(t)).filter((m) => m.type === "POLICY").at(-1);
  check("unlocking sends POLICY lock=false", unlockRes.status === 200 && policy2?.payload?.lock === false, JSON.stringify(policy2));

  // Live screen: ticket → viewer socket → PC told to start → binary frames relayed untouched → viewer leaves → PC told to stop
  const openViewer = (t) => new Promise((resolve) => {
    const v = new WebSocket(API.replace(/^http/, "ws") + `/api/live/${DEV}?t=${t}`);
    v.binaryType = "arraybuffer"; v.onopen = () => resolve(v); v.onerror = () => resolve(null);
  });
  check("user B cannot get a live ticket for A's PC", (await api(B, `/api/devices/${DEV}/live`, { method: "POST" })).status === 404);
  const tk = await json(await api(A, `/api/devices/${DEV}/live`, { method: "POST" }));
  const viewer = await openViewer(tk?.ticket);
  await sleep(800);
  const lv = () => inbox.map((t) => JSON.parse(t)).filter((m) => m.type === "LIVE").at(-1);
  check("opening the live view tells the PC to start (restart → keyframe)", !!viewer && lv()?.payload?.on === true && lv()?.payload?.restart === true, JSON.stringify(lv()));
  const got = new Promise((resolve) => { if (!viewer) return resolve(null); viewer.onmessage = (e) => resolve(new Uint8Array(e.data)); setTimeout(() => resolve(null), 5000); });
  ws.send(new Uint8Array([1, 0, 0, 0, 1, 0x67, 0x42]));
  const frame = await got;
  check("video frames from the PC reach the viewer untouched", frame?.length === 7 && frame[0] === 1 && frame[5] === 0x67, String(frame));
  check("a live ticket works only once", !(await openViewer(tk?.ticket)));
  check("a made-up live ticket is rejected", !(await openViewer("0".repeat(32))));
  viewer?.close();
  await sleep(1500);
  check("closing the live view tells the PC to stop", lv()?.payload?.on === false, JSON.stringify(lv()));

  // Teachers per classroom: T is a teacher of A's center. Without classrooms T sees nothing; with A's classroom T sees
  // and controls that PC; T can never assign classrooms (admin only). Setup through the secret key like join_center does.
  const T = await makeUser("t");
  const svc = (path, init = {}) => fetch(`${SB}/rest/v1/${path}`, { ...init,
    headers: { apikey: SECRET, Authorization: `Bearer ${SECRET}`, "Content-Type": "application/json", Prefer: "return=representation", ...init.headers } });
  await svc("center_members", { method: "POST", body: JSON.stringify({ member_id: T.id, owner_id: A.id, name: "Profe e2e", center_name: "Centro e2e" }) });
  const [room] = await json(await svc("device_groups", { method: "POST", body: JSON.stringify({ user_id: A.id, name: "Aula e2e", settings: {} }) }));
  await svc(`devices?id=eq.${DEV}`, { method: "PATCH", body: JSON.stringify({ group_id: room.id }) });
  check("new teacher without classrooms sees no PC (RLS)", (await json(await rest(T, `devices?id=eq.${DEV}&select=id`)))?.length === 0);
  check("new teacher without classrooms cannot open the live view", (await api(T, `/api/devices/${DEV}/live`, { method: "POST" })).status === 404);
  check("new teacher without classrooms cannot send orders", (await api(T, `/api/devices/${DEV}/commands`, { method: "POST", body: JSON.stringify({ operation: "GET_STATUS" }) })).status === 404);
  check("a teacher cannot assign classrooms", (await api(T, `/api/center/members/${T.id}`, { method: "PATCH", body: JSON.stringify({ all_groups: true, group_ids: [] }) })).status === 403);
  const asg = await api(A, `/api/center/members/${T.id}`, { method: "PATCH", body: JSON.stringify({ all_groups: false, group_ids: [room.id] }) });
  check("the administrator assigns a classroom", asg.status === 200 && (await json(asg))?.group_ids?.[0] === room.id);
  check("assigned teacher sees that classroom's PC (RLS)", (await json(await rest(T, `devices?id=eq.${DEV}&select=id`)))?.length === 1);
  check("assigned teacher sees its status (RLS)", (await json(await rest(T, `device_status?device_id=eq.${DEV}&select=device_id`)))?.length === 1);
  check("assigned teacher can open the live view", (await api(T, `/api/devices/${DEV}/live`, { method: "POST" })).status === 200);
  const tc = await api(T, `/api/devices/${DEV}/commands`, { method: "POST", body: JSON.stringify({ operation: "GET_STATUS" }) });
  await sleep(1000);
  const log = await json(await rest(A, `activity_logs?device_id=eq.${DEV}&event=eq.LIVE_VIEW&select=details`));
  check("the administrator sees in the log that the teacher watched the screen", Array.isArray(log) && log.some((l) => l.details?.actor_id === T.id), JSON.stringify(log));
  const who = await json(await rest(A, `commands?device_id=eq.${DEV}&actor_id=eq.${T.id}&select=operation`));
  check("each order records which teacher sent it", tc.status === 202 && who?.length === 1, JSON.stringify(who));
  check("a teacher cannot read the activity log", (await json(await rest(T, "activity_logs?select=id")))?.length === 0);
  // A lock belongs to whoever set it: only they or the administrator undo it.
  const setLock = (who, locked) => api(who, `/api/devices/${DEV}/settings`, { method: "PATCH", body: JSON.stringify({ locked }) });
  await setLock(A, true);
  const tUnlock = await setLock(T, false);
  check("a manager cannot undo the administrator's lock", tUnlock.status === 403 && (await json(tUnlock))?.error === "LOCKED_BY_OTHER", String(tUnlock.status));
  const tLock = await setLock(T, true);
  check("a manager's lock records who set it", tLock.status === 200 && (await json(tLock))?.locked_by === T.id);
  const aUnlock = await setLock(A, false);
  check("the administrator can undo a manager's lock", aUnlock.status === 200 && (await json(aUnlock))?.locked === false);
  await svc(`devices?id=eq.${DEV}`, { method: "PATCH", body: JSON.stringify({ group_id: null }) }); // PC leaves the classroom
  check("PC outside the teacher's classrooms is hidden again", (await json(await rest(T, `devices?id=eq.${DEV}&select=id`)))?.length === 0
    && (await api(T, `/api/devices/${DEV}/live`, { method: "POST" })).status === 404);
  check("the administrator still sees the PC", (await json(await rest(A, `devices?id=eq.${DEV}&select=id`)))?.length === 1);
  await svc(`device_groups?id=eq.${room.id}`, { method: "DELETE" });

  // Isolation: user B
  const bCmd = await api(B, `/api/devices/${DEV}/commands`, { method: "POST", body: JSON.stringify({ operation: "GET_STATUS" }) });
  check("user B cannot send commands to A's device", bCmd.status === 404);
  check("user B cannot see A's devices (RLS)", (await json(await rest(B, `devices?id=eq.${DEV}`)))?.length === 0);
  check("user B cannot see A's commands (RLS)", (await json(await rest(B, `commands?device_id=eq.${DEV}`)))?.length === 0);
  check("user B cannot see A's device status (RLS)", (await json(await rest(B, `device_status?device_id=eq.${DEV}`)))?.length === 0);
  const credA = await rest(A, `device_credentials?device_id=eq.${DEV}`);
  check("even the owner cannot read device credentials", !credA.ok || (await json(credA))?.length === 0);
  check("user B cannot unlink A's device", (await api(B, `/api/devices/${DEV}`, { method: "DELETE" })).status === 404);
  const steal = await rest(A, `devices?id=eq.${DEV}`, { method: "PATCH", body: JSON.stringify({ user_id: B.id }) });
  check("owner cannot reassign device user_id (column privileges)", !steal.ok, String(steal.status));
  const rename = await rest(A, `devices?id=eq.${DEV}`, { method: "PATCH", body: JSON.stringify({ name: "Salon" }) });
  check("owner can rename the device", rename.ok, String(rename.status));

  // Revocation
  check("owner unlinks device", (await api(A, `/api/devices/${DEV}`, { method: "DELETE" })).status === 204);
  await sleep(1000);
  check("agent socket is closed with 4001 REVOKED", closeCode === 4001, String(closeCode));
  check("revoked device cannot reconnect", !(await connect(await handshake(DEV))).ok);
} catch (e) {
  fail++; console.error("ERROR", e);
} finally {
  for (const id of users) await fetch(`${SB}/auth/v1/admin/users/${id}`, { method: "DELETE", headers: { apikey: SECRET } });
  console.log(`\n${pass} passed, ${fail} failed (test users deleted: ${users.length})`);
  process.exit(fail ? 1 : 0);
}
