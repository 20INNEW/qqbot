// The connector protocol (#327): frames between the host connector (next to NapCat) and
// the routing Durable Object. Shared by both sides, so it is plain JavaScript without dependencies.

export const PROTOCOL_VERSION = 1;

/** Action outcomes, one to one with the bot's callAction deliveryCode. */
export const CODES = Object.freeze({
  OK: "OK",
  REJECTED: "REJECTED",
  NOT_CONNECTED: "NOT_CONNECTED",
  REFUSED: "REFUSED",
  TIMEOUT: "TIMEOUT",
  CONNECTION_CLOSED: "CONNECTION_CLOSED",
});
/** A send with one of these outcomes provably did not reach QQ; any other non-OK outcome is unknown. */
export const PROVABLY_NOT_SENT = new Set([CODES.REJECTED, CODES.NOT_CONNECTED, CODES.REFUSED]);

export const LIMITS = Object.freeze({
  /** Events sent and not yet acknowledged. */
  inFlightEvents: 200,
  /** Actions dispatched and not yet answered, at the router. */
  inFlightActions: 50,
  /** The connector's local buffer: whichever comes first. */
  bufferEvents: 10_000,
  bufferMs: 3_600_000,
  /** One frame; images and files travel through R2, never inline. */
  frameBytes: 1024 * 1024,
  pingMs: 30_000,
  staleMs: 90_000,
  /** How long a result that arrives after its timeout is still recorded, as evidence only. */
  lateResultMs: 300_000,
  backoffMinMs: 1_000,
  backoffMaxMs: 30_000,
  defaultActionTimeoutMs: 15_000,
  maxActionTimeoutMs: 60_000,
});

/**
 * Actions that only read. Everything else counts as a send: refused in shadow mode and by staging's
 * outbound rules, and never retried after an unknown outcome. The caller's own label is not trusted.
 */
const READ_ACTIONS = new Set([
  "get_login_info", "get_status", "get_version_info", "get_group_list", "get_group_info", "get_group_member_info",
  "get_group_member_list", "get_msg", "get_forward_msg", "get_image", "get_group_msg_history",
]);
export const actionKind = (action) =>
  READ_ACTIONS.has(action) || /^can_[a-z_]+$/.test(action) || /^qqbot_strict_document_[a-z_]+$/.test(action) || action === "qqbot_strict_image_read" ? "read" : "send";

/** What an event is, for counting and comparison: "message.group", "notice.group_decrease", "request.friend". */
export function eventKind(event) {
  const post = typeof event?.post_type === "string" ? event.post_type : "unknown";
  const sub = event?.message_type ?? event?.notice_type ?? event?.request_type ?? event?.meta_event_type;
  return typeof sub === "string" && /^[a-z_]{1,40}$/.test(sub) ? `${post}.${sub}` : post;
}

/**
 * Material for the router's duplicate check (hashed there). A message by its id; anything else by the fields
 * that identify it, so a replay of the same event matches and two different events do not.
 */
export function dedupeMaterial(event) {
  if (event?.post_type === "message" && event.message_id !== undefined) return `m|${event.self_id}|${event.message_type}|${event.message_id}`;
  const pick = ["post_type", "notice_type", "request_type", "sub_type", "self_id", "group_id", "user_id", "operator_id", "target_id", "message_id", "time", "flag", "duration"];
  const fields = pick.filter((k) => event?.[k] !== undefined).map((k) => [k, event[k]]);
  if (event?.file && typeof event.file === "object") fields.push(["file", event.file.id ?? event.file.busid ?? event.file.name ?? null]);
  return `e|${JSON.stringify(fields)}`;
}

const isInt = (v) => Number.isSafeInteger(v) && v >= 0;
const isStr = (v, max = 200) => typeof v === "string" && v.length > 0 && v.length <= max;
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** Parses a frame from the connector; undefined when malformed. */
export function parseConnectorFrame(text) {
  if (typeof text !== "string" || text.length > LIMITS.frameBytes) return undefined;
  let f;
  try { f = JSON.parse(text); } catch { return undefined; }
  if (!isObj(f)) return undefined;
  switch (f.type) {
    case "hello":
      return f.version === PROTOCOL_VERSION && isStr(f.env, 20) && isStr(f.connectorId, 64) && (f.selfId === null || isInt(f.selfId))
        && typeof f.napcat === "boolean" && (f.dropped === undefined || isInt(f.dropped)) ? f : undefined;
    case "event":
      return isInt(f.seq) && isInt(f.receivedAt) && isObj(f.event) ? f : undefined;
    case "result":
    case "late-result":
      return isStr(f.id, 80) && Object.values(CODES).includes(f.code) ? f : undefined;
    case "napcat":
      return typeof f.connected === "boolean" ? f : undefined;
    default:
      return undefined;
  }
}

/** Parses a frame from the router; undefined when malformed. */
export function parseRouterFrame(text) {
  if (typeof text !== "string" || text.length > LIMITS.frameBytes) return undefined;
  let f;
  try { f = JSON.parse(text); } catch { return undefined; }
  if (!isObj(f)) return undefined;
  switch (f.type) {
    case "ack":
      return isInt(f.upTo) ? f : undefined;
    case "action":
      return isStr(f.id, 80) && isStr(f.action, 80) && /^[a-z_]+$/.test(f.action) && isObj(f.params)
        && isInt(f.timeoutMs) && f.timeoutMs > 0 && f.timeoutMs <= LIMITS.maxActionTimeoutMs ? f : undefined;
    case "welcome":
      return isStr(f.mode, 20) ? f : undefined;
    default:
      return undefined;
  }
}

/** Keep-alive frames, answered by the router's auto-response so they never wake it. */
export const PING = '{"type":"ping"}';
export const PONG = '{"type":"pong"}';
