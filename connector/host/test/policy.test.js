import test from "node:test";
import assert from "node:assert/strict";
import { RecentSenders, REPLY_WINDOW_MS, refusal, stagingRefusal } from "../policy.js";

const TEST_GROUP = 111111, PROD_GROUP = 222222, TESTER = 333333333, STRANGER = 444444444, NOW = Date.parse("2026-10-07T00:00:00Z");
const CASES = [
  ["get_group_member_info", { group_id: PROD_GROUP, user_id: STRANGER }, NOW, undefined],
  ["get_login_info", {}, NOW, undefined],
  ["qqbot_strict_document_read", {}, NOW, undefined],
  ["qqbot_strict_image_read", { group_id: String(PROD_GROUP), message_id: "1", file: "a.png" }, NOW, undefined],
  ["send_group_msg", { group_id: TEST_GROUP, message: [] }, NOW, undefined],
  ["send_group_msg", { group_id: PROD_GROUP, message: [] }, NOW, "group_not_configured"],
  ["send_group_forward_msg", { group_id: String(PROD_GROUP), message: [] }, NOW, "group_not_configured"],
  ["set_group_ban", { group_id: TEST_GROUP, user_id: STRANGER }, NOW, undefined],
  ["set_group_kick", { group_id: PROD_GROUP, user_id: STRANGER }, NOW, "group_not_configured"],
  ["send_private_msg", { user_id: TESTER, message: [] }, NOW + 60_000, undefined],
  ["send_private_msg", { user_id: TESTER, group_id: TEST_GROUP, message: [] }, NOW, undefined],
  ["send_private_msg", { user_id: TESTER, group_id: PROD_GROUP, message: [] }, NOW, "group_not_configured"],
  ["send_private_msg", { user_id: STRANGER, message: [] }, NOW, "private_not_recent"],
  ["send_private_msg", { user_id: TESTER, message: [] }, NOW + REPLY_WINDOW_MS, "private_not_recent"],
  ["send_private_forward_msg", { user_id: STRANGER, message: [] }, NOW, "private_not_recent"],
  ["send_msg", { message_type: "private", user_id: STRANGER, message: [] }, NOW, "private_not_recent"],
  ["send_msg", { message_type: "group", group_id: TEST_GROUP, message: [] }, NOW, undefined],
  ["delete_msg", { message_id: 1 }, NOW, undefined],
  ["set_qq_profile", { nickname: "x" }, NOW, "action_not_allowed"],
  ["set_friend_add_request", { flag: "x", approve: true }, NOW, "action_not_allowed"],
];

test("staging rules enforce group allowlist, read-only queries, and private reply window", () => {
  const recent = new RecentSenders();
  recent.note(TESTER, NOW);
  for (const [action, params, at, want] of CASES)
    assert.equal(stagingRefusal(action, params, [TEST_GROUP], recent, at), want, `${action} ${JSON.stringify(params)}`);
  assert.equal(stagingRefusal("send_group_msg", { group_id: PROD_GROUP }, [TEST_GROUP], recent, NOW), "group_not_configured");
});

test("cloud mode refuses unpermitted sends in production and staging alike; reads pass, staging's rules still apply to them", () => {
  const recent = new RecentSenders();
  recent.note(TESTER, NOW);
  for (const env of ["production", "staging"]) {
    for (const action of ["send_group_msg", "send_private_msg", "delete_msg", "set_group_ban", "send_group_forward_msg", "something_new"])
      assert.equal(refusal(action, { group_id: TEST_GROUP, user_id: TESTER }, { env, groups: [TEST_GROUP], recent, now: NOW }), "not_allowed", `${env} ${action}`);
    for (const action of ["get_msg", "get_group_member_info", "get_image", "qqbot_strict_document_read", "qqbot_strict_image_read"])
      assert.equal(refusal(action, { group_id: PROD_GROUP }, { env, groups: [TEST_GROUP], recent, now: NOW }), undefined, `${env} ${action}`);
  }
});

test("recent private senders: bounded at 1000 and expiring", () => {
  const recent = new RecentSenders();
  for (let i = 1; i <= 1100; i++) recent.note(900000000 + i, NOW);
  assert.equal(recent.recent(900000001, NOW), false);
  assert.equal(recent.recent(900001100, NOW), true);
  assert.equal(recent.recent(900001100, NOW + REPLY_WINDOW_MS), false);
  recent.note(0, NOW);
  assert.equal(recent.recent(0, NOW), false);
});

test("cloud groups (#723): the relay lets a group message out only for a listed group; staging's own rules still apply", () => {
  const recent = new RecentSenders();
  recent.note(TESTER, NOW);
  const cloudGroups = new Set([String(TEST_GROUP)]);
  for (const env of ["production", "staging"]) {
    assert.equal(refusal("send_group_msg", { group_id: TEST_GROUP, message: [] }, { env, groups: [TEST_GROUP], recent, now: NOW, cloudGroups }), undefined, env);
    assert.equal(refusal("send_group_forward_msg", { group_id: String(TEST_GROUP), message: [] }, { env, groups: [TEST_GROUP], recent, now: NOW, cloudGroups }), undefined, env);
    for (const [action, params] of [["send_group_msg", { group_id: PROD_GROUP }], ["send_private_msg", { user_id: TESTER }], ["set_group_ban", { group_id: TEST_GROUP, user_id: STRANGER }], ["delete_msg", { message_id: 1 }]])
      assert.equal(refusal(action, params, { env, groups: [TEST_GROUP], recent, now: NOW, cloudGroups }), "not_allowed", `${env} ${action}`);
    assert.equal(refusal("send_group_msg", { group_id: TEST_GROUP }, { env, groups: [TEST_GROUP], recent, now: NOW }), "not_allowed", "no list given is refused");
  }
  // A listed group that staging does not own is still refused by staging's rule.
  assert.equal(refusal("send_group_msg", { group_id: PROD_GROUP }, { env: "staging", groups: [TEST_GROUP], recent, now: NOW, cloudGroups: new Set([String(PROD_GROUP)]) }), "group_not_configured");
});

test("anti-repeat (#334): the relay withdraws only a message it saw arrive from a cloud group", async () => {
  const { CloudMessages } = await import("../../lib/mode.js");
  const recent = new RecentSenders();
  const cloudGroups = new Set([String(TEST_GROUP)]);
  const seen = new CloudMessages(2);
  const msg = (id, group) => ({ post_type: "message", message_type: "group", group_id: group, message_id: id, user_id: STRANGER, message: [] });
  seen.note(msg(1, TEST_GROUP), cloudGroups);
  seen.note(msg(2, PROD_GROUP), cloudGroups);
  seen.note({ post_type: "notice", notice_type: "group_recall", group_id: TEST_GROUP, message_id: 3 }, cloudGroups);
  for (const env of ["production", "staging"]) {
    const opts = { env, groups: [TEST_GROUP], recent, now: NOW, cloudGroups, cloudMessages: seen };
    assert.equal(refusal("delete_msg", { message_id: 1 }, opts), undefined, env);
    assert.equal(refusal("delete_msg", { message_id: "1" }, opts), undefined, env);
    for (const id of [2, 3, 4]) assert.equal(refusal("delete_msg", { message_id: id }, opts), "not_allowed", `${env} ${id}`);
    assert.equal(refusal("delete_msg", { message_id: 1 }, { ...opts, cloudGroups: new Set() }), "not_allowed", "off the list");
    assert.equal(refusal("set_group_ban", { group_id: TEST_GROUP, user_id: STRANGER, message_id: 1 }, opts), "not_allowed");
  }
  // Bounded: the oldest id falls out.
  seen.note(msg(5, TEST_GROUP), cloudGroups);
  seen.note(msg(6, TEST_GROUP), cloudGroups);
  assert.equal(seen.deleteAllowed("delete_msg", { message_id: 1 }, cloudGroups), false);
  assert.equal(seen.deleteAllowed("delete_msg", { message_id: 6 }, cloudGroups), true);
});

test("fortune rule (#334): the relay bans only for a day, only someone it saw speak in a cloud group", async () => {
  const { CloudMessages } = await import("../../lib/mode.js");
  const recent = new RecentSenders();
  const cloudGroups = new Set([String(TEST_GROUP)]);
  const seen = new CloudMessages();
  seen.note({ post_type: "message", message_type: "group", group_id: TEST_GROUP, message_id: 7, user_id: STRANGER, message: [] }, cloudGroups);
  const opts = { env: "staging", groups: [TEST_GROUP], recent, now: NOW, cloudGroups, cloudMessages: seen };
  assert.equal(refusal("set_group_ban", { group_id: TEST_GROUP, user_id: STRANGER, duration: 86400 }, opts), undefined);
  for (const params of [{ group_id: TEST_GROUP, user_id: STRANGER, duration: 0 }, { group_id: TEST_GROUP, user_id: TESTER, duration: 86400 }, { group_id: PROD_GROUP, user_id: STRANGER, duration: 86400 }])
    assert.notEqual(refusal("set_group_ban", params, opts), undefined, JSON.stringify(params));
  assert.equal(refusal("set_group_kick", { group_id: TEST_GROUP, user_id: STRANGER }, opts), "not_allowed");
});
