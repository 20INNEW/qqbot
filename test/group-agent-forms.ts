// #874: the group Worker's submit_interview on the D1 form tables (0005), with the bot's text. soa_registration is
// retired (#1178) and its D1 tables are archived and dropped in 0099 (#1775).
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { nodeSql } from "../src/db/sql.js";
import { createGroupTools, groupToolDeps, type ToolTurn } from "../src/group-agent/host-tools.js";
import { interviewReply, type FormsDeps } from "../src/group-agent/forms-tools.js";
import { GroupAgent, toolTurn } from "../src/group-agent/object.js";
import { D1GroupSessionStore } from "../src/group-agent/session-store.js";
import { botEntry } from "../src/group-agent/ingest.js";
import { toolNamesFor } from "../src/group-agent/tools.js";
import { INTERVIEW_DIRECT_ONLY, INTERVIEW_HELP, SUBMIT_INTERVIEW_DESCRIPTION } from "../src/forms/interview-review.js";
import type { HostTool } from "../src/group-agent/loop.js";

const GROUP = "20002", ASKER = "30003", OTHER = "30004";
const SITE = { current: "https://example.org/" };
const candidate = { title: "合成测试面经", company: "虚构测试公司", role: "测试工程师", round: "", date: "", questions: ["如何测试一个有重试机制的接口？"], reverseQuestions: [], experience: ["先说明幂等条件，再设计边界测试。"] };
const body = Object.values(candidate).flat().filter(Boolean).join("\n");
const submission = `投稿公开面经：${body}`;

function formsDb() {
  const raw = new DatabaseSync(":memory:");
  for (const file of ["0005_forms.sql", "0007_conversation_state.sql"]) raw.exec(readFileSync(join("gateway/migrations", file), "utf8"));
  raw.exec("CREATE TABLE IF NOT EXISTS kv_state (namespace TEXT NOT NULL CHECK(length(namespace) BETWEEN 1 AND 64), key TEXT NOT NULL CHECK(length(key) BETWEEN 1 AND 128), value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (namespace, key)) STRICT;");
  raw.exec("ALTER TABLE interview_submissions ADD COLUMN review_token TEXT; ALTER TABLE interview_submissions ADD COLUMN review_deadline INTEGER;");
  return { raw, sql: nodeSql(raw) };
}

/** The bot's two review stages: organize, then pass on all three checks. */
function reviewer() {
  const calls: string[] = [];
  const generate = async (_system: string, prompt: string) => {
    calls.push(prompt);
    return JSON.stringify(JSON.parse(prompt).DATA.candidate ? { privacy: "pass", facts: "pass", value: "pass" } : candidate);
  };
  return { calls, generate };
}

const textOf = (result: { content: { type: string; text?: string }[] }) => result.content.map(block => block.text ?? "").join("");
const named = (tools: HostTool[], name: string) => tools.find(tool => tool.name === name)!;
const turnOf = (question: string, extra: Partial<ToolTurn> = {}): ToolTurn => ({ groupId: GROUP, userId: ASKER, turnId: `m${Math.random().toString(36).slice(2)}`, question, ...extra });

function tools(turn: ToolTurn, deps: { sql: FormsDeps["sql"]; generate: FormsDeps["generate"] }) {
  return createGroupTools(turn, { ...groupToolDeps({}), sql: deps.sql, forms: { generate: deps.generate, site: SITE } });
}

test("#874: the form tool appears with D1 and the review model, first in the member order, and needs a sender", () => {
  const { sql } = formsDb();
  const { generate } = reviewer();
  const all = tools(turnOf("你好"), { sql, generate });
  const names = all.map(tool => tool.name);
  assert.deepEqual(names.slice(0, 2), ["submit_interview", "corpus_search"]);
  assert.deepEqual(names, toolNamesFor("member").filter(name => names.includes(name)), "same order as the QQ whitelist");
  assert.equal(named(all, "submit_interview").description, SUBMIT_INTERVIEW_DESCRIPTION);
  assert.equal(named(all, "submit_interview").effect, "write");
  assert.deepEqual(createGroupTools(turnOf("你好"), { ...groupToolDeps({}), sql }).map(tool => tool.name), names.slice(1), "no review model, no form tool; the rest unchanged");
  assert.equal(tools({ groupId: GROUP, question: "你好" }, { sql, generate }).some(tool => tool.name === "submit_interview"), false, "no sender, no form tools");
});

test("#1178: soa_registration is retired: no role is offered it", () => {
  const { sql } = formsDb();
  const { generate } = reviewer();
  for (const role of ["member", "manager", "admin"] as const) assert.ok(!toolNamesFor(role).includes("soa_registration"), role);
  for (const extra of [{}, { admin: true }]) assert.ok(!tools(turnOf("查询我的SOA报名", extra), { sql, generate }).some(tool => tool.name === "soa_registration"));
});

test("#874: submit_interview writes a D1 row from the message's own text, reviews it once and answers like the bot", async () => {
  const { raw, sql } = formsDb();
  const review = reviewer();
  const turn = turnOf(submission, { turnId: "m1001" });
  const submit = named(tools(turn, { sql, generate: review.generate }), "submit_interview");
  const first = textOf(await submit.execute("c1", {}));
  assert.match(first, /^投稿面向公开面经栏目；原稿私有保存，审核通过才公开。\n[0-9a-f-]{36} 已公开。已通过自动审核。 https:\/\/example\.org\/interviews\?id=/);
  assert.equal(review.calls.length, 2);
  const row = raw.prepare("SELECT scope, owner, raw, state FROM interview_submissions").get() as Record<string, unknown>;
  assert.deepEqual({ ...row }, { scope: `group:${GROUP}:user:${ASKER}`, owner: Number(ASKER), raw: body, state: "published" });
  assert.equal(textOf(await submit.execute("c2", {})), first, "the same message is the same submission");
  assert.equal(review.calls.length, 2);
  assert.equal(textOf(await submit.execute("c3", { body: "别人的面经" })), "参数无效，不能指定他人身份或正文。");

  const reply = (question: string, extra: Partial<ToolTurn> = {}) => interviewReply(turnOf(question, extra), { sql, generate: review.generate, site: SITE });
  assert.equal(await reply(submission, { quoted: true }), INTERVIEW_DIRECT_ONLY);
  assert.equal(await reply(submission, { images: 1 }), "缺少可信原消息，未收录。");
  assert.equal(await reply("我想投个面经"), INTERVIEW_HELP);
  const id = (raw.prepare("SELECT id FROM interview_submissions").get() as { id: string }).id;
  assert.match(await reply("查询我的面经"), new RegExp(`^${id} 已公开。`));
  assert.equal(await reply("查询我的面经", { userId: OTHER }), "本范围尚无投稿。");
  assert.equal(await reply("管理员查询面经"), "仅全局管理员可跨用户或跨群管理面经。");
  assert.match(await reply("管理员查询面经", { userId: OTHER, admin: true }), new RegExp(id));
  assert.equal(await reply(`撤回我的面经 ${id}`, { userId: OTHER }), "未找到本范围可管理的投稿。");
  assert.equal(await reply(`撤回我的面经 ${id}`), "已撤回面经，公开链接不可读。");
  assert.equal((raw.prepare("SELECT state FROM interview_submissions WHERE id=?").get(id) as { state: string }).state, "withdrawn");
  for (let i = 0; i < 2; i++) assert.match(await reply(submission), /已公开/);
  assert.equal(await reply(submission), "每人24小时最多3次投稿，请稍后再试。");
  assert.equal(await reply(submission, { turnId: undefined }), "未完成操作：身份、会话或存储不可用。结果未确认，请查询本人投稿状态；收录不等于公开。");
});

test("#874: a review that fails keeps the submission hidden with the bot's reason", async () => {
  const { sql } = formsDb();
  const failing = async () => "not json";
  assert.match(await interviewReply(turnOf(submission), { sql, generate: failing, site: SITE }), /隐藏。审核失败、超时或格式不合法，保持隐藏；请稍后重新投稿。/);
});

test("#874: the router's turn fills the tool turn; a turn that used a form tool is stored and archived as private", async () => {
  assert.deepEqual(toolTurn({ groupId: GROUP, turnId: "9", question: "q", userId: ASKER, role: "admin", imageFiles: ["a.jpg"], images: 1, refs: [{ type: "reply" }] } as never),
    { groupId: GROUP, userId: ASKER, turnId: "9", question: "q", imageFiles: ["a.jpg"], admin: true, quoted: true, images: 1 });
  assert.equal(toolTurn({ groupId: GROUP, turnId: "9", question: "q", role: "member" }).admin, false);
  assert.equal(botEntry({ groupId: GROUP, userId: ASKER, turnId: "9", text: "答", at: "2026-10-19T00:00:00.000Z", uncertain: false, privateKnowledge: true })?.privateKnowledge, true);
  assert.equal(botEntry({ groupId: GROUP, userId: ASKER, turnId: "9", text: "答", at: "2026-10-19T00:00:00.000Z", uncertain: false })?.privateKnowledge, undefined);

  const { raw, sql } = formsDb();
  const faux = createFauxCore({ models: [{ id: "scripted", contextWindow: 128_000 }] });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("submit_interview", {}), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxText("你还没有投稿")),
    fauxAssistantMessage(fauxText("普通回答")),
  ]);
  const pending: Promise<unknown>[] = [];
  const agent = new GroupAgent({ waitUntil(promise) { pending.push(promise); } }, {}, {
    store: new D1GroupSessionStore(sql), streamFn: faux.streamSimple, secrets: { get: () => "synthetic-key" },
    deliver: async () => "sent", toolDeps: { ...groupToolDeps({}), sql, forms: { generate: reviewer().generate, site: SITE } },
  });
  for (const [turnId, question] of [["101", "查询我的面经"], ["102", "普通问题"]]) {
    const res = await agent.fetch(new Request("https://group-agent/turn", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ groupId: GROUP, turnId, question, userId: ASKER, role: "member", at: "2026-10-19T01:00:00.000Z" }),
    }));
    assert.equal(res.status, 202);
    await Promise.all(pending);
  }
  const rows = raw.prepare("SELECT id, answer, private_knowledge FROM conversation_turns ORDER BY id").all().map(row => ({ ...row }));
  assert.deepEqual(rows, [{ id: "101", answer: "你还没有投稿", private_knowledge: 1 }, { id: "102", answer: "普通回答", private_knowledge: 0 }]);
});

test("#923: POST /interview submits once from direct text, replies through deliver, and leaves no model call, turn row or archive", async () => {
  const { raw, sql } = formsDb();
  const review = reviewer();
  const delivered: { groupId: string; replyTo: string; text: string }[] = [];
  const pending: Promise<unknown>[] = [];
  const ingested: unknown[] = [];
  const agent = new GroupAgent({ waitUntil(promise) { pending.push(promise); } }, {}, {
    store: new D1GroupSessionStore(sql), secrets: { get: () => "synthetic-key" },
    streamFn: () => { throw new Error("no model call for an interview command"); },
    deliver: async (message) => { delivered.push(message); return "sent"; },
    sessionBucket: { put: async (key: string) => { ingested.push(key); }, list: async () => ({ objects: [], truncated: false }), get: async () => null } as never,
    toolDeps: { ...groupToolDeps({}), sql, forms: { generate: review.generate, site: SITE } },
    // The admin lists the bot copies into D1 (#875): only OTHER is a global admin.
    promptState: async () => ({ corrections: "", entertainment: {}, policy: { admins: [Number(OTHER)], groups: [Number(GROUP)] } }),
  });
  const post = async (payload: Record<string, unknown>) => {
    const res = await agent.fetch(new Request("https://group-agent/interview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }));
    await Promise.all(pending);
    return res;
  };
  const submission1 = { groupId: GROUP, turnId: "701", userId: ASKER, text: submission, directOnly: true };
  assert.equal((await post(submission1)).status, 202);
  assert.equal(delivered.length, 1);
  assert.deepEqual({ groupId: delivered[0]!.groupId, replyTo: delivered[0]!.replyTo }, { groupId: GROUP, replyTo: "701" });
  assert.match(delivered[0]!.text, /^投稿面向公开面经栏目；原稿私有保存，审核通过才公开。\n[0-9a-f-]{36} 已公开。/);
  assert.equal(review.calls.length, 2);
  const again = await post(submission1);
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { accepted: true, duplicate: true });
  assert.equal(delivered.length, 1, "a resent event never replies twice");
  assert.equal((await post({ ...submission1, turnId: "702", directOnly: false })).status, 202);
  assert.equal(delivered[1]!.text, "首版仅支持直接文字投稿；请结束文件对话后，重新直接发送“投稿公开面经：正文”。引用、附件和历史不会自动投稿。");
  assert.match((await post({ ...submission1, turnId: "703", text: "查询我的面经" }), delivered[2]!.text), /已公开/);
  // The role comes from D1, never from the body.
  await post({ ...submission1, turnId: "705", text: "管理员查询面经", role: "admin" });
  assert.equal(delivered.at(-1)!.text, "仅全局管理员可跨用户或跨群管理面经。");
  await post({ ...submission1, turnId: "706", userId: OTHER, text: "管理员查询面经" });
  assert.match(delivered.at(-1)!.text, /已公开/);
  assert.equal((raw.prepare("SELECT count(*) AS n FROM interview_submissions").get() as { n: number }).n, 1);
  assert.equal((raw.prepare("SELECT count(*) AS n FROM conversation_turns").get() as { n: number }).n, 0);
  assert.deepEqual(ingested, []);
  assert.equal((await post({ ...submission1, turnId: "../x" })).status, 400);
  assert.equal((await post({ ...submission1, turnId: "704", text: " " })).status, 400);
});
