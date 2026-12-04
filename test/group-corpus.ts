import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const { nodeSql } = await import("../src/db/sql.js");
const { chunkCorpusFile, rankCorpus, corpusHitsText } = await import("../src/group-agent/corpus-core.js");
const { createGroupTools, groupToolDeps } = await import("../src/group-agent/host-tools.js");
const { runGroupTurn } = await import("../src/group-agent/loop.js");
const { MemoryGroupSessionStore } = await import("../src/group-agent/session-store.js");
const { botEntry } = await import("../src/group-agent/ingest.js");
const { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } = await import("@earendil-works/pi-ai/providers/faux");

const MAIN = 20002, OTHER = 20009;
const FILES: [string, string][] = [
  ["about-usage.md", "# 使用说明\n\n群友可以 @夹夹 提问，夹夹会检索知识库和联网搜索。about-usage 使用说明 help-canary，例子：@夹夹 总结一下今天群聊。"],
  ["about-bot.md", "# 夹夹的技术栈\n\n夹夹用 pi-agent-core 作为 agent 框架，模型走 DeepSeek V4.1 Flash，部署在 Cloudflare Workers 上，stack-canary。"],
  ["site/me-blog-agent.md", "---\ntitle: x\n---\n# Agent 上下文工程\n\n上下文工程是 agent 开发里最重要的一件事，blog-canary，讲清楚检索、压缩和记忆怎么配合，避免上下文腐烂。\n\n![图](a.png)"],
  ["user-notes/2026-09-03-old.md", "# 旧学习资料\n\n共享词 legacy-canary 原群旧学习资料，只属于主群，其他群看不到这一段内容的任何部分。"],
];
const NOTES: Record<number, string[]> = {
  [MAIN]: ["共享词 group-canary 主群收录的学习资料：例会在周五晚上八点。"],
  [OTHER]: ["共享词 other-canary 另一个群的学习资料，主群不能看到。"],
};
const PUBLIC_ENABLED: Record<number, boolean> = { [MAIN]: true, [OTHER]: false };

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function db() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(fs.readFileSync("gateway/migrations/0007_conversation_state.sql", "utf8"));
  raw.exec(fs.readFileSync("gateway/migrations/0030_group_corpus.sql", "utf8"));
  raw.exec("CREATE TABLE IF NOT EXISTS kv_state (namespace TEXT NOT NULL CHECK(length(namespace) BETWEEN 1 AND 64), key TEXT NOT NULL CHECK(length(key) BETWEEN 1 AND 128), value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (namespace, key)) STRICT;");
  const putCorpus = raw.prepare("INSERT INTO group_corpus(key, value, hash, updated_at) VALUES (?, ?, ?, '2026-10-19T00:00:00.000Z')");
  for (const [rel, body] of FILES) putCorpus.run(`file:${rel}`, body, sha(body));
  putCorpus.run("legacy", String(MAIN), sha(String(MAIN)));
  const putState = raw.prepare("INSERT INTO kv_state(namespace, key, value, updated_at) VALUES ('group_state:group-knowledge', ?, ?, '2026-10-19T00:00:00.000Z')");
  for (const groupId of [MAIN, OTHER]) {
    putState.run(`${groupId}/policy.json`, JSON.stringify({ publicEnabled: PUBLIC_ENABLED[groupId] }));
    for (const text of NOTES[groupId]) {
      const id = sha(text);
      putState.run(`${groupId}/notes/${id}.json`, JSON.stringify({ id, text, userId: 1, t: "2026-10-19T00:00:00.000Z", sourceScope: "group", groupId }));
    }
  }
  return raw;
}

const textOf = (result: { content: { type: string; text?: string }[] }) => result.content.map(block => block.text ?? "").join("");

test("#919: corpus_search on D1 matches rankCorpus over the stored corpus and group notes, group by group", async () => {
  const raw = db();
  const chunks = FILES.flatMap(([rel, body]) => chunkCorpusFile(body, rel));
  const policyOf = (groupId: number) => ({ groupId, legacyGroupId: MAIN, publicEnabled: PUBLIC_ENABLED[groupId] });
  const queries = ["群友怎么用 about-usage", "夹夹用什么模型和框架", "上下文工程", "共享词", "例会在什么时候", "完全不相关的词语组合"];
  for (const groupId of [MAIN, OTHER]) {
    const tool = createGroupTools({ groupId: String(groupId) }, { ...groupToolDeps({}), sql: nodeSql(raw) }).find(t => t.name === "corpus_search")!;
    for (const query of queries) {
      assert.equal(textOf(await tool.execute("c", { query })), corpusHitsText(rankCorpus(chunks, NOTES[groupId], query, 7, policyOf(groupId))), `${groupId} ${query}`);
    }
  }
  const main = createGroupTools({ groupId: String(MAIN) }, { ...groupToolDeps({}), sql: nodeSql(raw) }).find(t => t.name === "corpus_search")!;
  assert.match(textOf(await main.execute("c", { query: "群友怎么用 about-usage" })), /help-canary/);
  assert.match(textOf(await main.execute("c", { query: "共享词" })), /group-canary[\s\S]*legacy-canary|legacy-canary[\s\S]*group-canary/);
  const other = createGroupTools({ groupId: String(OTHER) }, { ...groupToolDeps({}), sql: nodeSql(raw) }).find(t => t.name === "corpus_search")!;
  const otherHits = textOf(await other.execute("c", { query: "共享词 上下文工程" }));
  assert.match(otherHits, /other-canary/);
  assert.doesNotMatch(otherHits, /group-canary|legacy-canary|blog-canary/, "another group's notes, the legacy notes and (switched off) Joye's corpus stay out");
  assert.equal(textOf(await main.execute("c", { query: "x", group: String(OTHER) })), "检索参数无效，不能指定其他群或路径。");
});

test("#919: a hit from the group or legacy notes is private, and the turn and its archived answer carry it", async () => {
  const raw = db();
  const tool = createGroupTools({ groupId: String(MAIN) }, { ...groupToolDeps({}), sql: nodeSql(raw) }).find(t => t.name === "corpus_search")!;
  assert.equal((await tool.execute("c1", { query: "例会" })).privateKnowledge, true);
  assert.equal((await tool.execute("c2", { query: "上下文工程" })).privateKnowledge, undefined);

  const faux = createFauxCore({ models: [{ id: "scripted", contextWindow: 128_000 }] });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("corpus_search", { query: "例会" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxText("周五晚上八点")),
  ]);
  const store = new MemoryGroupSessionStore();
  const result = await runGroupTurn({ groupId: String(MAIN), turnId: "t1", question: "例会几点", userId: "30003", at: "2026-10-19T04:00:00.000Z" }, {
    store, secrets: { get: () => "synthetic-key" }, tools: [], toolsFor: input => createGroupTools({ groupId: input.groupId, userId: input.userId }, { ...groupToolDeps({}), sql: nodeSql(raw) }), streamFn: faux.streamSimple,
  });
  assert.equal(result.text, "周五晚上八点");
  assert.equal(result.privateKnowledge, true);
  assert.equal((await store.find(String(MAIN), "t1"))?.privateKnowledge, true);
  assert.equal(botEntry({ groupId: String(MAIN), userId: "30003", turnId: "t1", text: "周五晚上八点", at: "2026-10-19T04:00:00.000Z", uncertain: false, privateKnowledge: true })?.privateKnowledge, true);
  assert.equal(botEntry({ groupId: String(MAIN), userId: "30003", turnId: "t1", text: "x", at: "2026-10-19T04:00:00.000Z", uncertain: false })?.privateKnowledge, undefined);
});
