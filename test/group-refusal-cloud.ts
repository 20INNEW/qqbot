// #878: three refusals and the global manual reply list in cloud groups. State in D1 reply_blocks; the bot syncs
// the global list both ways and seeds the three-refusal counts once.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { nodeSql, type SqlDb } from "../src/db/sql.js";
import { GroupAgent } from "../src/group-agent/object.js";
import { D1GroupSessionStore } from "../src/group-agent/session-store.js";
import { groupToolDeps } from "../src/group-agent/host-tools.js";
import type { PromptState } from "../src/group-agent/prompt.js";
import { askerBlocked, type RefusalPolicy } from "../src/group-agent/refusals.js";
import { REFUSAL_RESET, REFUSAL_USAGE } from "../src/refusal-rules.js";

const GROUP = "20002", PLAIN_GROUP = "20003", ADMIN = "10001", MANAGER = "30003", MEMBER = "40004", OTHER = "40005";
const policy = { admins: [10001], groups: [20002, 20003], groupAdmins: { [GROUP]: [30003], [PLAIN_GROUP]: [30003] } };
const AT = "2026-10-19T00:00:00.000Z";

function db(): SqlDb {
  const raw = new DatabaseSync(":memory:");
  for (const file of ["0007_conversation_state.sql", "0028_group_prompt_state.sql", "0032_reply_blocks.sql"]) raw.exec(fs.readFileSync(`gateway/migrations/${file}`, "utf8"));
  raw.exec("CREATE TABLE IF NOT EXISTS kv_state (namespace TEXT NOT NULL CHECK(length(namespace) BETWEEN 1 AND 64), key TEXT NOT NULL CHECK(length(key) BETWEEN 1 AND 128), value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (namespace, key)) STRICT;");
  return nodeSql(raw);
}

function harness(refusal: RefusalPolicy, answers: string[], options: { sql?: SqlDb; delivery?: "sent" | "uncertain" } = {}) {
  const faux = createFauxCore({ models: [{ id: "scripted", contextWindow: 128_000 }] });
  faux.setResponses(answers.map(a => fauxAssistantMessage(fauxText(a))));
  const sql = options.sql ?? db();
  const sent: { replyTo: string; text: string }[] = [];
  const pending: Promise<unknown>[] = [];
  const state: PromptState = { corrections: "", policy, entertainment: {}, refusal };
  const agent = new GroupAgent({ waitUntil: p => { pending.push(p); } }, {}, {
    store: new D1GroupSessionStore(sql),
    streamFn: faux.streamSimple,
    secrets: { get: () => "synthetic-key" },
    deliver: async ({ replyTo, text }) => { sent.push({ replyTo, text }); return options.delivery ?? "sent"; },
    promptState: async () => state,
    toolDeps: { ...groupToolDeps({}), sql },
  });
  const post = (path: string, body: object) => agent.fetch(new Request(`https://group-agent${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  return {
    faux, sql, sent,
    ask: async (turnId: string, userId: string, group = GROUP) => { const res = await post("/turn", { groupId: group, turnId, question: "你好", userId, at: AT }); await Promise.all(pending); return res.json(); },
    command: async (turnId: string, userId: string, command: string, text: string, group = GROUP) => (await post("/control", { groupId: group, turnId, userId, command, text })).json(),
  };
}

const ON: RefusalPolicy = { groups: [20002], autoPenalty: true };

test("#878 three delivered 不予回答 in a refusal group block the asker there; the fourth question gets no model call", async () => {
  const h = harness(ON, ["不予回答。", "回复 小明：不予回答", "不予回答", "不该出现"]);
  for (const id of ["1", "2", "3"]) assert.deepEqual(await h.ask(id, MEMBER), { accepted: true, duplicate: false });
  assert.equal(await askerBlocked(h.sql, ON, 20002, Number(MEMBER)), true);
  assert.deepEqual(await h.ask("4", MEMBER), { accepted: true, blocked: true });
  assert.equal(h.sent.length, 3, "no fourth answer");
  assert.equal(h.faux.state.callCount, 3);
  assert.equal(await askerBlocked(h.sql, ON, 20003, Number(MEMBER)), false, "only in that group");
});

test("#878 nothing is counted with the switch off, outside refusal groups, or when delivery is uncertain", async () => {
  const off = harness({ groups: [20002], autoPenalty: false }, ["不予回答", "不予回答", "不予回答"]);
  for (const id of ["1", "2", "3"]) await off.ask(id, MEMBER);
  assert.equal((await off.sql.prepare("SELECT count(*) AS n FROM refusal_hits").first<{ n: number }>())!.n, 0);
  const elsewhere = harness(ON, ["不予回答", "不予回答", "不予回答"]);
  for (const id of ["1", "2", "3"]) await elsewhere.ask(id, MEMBER, PLAIN_GROUP);
  assert.equal(await askerBlocked(elsewhere.sql, ON, 20003, Number(MEMBER)), false);
  const unsure = harness(ON, ["不予回答", "不予回答", "不予回答"], { delivery: "uncertain" });
  for (const id of ["1", "2", "3"]) await unsure.ask(id, MEMBER);
  assert.equal(await askerBlocked(unsure.sql, ON, 20002, Number(MEMBER)), false);
});

test("#878 /refusal: status and reset by this group's manager; members and other groups get no reply", async () => {
  const h = harness(ON, ["不予回答", "不予回答", "不予回答"]);
  for (const id of ["1", "2", "3"]) await h.ask(id, MEMBER);
  assert.deepEqual(await h.command("10", MEMBER, "refusal", `/refusal reset ${MEMBER}`), { handled: true, authorized: false });
  assert.deepEqual(await h.command("11", MANAGER, "refusal", `/refusal status ${MEMBER}`, PLAIN_GROUP), { handled: true, authorized: false }, "not a refusal group");
  assert.deepEqual(await h.command("12", MANAGER, "refusal", `/refusal status ${MEMBER}`), { handled: true, authorized: true });
  assert.deepEqual(h.sent.at(-1), { replyTo: "12", text: "本群 confirmedCount：3/3；uncertainAttempts：0；blocked：true。" });
  await h.command("13", MANAGER, "refusal", "/refusal 帮我看看");
  assert.equal(h.sent.at(-1)!.text, REFUSAL_USAGE);
  await h.command("14", ADMIN, "refusal", `/refusal reset ${MEMBER}`);
  assert.equal(h.sent.at(-1)!.text, REFUSAL_RESET);
  assert.equal(await askerBlocked(h.sql, ON, 20002, Number(MEMBER)), false);
  assert.deepEqual(await h.ask("15", MEMBER), { accepted: true, duplicate: false });
});

test("#878 /reply-blocklist global: admins only, read back, blocks in every cloud group", async () => {
  const h = harness(ON, ["你好"]);
  assert.deepEqual(await h.command("1", MANAGER, "reply_blocklist", `/reply-blocklist global block ${OTHER}`), { handled: true, authorized: false });
  await h.command("2", ADMIN, "reply_blocklist", `/reply-blocklist global block ${OTHER}`);
  assert.match(h.sent.at(-1)!.text, /^已加入全局手动拒答名单，已回读并核对实时拦截状态。本群当前无三拒限制。/);
  assert.deepEqual(await h.ask("3", OTHER, PLAIN_GROUP), { accepted: true, blocked: true });
  await h.command("4", ADMIN, "reply_blocklist", `/reply-blocklist global status ${OTHER}`);
  assert.match(h.sent.at(-1)!.text, /^已在全局手动拒答名单中/);
  await h.command("5", ADMIN, "reply_blocklist", `/reply-blocklist global unblock ${OTHER}`);
  assert.match(h.sent.at(-1)!.text, /^已移出全局手动拒答名单/);
  assert.deepEqual(await h.ask("6", OTHER), { accepted: true, duplicate: false });
  await h.command("7", ADMIN, "reply_blocklist", "/reply-blocklist global 拉黑 1");
  assert.match(h.sent.at(-1)!.text, /^未确认操作成功/);
});

test("#878 before migration 0032 nobody is held", async () => {
  const raw = new DatabaseSync(":memory:");
  raw.exec(fs.readFileSync("gateway/migrations/0007_conversation_state.sql", "utf8"));
  raw.exec("CREATE TABLE IF NOT EXISTS kv_state (namespace TEXT NOT NULL CHECK(length(namespace) BETWEEN 1 AND 64), key TEXT NOT NULL CHECK(length(key) BETWEEN 1 AND 128), value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (namespace, key)) STRICT;");
  const h = harness(ON, ["你好"], { sql: nodeSql(raw) });
  assert.deepEqual(await h.ask("1", MEMBER), { accepted: true, duplicate: false });
});
