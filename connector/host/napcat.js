// The NapCat side of the host relay (#327): NapCat connects here as a reverse-WebSocket client, exactly as it
// connects to the bot today. Same rules as src/onebot.ts: a token is required, browsers are refused, the last
// authenticated connection wins, and a silent connection is cut after the liveness threshold (#95).
import { EventEmitter } from "node:events";
import { timingSafeEqual } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { CODES, LIMITS } from "../lib/protocol.js";

/**
 * NapCat's error text on a failed result. A symbol key, so JSON never carries it to the router: the text can name a
 * path or a link. Only upload_group_file reads it, to log a fixed category (media.js napcatErrorKind, #978).
 */
export const NAPCAT_TEXT = Symbol("napcat error text");

const sameSecret = (got, expected) => {
  const a = Buffer.from(got), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * Events: "event" (OneBot event, receivedAt), "connected", "disconnected", "late" ({ id, ...result }).
 * Meta events (heartbeat, lifecycle) stay here: they only prove NapCat is alive.
 */
export class NapCatSide extends EventEmitter {
  constructor({ host = "127.0.0.1", port, token, now = Date.now, log = console } = {}) {
    super();
    this.host = host;
    this.port = port;
    this.token = token || "";
    this.now = now;
    this.log = log;
    this.active = null;
    this.online = true;
    this.selfId = null;
    this.echoSeq = 0;
    /** echo → { id, resolve, timer } */
    this.pending = new Map();
    /** echo → { id, until } for results that arrive after their timeout */
    this.late = new Map();
  }

  get connected() { return !!this.active && this.active.readyState === WebSocket.OPEN; }

  get loggedIn() { return this.connected && this.online !== false; }

  start() {
    this.server = new WebSocketServer({ host: this.host, port: this.port });
    this.server.on("connection", (ws, req) => this.accept(ws, req));
    return new Promise((resolve) => this.server.on("listening", () => resolve(this.server.address().port)));
  }

  stop() {
    for (const ws of this.server?.clients ?? []) ws.terminate();
    return new Promise((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  accept(ws, req) {
    const url = new URL(req.url ?? "/", "http://x");
    const token = (url.searchParams.get("access_token") || req.headers.authorization?.replace(/^Bearer\s+/i, "") || "").trim();
    const reason = !this.token ? "no access token configured" : req.headers.origin ? "browser origin" : !sameSecret(token, this.token) ? "token mismatch" : "";
    if (reason) { this.log.warn?.(`[connector] NapCat connection refused (${reason})`); ws.close(4001, "unauthorized"); return; }
    const wasConnected = this.connected;
    this.active = ws;
    this.online = true;
    let lastInbound = this.now(), heartbeatMs = 0;
    const seen = () => { lastInbound = this.now(); };
    const timer = setInterval(() => {
      if (this.now() - lastInbound > Math.max(LIMITS.staleMs, heartbeatMs * 3)) {
        this.log.error?.("[connector] NapCat silent past the liveness threshold; dropping the connection");
        ws.terminate();
        return;
      }
      try { ws.ping(); } catch {}
    }, LIMITS.pingMs);
    timer.unref?.();
    ws.on("pong", seen);
    ws.on("message", (data) => {
      seen();
      let msg;
      try { msg = JSON.parse(String(data)); } catch { return; }
      if (!msg || typeof msg !== "object") return;
      if ("echo" in msg) return this.response(msg);
      if (ws !== this.active) return; // a replaced connection's events are ignored, as in the bot
      if (Number.isSafeInteger(msg.self_id) && msg.self_id > 0) this.selfId = msg.self_id;
      if (msg.post_type === "meta_event") {
        if (msg.meta_event_type === "heartbeat") {
          if (Number.isFinite(msg.interval)) heartbeatMs = msg.interval;
          if (msg.status && typeof msg.status.online === "boolean") this.online = msg.status.online;
        }
        return;
      }
      this.emit("event", msg, this.now());
    });
    ws.on("close", () => {
      clearInterval(timer);
      for (const [echo, p] of this.pending) {
        if (p.ws !== ws) continue;
        clearTimeout(p.timer);
        this.pending.delete(echo);
        p.resolve({ code: CODES.CONNECTION_CLOSED });
      }
      if (this.active === ws) { this.active = null; this.online = true; this.emit("disconnected"); }
    });
    if (!wasConnected) this.emit("connected");
  }

  /**
   * Calls a OneBot action. Resolves, never rejects, with the protocol's codes:
   * OK, REJECTED (NapCat answered with a failure), NOT_CONNECTED (nothing was sent), TIMEOUT and
   * CONNECTION_CLOSED (sent, outcome unknown).
   */
  call(id, action, params, timeoutMs = LIMITS.defaultActionTimeoutMs) {
    const ws = this.active;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve({ code: CODES.NOT_CONNECTED });
    const echo = `c-${++this.echoSeq}-${this.now()}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo);
        this.late.set(echo, { id, until: this.now() + LIMITS.lateResultMs });
        resolve({ code: CODES.TIMEOUT });
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(echo, { id, ws, resolve, timer });
      try { ws.send(JSON.stringify({ action, params, echo })); }
      catch { clearTimeout(timer); this.pending.delete(echo); resolve({ code: CODES.NOT_CONNECTED }); }
    });
  }

  response(msg) {
    const result = {
      code: msg.status === "ok" && (msg.retcode === undefined || msg.retcode === 0) ? CODES.OK : CODES.REJECTED,
      status: msg.status ?? null, retcode: msg.retcode ?? null, data: msg.data ?? null,
    };
    const text = msg.message || msg.wording;
    if (result.code !== CODES.OK && typeof text === "string") result[NAPCAT_TEXT] = text;
    const p = this.pending.get(msg.echo);
    if (p) { clearTimeout(p.timer); this.pending.delete(msg.echo); p.resolve(result); return; }
    const late = this.late.get(msg.echo);
    if (late && late.until >= this.now()) { this.late.delete(msg.echo); this.emit("late", { id: late.id, ...result }); }
    for (const [echo, l] of this.late) if (l.until < this.now()) this.late.delete(echo);
  }
}
