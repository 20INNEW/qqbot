// The Cloudflare side of the host relay (#327): one outbound WebSocket to the routing Durable Object.
// Sends buffered events (at most LIMITS.inFlightEvents unacknowledged), resends everything unacknowledged
// after a reconnect, executes the router's actions on NapCat after the local refusal rules, and reconnects
// with backoff. The router deduplicates, so a resend is always safe.
import { WebSocket } from "ws";
import { CODES, LIMITS, PING, PROTOCOL_VERSION, parseRouterFrame } from "../lib/protocol.js";
import { MODE } from "../lib/mode.js";
import { CAPTURE_ID, hasGroupMessageImages, lateResult, napcatParams, rewriteMediaResult, sendGroupMsgWithMedia, uploadGroupFile, withoutImageBytes } from "./media.js";

/**
 * Host-side deadlines (#1691, and the handshake half of #1312). Compression is off because permessage-deflate
 * uses the libuv thread pool: a cache open stuck in that pool then stalls every frame. Do not turn it back on.
 */
export const UPSTREAM_LIMITS = Object.freeze({
  handshakeTimeoutMs: 15_000,
  welcomeTimeoutMs: 30_000,
});

/** Only the handoff fields. annotate must not be able to replace type, seq, or event. */
function annotationFields(extra) {
  if (!extra || typeof extra !== "object") return {};
  const out = {};
  if ("groupModel" in extra) out.groupModel = extra.groupModel;
  if ("inScope" in extra) out.inScope = extra.inScope;
  if ("admin" in extra) out.admin = extra.admin;
  if (typeof extra.antiRepeat === "boolean") out.antiRepeat = extra.antiRepeat;
  if (typeof extra.fortuneMute === "boolean") out.fortuneMute = extra.fortuneMute;
  if (extra.rateLimit && typeof extra.rateLimit === "object") out.rateLimit = extra.rateLimit;
  return out;
}

export class Upstream {
  /**
   * @param {object} o
   * @param {string} o.url        wss://…/connect
   * @param {string} o.key        CONNECTOR_KEY
   * @param {string} o.env        "production" | "staging"
   * @param {import("./journal.js").Journal} o.journal
   * @param {import("./napcat.js").NapCatSide} o.napcat
   * @param {(action: string, params: object) => string | undefined} o.refuse  local refusal rules (policy.js)
   */
  constructor({ url, key, env, journal, napcat, refuse, annotate, media = null, now = Date.now, log = console, WebSocketImpl = WebSocket, random = Math.random, handshakeTimeoutMs = UPSTREAM_LIMITS.handshakeTimeoutMs, welcomeTimeoutMs = UPSTREAM_LIMITS.welcomeTimeoutMs }) {
    Object.assign(this, { url, key, env, journal, napcat, refuse, annotate, media, now, log, WebSocketImpl, random, handshakeTimeoutMs, welcomeTimeoutMs });
    this.ws = null;
    this.ready = false;
    this.lastSent = journal.ackedUpTo;
    this.attempt = 0;
    this.stopped = false;
    this.reportedDropped = 0;
    this.lastAckAt = null;
    this.mode = null;
    /** NapCat state already told to the router on this connection. A change before welcome is sent once ready. */
    this.announcedNapcat = null;
    napcat.on("connected", () => this.sendNapcat(true));
    napcat.on("disconnected", () => this.sendNapcat(false));
    // #1036: a capture's own late answer is not the router's action; nothing waits for it there.
    napcat.on("late", (r) => { if (!String(r?.id ?? "").startsWith(`${CAPTURE_ID}:`)) this.send({ type: "late-result", ...lateResult(r) }); });
    /** #1036: events whose images are being stored (seq → the event to send once they are, or undefined). */
    this.held = new Map();
  }

  /**
   * #1036: the event at `seq` waits for its images (captureEventImages, which bounds the wait itself) and then goes
   * as `pending` resolves. Events leave in sequence order, because an ack confirms everything up to its `upTo`, so
   * later events wait behind it. A failed capture sends the event as it arrived.
   */
  hold(seq, pending) {
    const slot = { done: false, event: undefined };
    this.held.set(seq, slot);
    pending.then((event) => { slot.event = event; }, () => {}).finally(() => { slot.done = true; this.pump(); });
  }

  start() { this.connect(); }

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    clearTimeout(this.welcomeTimer);
    clearInterval(this.pinger);
    try { this.ws?.close(1000, "stopping"); } catch {}
  }

  /** hello is out; give up if welcome never comes, without waiting for the 90s silence check or a close event. */
  armWelcome(ws) {
    clearTimeout(this.welcomeTimer);
    this.welcomeTimer = setTimeout(() => {
      if (this.stopped || this.ws !== ws || this.ready) return;
      this.log.error?.("[connector] no welcome before the deadline; reconnecting");
      try { ws.terminate(); } catch { /* already closed */ }
    }, this.welcomeTimeoutMs);
    this.welcomeTimer.unref?.();
  }

  connect() {
    if (this.stopped) return;
    // perMessageDeflate stays false: zlib needs a libuv thread, and a stuck cache open used to consume all of them.
    const ws = new this.WebSocketImpl(this.url, {
      headers: { authorization: `Bearer ${this.key}` },
      perMessageDeflate: false,
      handshakeTimeout: this.handshakeTimeoutMs,
    });
    this.ws = ws;
    let lastInbound = this.now();
    ws.on("open", () => {
      this.attempt = 0;
      lastInbound = this.now();
      this.reportedDropped = this.journal.dropped;
      this.announcedNapcat = this.napcat.connected;
      ws.send(JSON.stringify({
        type: "hello", version: PROTOCOL_VERSION, env: this.env, connectorId: this.journal.connectorId,
        selfId: this.napcat.selfId ?? null, napcat: this.announcedNapcat, ...(this.reportedDropped ? { dropped: this.reportedDropped } : {}),
      }));
      this.armWelcome(ws);
      this.pinger = setInterval(() => {
        if (this.now() - lastInbound > LIMITS.staleMs) { this.log.error?.("[connector] router silent past the liveness threshold; reconnecting"); ws.terminate(); return; }
        try { ws.send(PING); } catch {}
      }, LIMITS.pingMs);
      this.pinger.unref?.();
    });
    ws.on("message", (data) => {
      lastInbound = this.now();
      const text = String(data);
      if (text === '{"type":"pong"}') return;
      const f = parseRouterFrame(text);
      if (!f) return;
      if (f.type === "welcome") {
        clearTimeout(this.welcomeTimer);
        this.mode = f.mode;
        this.ready = true;
        this.journal.confirmDropped(this.reportedDropped);
        this.reportedDropped = 0;
        // NapCat may have connected in the gap between hello and welcome. That update was not sent
        // (the socket was not ready), so correct it once, before pumping events.
        if (this.napcat.connected !== this.announcedNapcat) this.sendNapcat(this.napcat.connected);
        // Everything not acknowledged goes again; the router deduplicates.
        this.lastSent = this.journal.ackedUpTo;
        this.pump();
      } else if (f.type === "ack") {
        this.journal.ack(f.upTo);
        this.lastAckAt = this.now();
        this.pump();
      } else if (f.type === "action") void this.act(f);
    });
    ws.on("close", (code) => {
      // A late close from the previous socket must not clear the timers of the one that replaced it (#1311).
      if (this.ws !== ws) return;
      clearInterval(this.pinger);
      clearTimeout(this.welcomeTimer);
      this.ready = false;
      this.ws = null;
      if (this.stopped) return;
      // 4001-4003: refused (key, hello, environment). Retrying the same will not help quickly; back off fully.
      const delay = code >= 4001 && code <= 4003 ? LIMITS.backoffMaxMs : Math.min(LIMITS.backoffMaxMs, LIMITS.backoffMinMs * 2 ** this.attempt);
      this.attempt++;
      this.retry = setTimeout(() => this.connect(), delay * (0.8 + 0.4 * this.random()));
      this.retry.unref?.();
    });
    ws.on("error", (e) => this.log.warn?.(`[connector] upstream error: ${e?.code ?? e?.message ?? e}`));
    ws.on("unexpected-response", (_req, res) => { this.log.error?.(`[connector] upstream refused the connection: HTTP ${res.statusCode}`); ws.terminate(); });
  }

  /** A new event is in the journal. */
  notify() { this.pump(); }

  pump() {
    if (!this.ready) return;
    const room = LIMITS.inFlightEvents - (this.lastSent - this.journal.ackedUpTo);
    if (room <= 0) return;
    for (const seq of this.held.keys()) if (seq <= this.journal.ackedUpTo) this.held.delete(seq);
    for (const e of this.journal.after(this.lastSent, room)) {
      const slot = this.held.get(e.seq);
      if (slot && !slot.done) return;
      const event = slot?.event ?? e.event;
      const extra = annotationFields(this.annotate?.(event));
      if (!this.send({ type: "event", seq: e.seq, receivedAt: e.receivedAt, event, ...extra })) return;
      this.lastSent = e.seq;
    }
  }

  async act(f) {
    const reason = this.refuse(f.action, f.params);
    if (reason) { this.send({ type: "result", id: f.id, code: CODES.REFUSED, error: reason }); return; }
    if (f.action === "upload_group_file") {
      // #882, #978: the bytes come from R2 and NapCat downloads them once from a 127.0.0.1 link; nothing reaches NapCat without them.
      this.send({ type: "result", id: f.id, ...(await uploadGroupFile(f, this.napcat, this.media, this.log)) });
      return;
    }
    if (f.action === "send_group_msg" && hasGroupMessageImages(f.params)) {
      this.send({ type: "result", id: f.id, ...(await sendGroupMsgWithMedia(f, this.napcat, this.media, this.log)) });
      return;
    }
    const params = this.media ? napcatParams(f.action, f.params) : f.params;
    const result = await this.napcat.call(f.id, f.action, params, f.timeoutMs);
    const out = this.media ? await rewriteMediaResult({ action: f.action, params: f.params, result, media: this.media }) : withoutImageBytes(f.action, result);
    this.send({ type: "result", id: f.id, ...out });
  }

  sendNapcat(connected) {
    if (!this.ready) return;
    this.announcedNapcat = connected;
    this.send({ type: "napcat", connected });
  }

  send(frame) {
    const ws = this.ws;
    if (!ws || ws.readyState !== this.WebSocketImpl.OPEN) return false;
    try { ws.send(JSON.stringify(frame)); return true; } catch { return false; }
  }

  status() {
    return { connected: this.ready, mode: this.mode, expectedMode: MODE, lastSent: this.lastSent, ackedUpTo: this.journal.ackedUpTo, lastAckAt: this.lastAckAt };
  }
}
