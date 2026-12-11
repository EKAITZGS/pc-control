import { DurableObject } from "cloudflare:workers";
import {
  AUTH_MAX_SKEW_MS, HEARTBEAT, HEARTBEAT_ACK, TRANSITIONS, commandRequest, validateAgentMessage, type CommandParams, type Operation,
} from "@pc-control/protocol";
import { computePolicy, inWindow, localParts, notify, type PushEnv, type Settings } from "./parental";
import { db, patch } from "./supabase";

const OPEN = "status=in.(PENDING,SENT,RECEIVED,EXECUTING)";

/** One instance per device (idFromName(device_id)). Holds the agent's WebSocket via the Hibernation API. */
const DEAD_AFTER_MS = 2 * 60_000;

export class DeviceHub extends DurableObject<PushEnv> {
  constructor(ctx: DurableObjectState, env: PushEnv) {
    super(ctx, env);
    // Answered by the runtime without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(HEARTBEAT, HEARTBEAT_ACK));
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, ts INTEGER NOT NULL)");
    // Metric history lives here, not in Postgres: 1 row/min for 24 h + 1 averaged row/hour for 30 days, self-pruning.
    for (const t of ["metrics_min", "metrics_hour"])
      ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS ${t} (ts INTEGER PRIMARY KEY, n INTEGER NOT NULL DEFAULT 1,
        cpu REAL, ram REAL, temp REAL, disk REAL)`);
    // Only the latest screenshot is kept (one row), never in Postgres.
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS screen (id INTEGER PRIMARY KEY CHECK (id = 1), ts INTEGER NOT NULL, jpeg BLOB NOT NULL)");
    // Parental control: minutes per app per local day (35 days), only app/exe names.
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS usage (day TEXT NOT NULL, exe TEXT NOT NULL, app TEXT NOT NULL,
      game INTEGER NOT NULL, minutes INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, exe))`);
    // v0.3: GPU temperature. SQLite has no ADD COLUMN IF NOT EXISTS, so check the schema first.
    for (const t of ["metrics_min", "metrics_hour"])
      if (!ctx.storage.sql.exec(`SELECT 1 FROM pragma_table_info('${t}') WHERE name = 'gpu'`).toArray().length)
        ctx.storage.sql.exec(`ALTER TABLE ${t} ADD COLUMN gpu REAL`);
  }

  /** Stores one sample per minute and folds it into the hourly average. Percentages; null = not available. */
  private recordMetrics(p: Record<string, unknown>) {
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    const cpu = num(p.cpu_percent), used = num(p.ram_used_bytes), total = num(p.ram_total_bytes);
    const ram = used !== null && total ? (used / total) * 100 : null;
    const disks = Array.isArray(p.disks) ? (p.disks as { total_bytes: number; free_bytes: number }[]) : null;
    const dTotal = disks?.reduce((a, d) => a + d.total_bytes, 0) ?? 0;
    const disk = disks && dTotal ? ((dTotal - disks.reduce((a, d) => a + d.free_bytes, 0)) / dTotal) * 100 : null;
    const temp = num(p.temperature_c), gpu = num(p.gpu_temperature_c);
    const now = Date.now(), sql = this.ctx.storage.sql;
    sql.exec("INSERT OR REPLACE INTO metrics_min (ts, cpu, ram, temp, disk, gpu) VALUES (?, ?, ?, ?, ?, ?)",
      Math.floor(now / 60_000) * 60_000, cpu, ram, temp, disk, gpu);
    // Running average; avg() of NULL stays NULL so "not available" is never turned into 0.
    sql.exec(`INSERT INTO metrics_hour (ts, n, cpu, ram, temp, disk, gpu) VALUES (?, 1, ?, ?, ?, ?, ?)
      ON CONFLICT(ts) DO UPDATE SET n = n + 1,
        cpu = CASE WHEN excluded.cpu IS NULL THEN cpu ELSE (coalesce(cpu, excluded.cpu) * n + excluded.cpu) / (n + 1) END,
        ram = CASE WHEN excluded.ram IS NULL THEN ram ELSE (coalesce(ram, excluded.ram) * n + excluded.ram) / (n + 1) END,
        temp = CASE WHEN excluded.temp IS NULL THEN temp ELSE (coalesce(temp, excluded.temp) * n + excluded.temp) / (n + 1) END,
        disk = CASE WHEN excluded.disk IS NULL THEN disk ELSE (coalesce(disk, excluded.disk) * n + excluded.disk) / (n + 1) END,
        gpu = CASE WHEN excluded.gpu IS NULL THEN gpu ELSE (coalesce(gpu, excluded.gpu) * n + excluded.gpu) / (n + 1) END`,
      Math.floor(now / 3_600_000) * 3_600_000, cpu, ram, temp, disk, gpu);
    sql.exec("DELETE FROM metrics_min WHERE ts < ?", now - 86_400_000);
    sql.exec("DELETE FROM metrics_hour WHERE ts < ?", now - 30 * 86_400_000);
  }

  /** SCREENSHOT results: stores the JPEG here and leaves only its size in the order's result. */
  private keepScreenshot(result: unknown) {
    const r = result as { image?: unknown; width?: unknown; height?: unknown } | undefined;
    if (typeof r?.image !== "string") return result;
    const jpeg = Uint8Array.from(atob(r.image), (c) => c.charCodeAt(0));
    if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return { error: "NOT_JPEG" }; // only serve what is really a JPEG
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO screen (id, ts, jpeg) VALUES (1, ?, ?)", Date.now(), jpeg.buffer);
    return { width: r.width, height: r.height };
  }

  private screen() {
    const row = this.ctx.storage.sql.exec<{ ts: number; jpeg: ArrayBuffer }>("SELECT ts, jpeg FROM screen WHERE id = 1").toArray()[0];
    if (!row) return new Response(null, { status: 404 });
    return new Response(row.jpeg, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "no-store", "X-Taken-At": String(row.ts) } });
  }

  private metrics(range: string | null) {
    const now = Date.now();
    const span: Record<string, [string, number]> = {
      "15m": ["metrics_min", 15 * 60_000], "1h": ["metrics_min", 3_600_000], "6h": ["metrics_min", 6 * 3_600_000],
      "24h": ["metrics_min", 86_400_000], "7d": ["metrics_hour", 7 * 86_400_000], "30d": ["metrics_hour", 30 * 86_400_000],
    };
    const [table, ms] = span[range ?? ""] ?? span["1h"];
    const since = now - ms;
    return this.ctx.storage.sql.exec(`SELECT ts, cpu, ram, temp, disk, gpu FROM ${table} WHERE ts >= ? ORDER BY ts`, since).toArray();
  }

  async fetch(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname;
    if (path === "/connect") return this.acceptAgent(req);
    if (path === "/command") return Response.json(await this.send(await req.json()));
    if (path === "/metrics") return Response.json(this.metrics(new URL(req.url).searchParams.get("range")));
    if (path === "/screen") return this.screen();
    if (path === "/live-ticket") return this.liveTicket(new URL(req.url).searchParams.get("control") === "1");
    if (path === "/live") return this.acceptViewer(new URL(req.url).searchParams.get("t") ?? "");
    if (path === "/settings") { // the API saved new settings: cache them and tell the agent what to enforce now
      await this.ctx.storage.put("settings", await req.json());
      await this.pushPolicy();
      return new Response(null, { status: 204 });
    }
    if (path === "/watch") { // someone is looking at this PC: it sends metrics for the next 90 s, then goes quiet again
      this.agent()?.send(JSON.stringify({ type: "WATCH", protocol_version: 1, timestamp: new Date().toISOString(), payload: { seconds: 90 } }));
      return new Response(null, { status: 204 });
    }
    if (path === "/usage" && req.method === "DELETE") {
      this.ctx.storage.sql.exec("DELETE FROM usage");
      await this.pushPolicy(); // today's game minutes start again, so a daily limit may lift
      return new Response(null, { status: 204 });
    }
    if (path === "/usage") return Response.json(this.usage(Number(new URL(req.url).searchParams.get("days")) || 7));
    if (path === "/disconnect") {
      this.ctx.storage.sql.exec("DELETE FROM screen");
      for (const ws of this.ctx.getWebSockets()) ws.close(4001, "REVOKED");
      return new Response(null, { status: 204 });
    }
    return new Response("not found", { status: 404 });
  }

  /** Called by the Worker only after the handshake signature was verified. */
  private async acceptAgent(req: Request): Promise<Response> {
    const deviceId = req.headers.get("X-Device-Id")!;
    const nonce = req.headers.get("X-Nonce")!;
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM nonces WHERE ts < ?", now - 2 * AUTH_MAX_SKEW_MS);
    if (sql.exec("SELECT 1 FROM nonces WHERE nonce = ?", nonce).toArray().length)
      return new Response("replayed handshake", { status: 401 });
    sql.exec("INSERT INTO nonces (nonce, ts) VALUES (?, ?)", nonce, now);
    await this.ctx.storage.delete("policy"); // the new connection gets the policy on its first ACTIVITY
    await this.ctx.storage.delete("offlineSince");
    await this.ctx.storage.delete("stoppedByHand"); // came back in time (restart, update): no alert

    await this.ctx.storage.put("deviceId", deviceId);
    for (const old of this.ctx.getWebSockets("agent")) old.close(4000, "REPLACED"); // never two live connections

    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, ["agent"]);
    server.serializeAttachment({ deviceId, at: now });
    await this.setOnline(deviceId, true);
    const check = now + DEAD_AFTER_MS, cur = await this.ctx.storage.getAlarm();
    if (cur === null || cur > check) await this.ctx.storage.setAlarm(check);
    return new Response(null, { status: 101, webSocket: client });
  }

  private async send(cmd: { id: string; device_id: string; operation: Operation; expires_at: string; params?: CommandParams }) {
    await this.ctx.storage.put("deviceId", cmd.device_id);
    const ws = this.agent();
    const fail = async (error: string) => {
      await patch(this.env, `commands?id=eq.${cmd.id}&status=in.(PENDING,SENT)`,
        { status: "FAILED", error, finished_at: new Date().toISOString() });
      return { status: "FAILED", error };
    };
    // Offline devices never get queued orders: they fail now, not on reconnect.
    if (!ws) return fail("DEVICE_OFFLINE");
    // Mark SENT before sending, so the agent's acks can never arrive ahead of it.
    await patch(this.env, `commands?id=eq.${cmd.id}&status=eq.PENDING`, { status: "SENT", sent_at: new Date().toISOString() });
    try {
      ws.send(JSON.stringify(commandRequest(cmd.device_id, cmd.id, cmd.operation, cmd.expires_at, cmd.params ?? null)));
    } catch {
      return fail("DEVICE_OFFLINE");
    }
    const at = Date.parse(cmd.expires_at) + 1000;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
    return { status: "SENT" };
  }

  // Durable Objects interleave events while awaiting fetch(); this chain keeps an agent's messages in order
  // (otherwise COMPLETED can land before RECEIVED and the forward-only filter drops the earlier stamps).
  private inbox: Promise<void> = Promise.resolve();

  webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    if (this.ctx.getTags(ws).includes("viewer")) return this.onViewerMessage(ws, data);
    // Live video from the agent goes straight to the viewers, not through the ordered inbox.
    if (typeof data !== "string") return this.relayVideo(data);
    const next = this.inbox.then(() => this.handleMessage(ws, data)).catch((e) => console.error("agent message", e));
    this.inbox = next;
    return next;
  }

  private async handleMessage(ws: WebSocket, data: string | ArrayBuffer) {
    const { deviceId } = ws.deserializeAttachment() as { deviceId: string };
    if (typeof data !== "string") return ws.close(1003, "TEXT_ONLY");
    const v = validateAgentMessage(data, deviceId);
    if (!v.ok) return console.warn("rejected agent message", deviceId, v.error);
    await this.backOnline(deviceId);
    const { msg } = v;
    const now = new Date().toISOString();

    const t = TRANSITIONS[msg.type];
    if (t) {
      // device_id filter: a device can only touch its own orders. status filter: states only move forward.
      const body: Record<string, unknown> = { status: t.to, [t.stamp]: now };
      if (msg.type === "COMMAND_COMPLETED") body.result = this.keepScreenshot(msg.payload.result) ?? null;
      if (msg.type === "COMMAND_FAILED") body.error = msg.payload.error;
      await patch(this.env, `commands?id=eq.${msg.command_id}&device_id=eq.${deviceId}&status=in.(${t.from})`, body);
      return;
    }
    if (msg.type === "ACTIVITY") return this.onActivity(deviceId, msg.payload);
    if (msg.type === "EVENT") {
      const st = await this.settings(deviceId);
      if (!st) return;
      const name = st.devices?.name ?? "el PC";
      // Someone stopped the service with the PC on; the alarm alerts if it is still off 3 min later.
      if (msg.payload.kind === "AGENT_STOPPED") await this.ctx.storage.put("stoppedByHand", true);
      if (msg.payload.kind === "AGENT_GAP") await this.onGap(st.user_id, deviceId, name, msg.payload.minutes as number, msg.payload.down === true);
      if (msg.payload.kind === "UNLOCK_ATTEMPT" && st.notify_unlock_attempt)
        await notify(this.env, st.user_id, deviceId, "Intento de desbloqueo", `Han intentado desbloquear ${name} mientras estaba bloqueado.`);
      if (msg.payload.kind === "GAME_BLOCKED") {
        const k = `blocked:${msg.payload.app}`, prev = (await this.ctx.storage.get<number>(k)) ?? 0;
        if (Date.now() - prev > 10 * 60_000) { // the same game at most every 10 min
          await this.ctx.storage.put(k, Date.now());
          const r = await this.ctx.storage.get<string>("gamesReason");
          const why = r === "LIMIT" ? "ya ha gastado el tiempo de juego de hoy" : r === "MANUAL" ? "los juegos están bloqueados" : "está fuera del horario de juegos";
          await notify(this.env, st.user_id, deviceId, "Juego cerrado", `${name}: ha intentado jugar a ${msg.payload.app ?? "un juego"}, pero ${why}.`);
        }
      }
      if (msg.payload.kind === "BROWSER_BLOCKED") {
        const k = `blocked:${msg.payload.app}`, prev = (await this.ctx.storage.get<number>(k)) ?? 0;
        if (Date.now() - prev > 10 * 60_000) { // the same browser at most every 10 min
          await this.ctx.storage.put(k, Date.now());
          await notify(this.env, st.user_id, deviceId, "Navegador cerrado",
            `${name}: ha abierto ${msg.payload.app ?? "otro navegador"}. Con el bloqueo de webs solo se pueden usar Chrome, Edge, Brave o Firefox.`);
        }
      }
      return;
    }
    // STATUS_UPDATE = just connected. A quiet PC sends no ACTIVITY, so changes made while it was off go out now.
    if (msg.type === "STATUS_UPDATE") await this.pushPolicy();
    // Power on: the first STATUS_UPDATE after boot carries a small uptime. Once per boot.
    if (msg.type === "STATUS_UPDATE" && typeof msg.payload.uptime_seconds === "number" && msg.payload.uptime_seconds < 600) {
      const boot = Math.round((Date.now() - msg.payload.uptime_seconds * 1000) / 120_000); // 2-min buckets: same boot, same value
      if ((await this.ctx.storage.get("boot")) !== boot) {
        await this.ctx.storage.put("boot", boot);
        const st = await this.settings(deviceId);
        if (st?.notify_power_on) await notify(this.env, st.user_id, deviceId, "PC encendido", `Se ha encendido ${st.devices?.name ?? "el PC"}.`);
      }
    }
    // STATUS_UPDATE / METRICS_UPDATE: keep only the latest snapshot in Postgres.
    const p = msg.payload;
    if ("cpu_percent" in p) this.recordMetrics(p);
    const snapshot: Record<string, unknown> = { online: true, last_seen_at: now, updated_at: now };
    for (const k of ["cpu_percent", "ram_used_bytes", "ram_total_bytes", "temperature_c", "gpu_temperature_c", "uptime_seconds", "disks", "system_info"])
      if (k in p) snapshot[k] = p[k];
    // bigint columns reject fractions; the validator only checks they are finite non-negative numbers.
    for (const k of ["ram_used_bytes", "ram_total_bytes", "uptime_seconds"])
      if (typeof snapshot[k] === "number") snapshot[k] = Math.round(snapshot[k] as number);
    await patch(this.env, `device_status?device_id=eq.${deviceId}`, snapshot);
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try { ws.close(code === 1005 ? 1000 : code, "closing"); } catch { /* already closed */ }
    if (this.ctx.getTags(ws).includes("viewer")) { // last viewer gone: the PC stops capturing
      if (this.ctx.getWebSockets("viewer").every((w) => w === ws)) this.tellAgentLive(false);
      return;
    }
    const { deviceId } = ws.deserializeAttachment() as { deviceId: string };
    // A replaced socket closing must not mark the new connection offline.
    if (this.ctx.getWebSockets("agent").every((w) => w === ws)) {
      await this.setOnline(deviceId, false);
      // "Turned off" only if it stays offline 3 minutes (not a network blip or an agent update).
      await this.ctx.storage.put("offlineSince", Date.now());
      const at = Date.now() + 3 * 60_000, cur = await this.ctx.storage.getAlarm();
      if (cur === null || cur > at) await this.ctx.storage.setAlarm(at);
    }
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws, 1011);
  }

  /** Expires orders the agent never finished, then re-arms for the next open order. */
  async alarm() {
    const deviceId = await this.ctx.storage.get<string>("deviceId");
    if (!deviceId) return;
    // A PC that loses power or network never closes its socket: its heartbeats (every 30 s, answered without waking us) just stop.
    for (const ws of this.ctx.getWebSockets("agent").filter((w) => w.readyState === WebSocket.OPEN)) {
      const last = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? (ws.deserializeAttachment() as { at?: number }).at ?? 0;
      if (Date.now() - last > DEAD_AFTER_MS) await this.webSocketClose(ws, 1011);
    }
    if (this.ctx.getWebSockets("agent").some((w) => w.readyState === WebSocket.OPEN)) await this.backOnline(deviceId);
    const off = await this.ctx.storage.get<number>("offlineSince");
    if (off && !this.ctx.getWebSockets("agent").length) {
      if (Date.now() - off >= 3 * 60_000 - 1000) {
        await this.ctx.storage.delete("offlineSince");
        const st = await this.settings(deviceId);
        if (await this.ctx.storage.get("stoppedByHand")) { // always on: nobody should switch it off unnoticed
          await this.ctx.storage.delete("stoppedByHand");
          await this.ctx.storage.put("stopAlertAt", Date.now());
          if (st) await notify(this.env, st.user_id, deviceId, "PC CONTROL desactivado",
            `Han parado PC CONTROL en ${st.devices?.name ?? "el PC"} con el PC encendido. Mientras siga parado no se aplican bloqueos ni horarios.`);
        } else if (st?.notify_power_off) await notify(this.env, st.user_id, deviceId, "PC apagado", `${st.devices?.name ?? "El PC"} se ha apagado o se ha quedado sin conexión.`);
      } else await this.ctx.storage.setAlarm(off + 3 * 60_000);
    }
    const now = new Date().toISOString();
    await patch(this.env, `commands?device_id=eq.${deviceId}&${OPEN}&expires_at=lt.${now}`,
      { status: "EXPIRED", error: "TIMEOUT", finished_at: now });
    const res = await db(this.env, `commands?device_id=eq.${deviceId}&${OPEN}&select=expires_at&order=expires_at.asc&limit=1`);
    const next = res.ok ? ((await res.json()) as { expires_at: string }[])[0] : undefined;
    const offAt = (await this.ctx.storage.get<number>("offlineSince")) ? (await this.ctx.storage.get<number>("offlineSince"))! + 3 * 60_000 : null;
    const alive = this.ctx.getWebSockets("agent").some((w) => w.readyState === WebSocket.OPEN) ? Date.now() + DEAD_AFTER_MS : null;
    const at = [next ? Date.parse(next.expires_at) + 1000 : null, offAt, alive].filter((x): x is number => x !== null);
    if (at.length) await this.ctx.storage.setAlarm(Math.min(...at));
  }

  // ---------- live screen ----------

  private agent(): WebSocket | undefined { return this.ctx.getWebSockets("agent")[0]; }

  /** One-time ticket (30 s) for the owner's browser to open the viewer WebSocket. `control` lets that viewer send input. */
  private async liveTicket(control: boolean) {
    if (!this.agent()) return Response.json({ error: "DEVICE_OFFLINE" }, { status: 409 });
    const t = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    for (const [k, v] of await this.ctx.storage.list<{ exp: number }>({ prefix: "ticket:" })) if (v.exp < Date.now()) await this.ctx.storage.delete(k);
    await this.ctx.storage.put(`ticket:${t}`, { exp: Date.now() + 30_000, control });
    return Response.json({ ticket: t });
  }

  private async acceptViewer(t: string) {
    const tk = await this.ctx.storage.get<{ exp: number; control: boolean }>(`ticket:${t}`);
    await this.ctx.storage.delete(`ticket:${t}`); // one use only
    if (!tk || tk.exp < Date.now()) return new Response("bad ticket", { status: 401 });
    if (!this.agent()) return new Response("offline", { status: 409 });
    if (this.ctx.getWebSockets("viewer").length >= 3) return new Response("too many viewers", { status: 429 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, tk.control ? ["viewer", "control"] : ["viewer"]); // only a control ticket may send input
    this.tellAgentLive(true, true); // (re)start so the new viewer gets a keyframe right away
    return new Response(null, { status: 101, webSocket: client });
  }

  private lastKeepAlive = 0;
  /** Speaker sound / microphone wanted by the viewers (the last one to say). A viewer repeats its choice as its keep-alive, so a hibernation reset heals. */
  private audio = false;
  private mic = false;
  /** Viewers ping every 20 s (keeps the stream alive); a control viewer also sends input events to pass on to the agent. */
  private onViewerMessage(ws: WebSocket, data: string | ArrayBuffer) {
    let msg: { t?: string; e?: unknown; on?: unknown } = {};
    if (typeof data === "string" && data !== "ping") try { msg = JSON.parse(data); } catch { return; /* malformed */ }
    if (msg.t === "AUDIO" && typeof msg.on === "boolean" && msg.on !== this.audio) { this.audio = msg.on; this.tellAgentLive(true); return; }
    if (msg.t === "MIC" && typeof msg.on === "boolean" && msg.on !== this.mic) { this.mic = msg.on; this.tellAgentLive(true); return; }
    if (Date.now() - this.lastKeepAlive > 15_000) this.tellAgentLive(true);
    if (!msg.t || !this.ctx.getTags(ws).includes("control")) return;
    try {
      if (msg.t === "INPUT" && Array.isArray(msg.e) && msg.e.length <= 50)
        this.agent()?.send(JSON.stringify({ type: "INPUT", protocol_version: 1, timestamp: new Date().toISOString(), payload: { events: msg.e } }));
    } catch { /* ignore a malformed control message */ }
  }

  private tellAgentLive(on: boolean, restart = false) {
    this.lastKeepAlive = Date.now();
    if (!on) { this.audio = false; this.mic = false; }
    try {
      this.agent()?.send(JSON.stringify({ type: "LIVE", protocol_version: 1, timestamp: new Date().toISOString(), payload: { on, restart, audio: this.audio, mic: this.mic } }));
    } catch { /* agent just went away */ }
  }

  /** Agent binary frame = [flags (1 = keyframe, 2 = speaker PCM, 4 = mic PCM)][payload]; passed on untouched. */
  private relayVideo(data: ArrayBuffer) {
    const viewers = this.ctx.getWebSockets("viewer");
    if (!viewers.length) { if (Date.now() - this.lastKeepAlive > 5_000) this.tellAgentLive(false); return; } // nobody watching
    for (const v of viewers) try { v.send(data); } catch { /* closing */ }
  }

  // ---------- parental control ----------

  /** Settings cached here; loaded from Postgres when missing (first connection, after a deploy). */
  private async settings(deviceId: string): Promise<Settings | null> {
    let st = await this.ctx.storage.get<Settings>("settings");
    if (!st) {
      const res = await db(this.env, `device_settings?device_id=eq.${deviceId}&select=*,devices(name)`);
      st = res.ok ? ((await res.json()) as Settings[])[0] : undefined;
      if (st) await this.ctx.storage.put("settings", st);
    }
    return st ?? null;
  }

  private gameMinutes(day: string): number {
    return this.ctx.storage.sql.exec<{ m: number | null }>("SELECT sum(minutes) AS m FROM usage WHERE day = ? AND game = 1", day).toArray()[0]?.m ?? 0;
  }

  /** Sends the policy to the agent when it changed (or was never sent on this connection). */
  private async pushPolicy() {
    const deviceId = await this.ctx.storage.get<string>("deviceId");
    const st = deviceId ? await this.settings(deviceId) : null;
    const ws = this.agent();
    if (!st || !ws) return;
    const { day, minute } = localParts(st.timezone);
    const policy = computePolicy(st, minute, this.gameMinutes(day));
    const json = JSON.stringify(policy);
    if ((await this.ctx.storage.get("policy")) === json) return;
    ws.send(JSON.stringify({ type: "POLICY", protocol_version: 1, device_id: deviceId, timestamp: new Date().toISOString(), payload: policy }));
    await this.ctx.storage.put("policy", json);
    await this.ctx.storage.put("gamesReason", policy.games_reason ?? "");
    // Automatic limits are worth a notification; manual changes were made by the parent.
    if (policy.games_reason === "LIMIT")
      await this.once(day, "limit", st, "Tiempo de juego agotado", `${st.devices?.name ?? "El PC"} ha llegado a los ${st.daily_game_limit} min de juego de hoy: los juegos se cerrarán hasta mañana.`);
  }

  /** Notifies at most once per key and local day. */
  private async once(day: string, key: string, st: Settings, title: string, body: string) {
    const k = `notified:${day}:${key}`;
    if (await this.ctx.storage.get(k)) return;
    await this.ctx.storage.put(k, true);
    await notify(this.env, st.user_id, st.device_id, title, body);
  }

  /** One per minute from the agent (also its clock for schedules). Records usage, sends alerts, updates the policy. */
  private async onActivity(deviceId: string, p: Record<string, unknown>) {
    const st = await this.settings(deviceId);
    if (!st) return;
    const { day, minute } = localParts(st.timezone);
    const app = typeof p.app === "string" ? p.app : null, exe = typeof p.exe === "string" ? p.exe.toLowerCase() : null, game = p.game === true;
    const name = st.devices?.name ?? "El PC";
    if (st.tracking && app && exe) {
      const before = this.gameMinutes(day);
      this.ctx.storage.sql.exec(`INSERT INTO usage (day, exe, app, game, minutes) VALUES (?, ?, ?, ?, 1)
        ON CONFLICT (day, exe) DO UPDATE SET minutes = minutes + 1, app = excluded.app, game = excluded.game`, day, exe, app, game ? 1 : 0);
      this.ctx.storage.sql.exec("DELETE FROM usage WHERE day < ?", localParts(st.timezone, new Date(Date.now() - 35 * 86_400_000)).day);
      const after = this.gameMinutes(day);
      const last = await this.ctx.storage.get<{ exe: string; game: boolean; at: number }>("lastApp");
      if (game && st.notify_game_start && (!last || last.exe !== exe || !last.game || Date.now() - last.at > 10 * 60_000)) {
        const k = `gameStart:${exe}`, prev = (await this.ctx.storage.get<number>(k)) ?? 0;
        if (Date.now() - prev > 30 * 60_000) { // the same game at most every 30 min
          await this.ctx.storage.put(k, Date.now());
          await notify(this.env, st.user_id, deviceId, "Ha empezado a jugar", `${name}: ${app}`);
        }
      }
      if (st.notify_game_minutes && before < st.notify_game_minutes && after >= st.notify_game_minutes)
        await this.once(day, "gameMinutes", st, "Tiempo de juego", `${name} lleva ${after} min jugando hoy.`);
      await this.ctx.storage.put("lastApp", { exe, game, at: Date.now() });
    }
    if (app && st.notify_night && inWindow(minute, st.night_from, st.night_to)) {
      const hh = String(Math.floor(minute / 60)).padStart(2, "0"), mm = String(minute % 60).padStart(2, "0");
      await this.once(day, "night", st, "Uso de noche", `${name} se está usando a las ${hh}:${mm}.`);
    }
    await this.pushPolicy();
  }

  /** Rows of the last n local days that have data, newest first. */
  private usage(days: number) {
    const rows = this.ctx.storage.sql.exec("SELECT day, exe, app, game, minutes FROM usage ORDER BY day DESC, minutes DESC").toArray();
    const keep = new Set([...new Set(rows.map((r) => r.day as string))].slice(0, Math.min(Math.max(1, Math.floor(days)), 35)));
    return rows.filter((r) => keep.has(r.day as string));
  }

  /** Back after time with the PC awake (sleep and shutdowns never count): killed, disabled, or cut off from the network. */
  private async onGap(userId: string, deviceId: string, name: string, minutes: number, down: boolean) {
    const stopAt = await this.ctx.storage.get<number>("stopAlertAt");
    await this.ctx.storage.delete("stopAlertAt");
    if (stopAt && Date.now() - stopAt < (minutes + 5) * 60_000) return; // already told: "PC CONTROL desactivado"
    await notify(this.env, userId, deviceId, "Posible manipulación",
      down ? `PC CONTROL estuvo parado ${minutes} min en ${name} con el PC encendido. Puede que alguien lo cerrara o lo desactivara.`
        : `${name} estuvo ${minutes} min sin conectar con el PC encendido: sin Internet o con la conexión bloqueada.`);
  }

  /** A live agent while marked offline: a late close of the old socket (e.g. both racing during a deploy) won. Undo it. */
  private async backOnline(deviceId: string) {
    if (!(await this.ctx.storage.get("offlineSince"))) return;
    await this.ctx.storage.delete("offlineSince");
    await this.setOnline(deviceId, true);
  }

  private async setOnline(deviceId: string, online: boolean) {
    const now = new Date().toISOString();
    await patch(this.env, `device_status?device_id=eq.${deviceId}`, { online, last_seen_at: now, updated_at: now });
  }
}
