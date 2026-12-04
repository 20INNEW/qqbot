import test from "node:test";
import assert from "node:assert/strict";
import { CODES, LIMITS, PING, PONG, actionKind, dedupeMaterial, eventKind, parseConnectorFrame, parseRouterFrame } from "../lib/protocol.js";

const hello = (over = {}) => JSON.stringify({ type: "hello", version: 1, env: "staging", connectorId: "c", selfId: 1, napcat: true, ...over });

test("protocol: connector frames accept only the documented shapes", () => {
  assert.equal(parseConnectorFrame(hello()).env, "staging");
  assert.equal(parseConnectorFrame(hello({ selfId: null, dropped: 0 })).selfId, null, "a relay may not know its account yet; a zero drop count is still a count");
  assert.equal(parseConnectorFrame(hello({ dropped: 4 })).dropped, 4);
  for (const bad of [
    hello({ version: 2 }), hello({ env: "" }), hello({ connectorId: "c".repeat(65) }), hello({ selfId: -1 }), hello({ selfId: 1.5 }),
    hello({ napcat: "yes" }), hello({ dropped: -1 }), hello({ dropped: 1.2 }),
    JSON.stringify({ type: "event", seq: 1, receivedAt: 1 }),
    JSON.stringify({ type: "event", seq: 1, receivedAt: 1, event: [] }),
    JSON.stringify({ type: "event", seq: "1", receivedAt: 1, event: {} }),
    JSON.stringify({ type: "result", id: "", code: "OK" }),
    JSON.stringify({ type: "result", id: "a", code: "MAYBE" }),
    JSON.stringify({ type: "late-result", id: "a" }),
    JSON.stringify({ type: "napcat" }),
    JSON.stringify({ type: "napcat", connected: 1 }),
    JSON.stringify({ type: "ping" }),
    "null", "[]", "", 12,
  ]) assert.equal(parseConnectorFrame(bad), undefined, String(bad).slice(0, 60));
  for (const code of Object.values(CODES)) {
    assert.equal(parseConnectorFrame(JSON.stringify({ type: "result", id: "a", code })).code, code);
    assert.equal(parseConnectorFrame(JSON.stringify({ type: "late-result", id: "a", code })).type, "late-result");
  }
  assert.equal(parseConnectorFrame(JSON.stringify({ type: "napcat", connected: false })).connected, false);
  assert.equal(parseConnectorFrame("x".repeat(LIMITS.frameBytes + 1)), undefined);
  assert.equal(PING, '{"type":"ping"}');
  assert.equal(PONG, '{"type":"pong"}');
});

test("protocol: router frames ignore a caller's kind label and cap the timeout", () => {
  assert.equal(parseRouterFrame(JSON.stringify({ type: "ack", upTo: 0 })).upTo, 0);
  assert.equal(parseRouterFrame(JSON.stringify({ type: "welcome", mode: "shadow" })).mode, "shadow");
  const action = parseRouterFrame(JSON.stringify({ type: "action", id: "a", action: "get_msg", params: {}, timeoutMs: LIMITS.maxActionTimeoutMs, kind: "read" }));
  assert.equal(action.action, "get_msg");
  assert.equal("kind" in action, true, "the field may be present; the host still classifies the action itself");
  for (const bad of [
    JSON.stringify({ type: "ack", upTo: -1 }),
    JSON.stringify({ type: "welcome" }),
    JSON.stringify({ type: "welcome", mode: "" }),
    JSON.stringify({ type: "action", id: "a", action: "get_msg", params: {}, timeoutMs: 0 }),
    JSON.stringify({ type: "action", id: "a", action: "get_msg", params: {}, timeoutMs: LIMITS.maxActionTimeoutMs + 1 }),
    JSON.stringify({ type: "action", id: "a", action: "GetMsg", params: {}, timeoutMs: 1 }),
    JSON.stringify({ type: "action", id: "a", action: "get_msg", params: [], timeoutMs: 1 }),
    JSON.stringify({ type: "action", id: "a", action: "get_msg", params: null, timeoutMs: 1 }),
    JSON.stringify({ type: "nope" }),
  ]) assert.equal(parseRouterFrame(bad), undefined, bad);
});

test("protocol: event kinds and dedupe material stay stable for the shadow comparison", () => {
  assert.equal(eventKind(null), "unknown");
  assert.equal(eventKind({ post_type: "message" }), "message", "a missing subtype is still counted, under the post type alone");
  assert.equal(eventKind({ post_type: "notice", notice_type: "GroupBan" }), "notice", "a subtype that is not a short slug does not create a new column");
  assert.equal(eventKind({ post_type: "notice", notice_type: "n".repeat(41) }), "notice");
  assert.equal(eventKind({ post_type: "meta_event", meta_event_type: "heartbeat" }), "meta_event.heartbeat");
  const message = { post_type: "message", message_type: "group", self_id: 1, message_id: 9, raw_message: "secret" };
  assert.equal(dedupeMaterial(message), dedupeMaterial({ ...message, raw_message: "other" }), "message text is not part of the key");
  assert.notEqual(
    dedupeMaterial({ post_type: "message", message_type: "group", self_id: 1, message_id: 9 }),
    dedupeMaterial({ post_type: "message", message_type: "private", self_id: 1, message_id: 9 }),
  );
  assert.notEqual(dedupeMaterial({ post_type: "notice", notice_type: "group_increase", group_id: 1 }), dedupeMaterial({ post_type: "notice", notice_type: "group_increase", group_id: 2 }));
  const file = (id) => ({ post_type: "notice", notice_type: "group_upload", group_id: 1, file: { id, name: "a.pdf" } });
  assert.equal(dedupeMaterial(file("same")), dedupeMaterial(file("same")));
  assert.notEqual(dedupeMaterial(file("a")), dedupeMaterial(file("b")));
  for (const read of ["get_login_info", "can_send_image", "qqbot_strict_document_capability"]) assert.equal(actionKind(read), "read", read);
  for (const send of ["", "GET_MSG", "send_group_msg", "set_group_card"]) assert.equal(actionKind(send), "send", send);
});
