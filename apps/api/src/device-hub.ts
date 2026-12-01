import { DurableObject } from "cloudflare:workers";
import {
  AUTH_MAX_SKEW_MS, HEARTBEAT, HEARTBEAT_ACK, TRANSITIONS, commandRequest, validateAgentMessage, type CommandParams, type Operation,
} from "@pc-control/protocol";
import { db, patch, type SupabaseEnv } from "./supabase";

const OPEN = "status=in.(PENDING,SENT,RECEIVED,EXECUTING)";

/** One instance per device (idFromName(device_id)). Holds the agent's WebSocket via the Hibernation API. */
export class DeviceHub extends DurableObject<SupabaseEnv> {
  constructor(ctx: DurableObjectState, env: SupabaseEnv) {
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

    await this.ctx.storage.put("deviceId", deviceId);
    for (const old of this.ctx.getWebSockets()) old.close(4000, "REPLACED"); // never two live connections

    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ deviceId });
    await this.setOnline(deviceId, true);
    return new Response(null, { status: 101, webSocket: client });
  }

  private async send(cmd: { id: string; device_id: string; operation: Operation; expires_at: string; params?: CommandParams }) {
    await this.ctx.storage.put("deviceId", cmd.device_id);
    const ws = this.ctx.getWebSockets()[0];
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
    const next = this.inbox.then(() => this.handleMessage(ws, data)).catch((e) => console.error("agent message", e));
    this.inbox = next;
    return next;
  }

  private async handleMessage(ws: WebSocket, data: string | ArrayBuffer) {
    const { deviceId } = ws.deserializeAttachment() as { deviceId: string };
    if (typeof data !== "string") return ws.close(1003, "TEXT_ONLY");
    const v = validateAgentMessage(data, deviceId);
    if (!v.ok) return console.warn("rejected agent message", deviceId, v.error);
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
    const { deviceId } = ws.deserializeAttachment() as { deviceId: string };
    try { ws.close(code === 1005 ? 1000 : code, "closing"); } catch { /* already closed */ }
    // A replaced socket closing must not mark the new connection offline.
    if (this.ctx.getWebSockets().every((w) => w === ws)) await this.setOnline(deviceId, false);
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws, 1011);
  }

  /** Expires orders the agent never finished, then re-arms for the next open order. */
  async alarm() {
    const deviceId = await this.ctx.storage.get<string>("deviceId");
    if (!deviceId) return;
    const now = new Date().toISOString();
    await patch(this.env, `commands?device_id=eq.${deviceId}&${OPEN}&expires_at=lt.${now}`,
      { status: "EXPIRED", error: "TIMEOUT", finished_at: now });
    const res = await db(this.env, `commands?device_id=eq.${deviceId}&${OPEN}&select=expires_at&order=expires_at.asc&limit=1`);
    const next = res.ok ? ((await res.json()) as { expires_at: string }[])[0] : undefined;
    if (next) await this.ctx.storage.setAlarm(Date.parse(next.expires_at) + 1000);
  }

  private async setOnline(deviceId: string, online: boolean) {
    const now = new Date().toISOString();
    await patch(this.env, `device_status?device_id=eq.${deviceId}`, { online, last_seen_at: now, updated_at: now });
  }
}
