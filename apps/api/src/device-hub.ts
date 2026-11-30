import { DurableObject } from "cloudflare:workers";
import {
  AUTH_MAX_SKEW_MS, HEARTBEAT, HEARTBEAT_ACK, TRANSITIONS, commandRequest, validateAgentMessage, type Operation,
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
  }

  async fetch(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname;
    if (path === "/connect") return this.acceptAgent(req);
    if (path === "/command") return Response.json(await this.send(await req.json()));
    if (path === "/disconnect") {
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

  private async send(cmd: { id: string; device_id: string; operation: Operation; expires_at: string }) {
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
      ws.send(JSON.stringify(commandRequest(cmd.device_id, cmd.id, cmd.operation, cmd.expires_at)));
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
      if (msg.type === "COMMAND_COMPLETED") body.result = msg.payload.result ?? null;
      if (msg.type === "COMMAND_FAILED") body.error = msg.payload.error;
      await patch(this.env, `commands?id=eq.${msg.command_id}&device_id=eq.${deviceId}&status=in.(${t.from})`, body);
      return;
    }
    // STATUS_UPDATE / METRICS_UPDATE: keep only the latest snapshot in Postgres.
    const p = msg.payload;
    const snapshot: Record<string, unknown> = { online: true, last_seen_at: now, updated_at: now };
    for (const k of ["cpu_percent", "ram_used_bytes", "ram_total_bytes", "temperature_c", "uptime_seconds", "disks", "system_info"])
      if (k in p) snapshot[k] = p[k];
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
