import assert from "node:assert/strict";
import test from "node:test";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const { d1Sql } = await import("../src/db/sql.js");
const { fakeD1 } = await import("./fake-d1.js");
const { runCloudTopics, TOPICS_SQL } = await import("../src/topics/cloud-classify.js");
const { APPLIED_CONFIDENCE } = await import("../src/topics/classify.js");
const { TOPIC_CLASSIFIER_MODEL } = await import("../src/topics/model-id.js");
const { planGroupModels } = await import("../src/group-agent/catalog.js");
const { DEEPSEEK_OFFICIAL_PROVIDER, DEEPSEEK_V41_MODEL } = await import("../src/deepseek-official.js");
const { runContentJob, CONTENT_CRONS } = await import("../src/group-agent/content-jobs.js");
type SqlDb = import("../src/db/sql.js").SqlDb;
type SqlStatement = import("../src/db/sql.js").SqlStatement;
type SqlValue = import("../src/db/sql.js").SqlValue;

const CLOUD = 40001, OTHER = 40002;
const NOW = Date.parse("2026-10-15T06:00:00.000Z");
const hex = (seed: string) => crypto.createHash("sha256").update(seed).digest("hex").slice(0, 24);
type Msg = { id: string; t: string; role: "user" | "bot"; speaker: string; text: string; group: number };
const msg = (seed: string, t: string, role: "user" | "bot", speaker: string, text: string, group = CLOUD): Msg => ({ id: hex(seed), t, role, speaker, text, group });

const SEED = [
  { id: "agent-engineering", name: "Agent 工程", intro: "记忆和工具", steps: ["记忆"] },
  { id: "models", name: "大模型", intro: "选型", steps: [] },
];

function migrated(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of fs.readdirSync("gateway/migrations").filter(f => f.endsWith(".sql")).sort()) {
    db.exec(fs.readFileSync(path.join("gateway/migrations", file), "utf8"));
  }
  return db;
}

function putFolders(db: DatabaseSync) {
  SEED.forEach((f, position) => {
    db.prepare("INSERT INTO topic_nodes (id, name, intro, parent_id, position, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')")
      .run(f.id, f.name, f.intro, position);
    f.steps.forEach((stepName, subPos) => {
      db.prepare("INSERT INTO topic_nodes (id, name, intro, parent_id, position, created_at, updated_at) VALUES (?, ?, '', ?, ?, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')")
        .run(`${f.id}-s${subPos}`, stepName, f.id, subPos);
    });
  });
}

function putMessages(db: DatabaseSync, rows: Msg[]) {
  for (const m of rows) {
    db.prepare("INSERT INTO dashboard_messages (id, t, role, speaker, text, group_id) VALUES (?, ?, ?, ?, ?, ?)").run(m.id, m.t, m.role, m.speaker, m.text, m.group);
    db.prepare("INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?, ?, ?, ?, ?)").run(m.id, m.t, m.role, m.speaker, m.text);
  }
}
const putTurn = (db: DatabaseSync, q: string, a: string) => db.prepare("INSERT INTO public_turns (question_id, answer_id, linked_by, context_ids) VALUES (?, ?, 'recorded', '[]')").run(hex(q), hex(a));
const putKnowledge = (db: DatabaseSync, id: string, at: string, topic: string, sources: string[]) =>
  db.prepare("INSERT INTO public_knowledge (id, created_at, kind, topic, summary, confidence, source_ids) VALUES (?, ?, 'discussion', ?, ?, 'high', ?)")
    .run(id, at, topic, `${topic}：先建离线评测集。`, JSON.stringify(sources.map(hex)));

const BASE = [
  msg("q1", "2026-10-14T01:00:00.000Z", "user", "群友1", "agent 的记忆应该怎么分层？"),
  msg("a1", "2026-10-14T01:00:30.000Z", "bot", "bot", "短期上下文和长期记忆分开存。"),
  msg("s1", "2026-10-14T02:00:00.000Z", "user", "群友2", "分享：检索评测先建离线评测集。"),
  msg("b1", "2026-10-14T02:30:00.000Z", "bot", "bot", "（未配对的 bot 发言不归类）"),
  msg("q9", "2026-10-14T03:00:00.000Z", "user", "群友3", "别的群：怎么选向量库？", OTHER),
  msg("a9", "2026-10-14T03:00:30.000Z", "bot", "bot", "看数据量。", OTHER),
];
const LATER = [
  msg("q2", "2026-10-14T05:00:00.000Z", "user", "群友1", "大模型选型看哪些指标？"),
  msg("a2", "2026-10-14T05:00:30.000Z", "bot", "bot", "延迟、价格和长上下文能力。"),
  msg("s2", "2026-10-14T05:10:00.000Z", "user", "群友2", "随便聊聊今天的天气。"),
];
function seedBase(db: DatabaseSync) {
  putMessages(db, BASE);
  putTurn(db, "q1", "a1"); putTurn(db, "q9", "a9");
  putKnowledge(db, "know-1", "2026-10-14T02:10:00.000Z", "检索评测", ["s1"]);
  putKnowledge(db, "know-9", "2026-10-14T03:10:00.000Z", "向量库", ["q9"]);
}
function seedLater(db: DatabaseSync) {
  putMessages(db, LATER);
  putTurn(db, "q2", "a2");
  putKnowledge(db, "know-2", "2026-10-14T05:20:00.000Z", "模型选型", ["q2"]);
}

/** A deterministic classifier: Q&A high, 精华 low, and nothing for ids in `skip` (an invalid answer for that item). */
function model(calls: { system: string; user: string }[], skip: ReadonlySet<string> = new Set()) {
  return async (system: string, user: string) => {
    calls.push({ system, user });
    const items = JSON.parse(user).items as { id: string; kind: string }[];
    return JSON.stringify(items.filter(i => !skip.has(i.id)).map(i => ({
      id: i.id, topicId: i.kind === "qa" ? "agent-engineering" : "models", subId: null, tags: ["评测"], confidence: i.kind === "qa" ? 0.9 : 0.5,
    })));
  };
}
const run = (db: DatabaseSync, generate: (s: string, u: string) => Promise<string>, now = NOW, extra: Record<string, unknown> = {}) =>
  runCloudTopics({ sql: d1Sql(fakeD1(db)), groups: [CLOUD], generate, days: 7, now: () => now, ...extra });
const rows = (db: DatabaseSync, q: string) => (db.prepare(q).all() as Record<string, SqlValue>[]).map(r => ({ ...r }));
const pending = (db: DatabaseSync) => rows(db, "SELECT kind, content_id, attempts FROM topic_classify_queue WHERE status = 'pending' ORDER BY kind, content_id");

test("baseline: the first run records what is public now and calls no model; later only new ids are queued", async () => {
  const db = migrated();
  putFolders(db);
  seedBase(db);
  const calls: { system: string; user: string }[] = [];
  assert.equal((await runCloudTopics({ sql: d1Sql(fakeD1(db)), groups: [], generate: model(calls), days: 7 })).status, "not_configured");
  const first = await run(db, model(calls));
  assert.equal(first.status, "seeded");
  assert.equal(calls.length, 0);
  assert.deepEqual(rows(db, "SELECT kind, content_id FROM topic_classify_queue WHERE status = 'seen' ORDER BY kind, content_id"),
    [{ kind: "discussion", content_id: hex("s1") }, { kind: "knowledge", content_id: "know-1" }, { kind: "qa", content_id: hex("q1") }].sort((a, b) => a.kind.localeCompare(b.kind) || a.content_id.localeCompare(b.content_id)),
    "only cloud items; unpaired bot posts and other groups' items are left out");
  assert.equal((await run(db, model(calls), NOW + 1)).status, "idle");
  assert.equal(calls.length, 0);
  assert.equal(rows(db, "SELECT value FROM kv_state WHERE namespace = 'topic_classify' AND key = 'owner'")[0].value, "cloud");
  assert.equal(rows(db, "SELECT count(*) AS n FROM job_leases WHERE job_name = 'topic_classify'")[0].n, 0, "the lease is released");
});

test("cloud classify: queues new items, applies high confidence, keeps low pending, drops after 3 invalid replies", async () => {
  const db = migrated();
  putFolders(db);
  seedBase(db);
  const skip = new Set([hex("s2")]);
  const cloudCalls: { system: string; user: string }[] = [];
  assert.equal((await run(db, model(cloudCalls, skip))).status, "seeded");
  seedLater(db);
  const result = await run(db, model(cloudCalls, skip), NOW + 1);
  assert.equal(result.status, "ok");
  assert.deepEqual({ queued: result.queued, assigned: result.assigned, waiting: result.waiting, calls: result.calls }, { queued: 3, assigned: 2, waiting: 1, calls: 1 });
  assert.ok(cloudCalls[0].user.includes(hex("q2")) && !cloudCalls[0].user.includes(hex("q1")), "history is not classified");

  const cloudRows = rows(db, "SELECT kind, content_id, topic_id, sub_id, tags, status, model, confidence FROM topic_labels WHERE source = 'model' ORDER BY kind, content_id");
  assert.equal(cloudRows.length, 2);
  assert.deepEqual(cloudRows.map(r => [r.kind, r.status, r.model]), [["knowledge", "pending", TOPIC_CLASSIFIER_MODEL], ["qa", "applied", TOPIC_CLASSIFIER_MODEL]]);
  assert.ok(0.5 < APPLIED_CONFIDENCE && 0.9 >= APPLIED_CONFIDENCE);
  assert.deepEqual(rows(db, "SELECT kind, content_id, topic_id, sub_id FROM topic_labels WHERE status = 'applied'"), [{ kind: "qa", content_id: hex("q2"), topic_id: "agent-engineering", sub_id: null }],
    "only the applied row is active; the pending one waits for an admin");
  assert.deepEqual(pending(db), [{ kind: "qa", content_id: hex("s2"), attempts: 1 }]);

  for (const step of [2, 3]) await run(db, model(cloudCalls, skip), NOW + step);
  assert.deepEqual(pending(db), []);
});

test("a human row is never overwritten; an unreadable reply or a failed call leaves the queue alone", async () => {
  const db = migrated();
  putFolders(db);
  seedBase(db);
  await run(db, model([]));
  seedLater(db);
  db.prepare("INSERT INTO topic_labels (kind, content_id, topic_id, sub_id, tags, status, source, model, confidence, locked, updated_at) VALUES ('knowledge', 'know-2', 'agent-engineering', NULL, '[]', 'applied', 'human', NULL, NULL, 1, '2026-10-14T00:00:00.000Z')").run();
  const before = await run(db, async () => "这不是 JSON", NOW + 1);
  assert.deepEqual({ status: before.status, reason: before.reason, calls: before.calls }, { status: "error", reason: "invalid_json", calls: 1 });
  assert.deepEqual(pending(db), [hex("q2"), hex("s2")].sort().map(id => ({ kind: "qa", content_id: id, attempts: 0 })));
  const failed = await run(db, async () => { throw new Error("upstream 503"); }, NOW + 2);
  assert.equal(failed.reason, "model_error");
  assert.equal(pending(db).length, 2);
  const ok = await run(db, async (_s, u) => JSON.stringify((JSON.parse(u).items as { id: string }[]).map(i => ({ id: i.id, topicId: "models", subId: null, tags: [], confidence: 0.95 }))), NOW + 3);
  assert.equal(ok.assigned, 2);
  assert.deepEqual(rows(db, "SELECT topic_id, source, locked FROM topic_labels WHERE kind = 'knowledge' AND content_id = 'know-2'"), [{ topic_id: "agent-engineering", source: "human", locked: 1 }]);
  assert.deepEqual(pending(db), []);
});

test("ids no longer public leave the queue; no catalog means no call; one run at a time", async () => {
  const db = migrated();
  seedBase(db);
  await run(db, model([]));
  seedLater(db);
  const noFolders = await run(db, model([]), NOW + 1);
  assert.equal(noFolders.status, "no_folders");
  assert.equal(pending(db).length, 3);
  putFolders(db);
  db.prepare("DELETE FROM public_turns WHERE question_id = ?").run(hex("q2"));
  db.prepare("DELETE FROM public_messages WHERE id IN (?, ?)").run(hex("q2"), hex("a2"));
  db.prepare("DELETE FROM public_knowledge WHERE id = 'know-2'").run();
  const calls: { system: string; user: string }[] = [];
  const result = await run(db, model(calls), NOW + 2);
  assert.equal(result.assigned, 1);
  assert.ok(!calls[0].user.includes(hex("q2")) && calls[0].user.includes(hex("s2")));
  assert.deepEqual(pending(db), []);

  db.prepare("INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at) VALUES ('topic_classify', 'other', ?, NULL, ?)").run(NOW + 60_000, new Date(NOW).toISOString());
  assert.equal((await run(db, model([]), NOW + 3)).status, "locked");
  assert.notEqual((await run(db, model([]), NOW + 120_000)).status, "locked", "an expired lease is taken over");
});

test("classifier model: one DeepSeek tier with an empty backup is that tier only (#960 picks the tiers); the cron runs only when listed", async () => {
  const plan = planGroupModels({ selected: { provider: DEEPSEEK_OFFICIAL_PROVIDER, id: DEEPSEEK_V41_MODEL }, backup: [], text: "x", images: 0 });
  assert.deepEqual(plan.attempts.map(m => [m.provider, m.id]), [[DEEPSEEK_OFFICIAL_PROVIDER, DEEPSEEK_V41_MODEL]]);
  assert.equal(CONTENT_CRONS["*/10 * * * *"], "topics");
  const logs: string[] = [];
  assert.equal(await runContentJob("topics", { CLOUD_CONTENT: "knowledge,entries" } as any, e => logs.push(e)), undefined);
  assert.deepEqual(logs, []);
});

const ALLOWED_SCANS = new Set<string>([TOPICS_SQL.pending, TOPICS_SQL.folders]);

type Plan = { sql: string; steps: string[] };
function recorder(sql: SqlDb, db: DatabaseSync, plans: Map<string, Plan>): SqlDb {
  const record = (text: string, values: SqlValue[]) => {
    if (!plans.has(text)) plans.set(text, { sql: text, steps: (db.prepare(`EXPLAIN QUERY PLAN ${text}`).all(...values) as { detail: string }[]).map(r => r.detail) });
  };
  type Rec = SqlStatement & { inner: SqlStatement; text: string; values: SqlValue[] };
  const wrap = (inner: SqlStatement, text: string, values: SqlValue[] = []): Rec => ({
    inner, text, values,
    bind: (...v: SqlValue[]) => wrap(inner.bind(...v), text, v),
    first: () => { record(text, values); return inner.first(); },
    all: () => { record(text, values); return inner.all(); },
    run: () => { record(text, values); return inner.run(); },
  });
  return {
    prepare: text => wrap(sql.prepare(text), text),
    batch: statements => { for (const s of statements) record((s as Rec).text, (s as Rec).values); return sql.batch(statements.map(s => (s as Rec).inner)); },
  };
}

test("query plans: every statement of the topic job uses an index", async () => {
  const db = migrated();
  const plans = new Map<string, Plan>();
  const sql = recorder(d1Sql(fakeD1(db)), db, plans);
  putFolders(db);
  seedBase(db);
  const go = (generate: (s: string, u: string) => Promise<string>, now: number) => runCloudTopics({ sql, groups: [CLOUD], generate, days: 7, now: () => now });
  await go(model([]), NOW);
  seedLater(db);
  db.prepare("INSERT INTO topic_labels (kind, content_id, topic_id, sub_id, tags, status, source, model, confidence, locked, updated_at) VALUES ('knowledge', 'know-2', 'models', NULL, '[]', 'applied', 'human', NULL, NULL, 1, '2026-10-14T00:00:00.000Z')").run();
  await go(model([], new Set([hex("s2")])), NOW + 1);
  await go(async () => "x", NOW + 2);
  if (process.env.PRINT_PLANS) for (const p of plans.values()) console.log(`${p.sql}\n  ${p.steps.join("\n  ")}\n`);
  const texts = [...plans.keys()];
  for (const needed of [TOPICS_SQL.lease, TOPICS_SQL.unlease, TOPICS_SQL.knowledgeSince, TOPICS_SQL.seen(1).split(" IN ")[0], TOPICS_SQL.putSeen, TOPICS_SQL.putPending,
    TOPICS_SQL.setAttempts, TOPICS_SQL.markSeen, TOPICS_SQL.assigned(1).split(" IN ")[0], TOPICS_SQL.putLabel,
    "FROM topic_classify_queue WHERE"]) {
    assert.ok(texts.some(k => k.includes(needed)), needed);
  }
  const scans = [...plans.values()].flatMap(p => p.steps.filter(s => /^SCAN /.test(s) && !/^SCAN CONSTANT ROW/.test(s) && !/^SCAN \d+-ROW VALUES CLAUSE$/.test(s)).map(s => ({ sql: p.sql, step: s })))
    .filter(s => !ALLOWED_SCANS.has(s.sql));
  assert.deepEqual(scans, []);
});

// #1334: published answers whose source Q&A sits in no folder are swept in, whatever their age.
const putAnswer = (db: DatabaseSync, id: string, sources: string[], extra: { status?: string; topicId?: string | null } = {}) => {
  db.prepare("INSERT INTO entries (id, title, conclusion, points, type, topic_id, as_of, status, created_at, updated_at) VALUES (?, ?, '结论', '[]', 'method', ?, '2026-09-01', ?, '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z')")
    .run(id, `答案 ${id}`, extra.topicId ?? null, extra.status ?? "published");
  for (const s of sources) db.prepare("INSERT INTO entry_sources (entry_id, source_id) VALUES (?, ?)").run(id, hex(s));
};

test("answer sweep (#1334): old published answers get a folder; own-topic, draft and already placed ones are left alone", async () => {
  const db = migrated();
  putFolders(db);
  // q1/a1 and q2/a2 are older than the 7-day window; q3 already has an applied row.
  putMessages(db, [
    msg("q1", "2026-08-01T01:00:00.000Z", "user", "群友1", "agent 的记忆应该怎么分层？"), msg("a1", "2026-08-01T01:00:30.000Z", "bot", "bot", "短期上下文和长期记忆分开存。"),
    msg("q2", "2026-08-02T01:00:00.000Z", "user", "群友2", "大模型选型看哪些指标？"), msg("a2", "2026-08-02T01:00:30.000Z", "bot", "bot", "延迟、价格和长上下文能力。"),
    msg("q3", "2026-08-03T01:00:00.000Z", "user", "群友3", "怎么写评测集？"), msg("a3", "2026-08-03T01:00:30.000Z", "bot", "bot", "从真实问题里抽样。"),
    msg("q4", "2026-08-04T01:00:00.000Z", "user", "群友4", "草稿答案的问题"), msg("a4", "2026-08-04T01:00:30.000Z", "bot", "bot", "略。"),
  ]);
  for (const n of ["1", "2", "3", "4"]) putTurn(db, `q${n}`, `a${n}`);
  putAnswer(db, "ans-1", ["q1"]); putAnswer(db, "ans-2", ["q2"]); putAnswer(db, "ans-3", ["q3"]);
  putAnswer(db, "ans-4", ["q4"], { status: "draft" });
  db.prepare("INSERT INTO topic_labels (kind, content_id, topic_id, sub_id, tags, status, source, model, confidence, locked, updated_at) VALUES ('qa', ?, 'models', NULL, '[]', 'applied', 'human', NULL, NULL, 1, '2026-09-01T00:00:00.000Z')").run(hex("q3"));
  const calls: { system: string; user: string }[] = [];
  assert.equal((await run(db, model(calls))).status, "seeded", "the first run is the baseline and calls no model");
  assert.equal(calls.length, 0);
  const swept = await run(db, model(calls), NOW + 1);
  assert.equal(swept.status, "ok");
  assert.equal(swept.assigned, 2);
  assert.deepEqual((JSON.parse(calls[0].user).items as { id: string }[]).map(i => i.id).sort(), [hex("q1"), hex("q2")].sort());
  assert.deepEqual(rows(db, "SELECT content_id, topic_id FROM topic_labels WHERE kind = 'qa' ORDER BY content_id"),
    [hex("q1"), hex("q2"), hex("q3")].sort().map(id => ({ content_id: id, topic_id: id === hex("q3") ? "models" : "agent-engineering" })));
  assert.equal((await run(db, model(calls), NOW + 2)).status, "idle", "nothing is swept twice");
  assert.equal(calls.length, 1);
});

test("answer sweep (#1334): a source the model keeps skipping is tried three times, then left for 「未归类」 and not queued again", async () => {
  const db = migrated();
  putFolders(db);
  putMessages(db, [msg("q1", "2026-08-01T01:00:00.000Z", "user", "群友1", "随便聊聊天气"), msg("a1", "2026-08-01T01:00:30.000Z", "bot", "bot", "好的。")]);
  putTurn(db, "q1", "a1");
  putAnswer(db, "ans-1", ["q1"]);
  const calls: { system: string; user: string }[] = [];
  await run(db, model(calls));
  const skip = new Set([hex("q1")]);
  for (let i = 1; i <= 3; i++) assert.equal((await run(db, model(calls, skip), NOW + i)).status, "ok");
  assert.equal(calls.length, 3);
  assert.deepEqual(pending(db), []);
  assert.equal((await run(db, model(calls, skip), NOW + 4)).status, "idle");
  assert.equal(calls.length, 3, "no fourth call");
  assert.equal(rows(db, "SELECT count(*) AS n FROM topic_labels")[0].n, 0, "the answer has no folder row: it is 「未归类」");
});

test("answer sweep (#1334): a failed model call is not a publishing failure and the sources wait for the next run", async () => {
  const db = migrated();
  putFolders(db);
  putMessages(db, [msg("q1", "2026-08-01T01:00:00.000Z", "user", "群友1", "agent 的记忆应该怎么分层？"), msg("a1", "2026-08-01T01:00:30.000Z", "bot", "bot", "分开存。")]);
  putTurn(db, "q1", "a1");
  putAnswer(db, "ans-1", ["q1"]);
  await run(db, model([]));
  const failed = await run(db, async () => { throw new Error("upstream 503"); }, NOW + 1);
  assert.equal(failed.status, "error");
  assert.equal(rows(db, "SELECT status FROM entries WHERE id = 'ans-1'")[0].status, "published", "the answer stays published");
  assert.equal(pending(db).length, 1);
  assert.equal((await run(db, model([]), NOW + 2)).assigned, 1);
});

// #1430: a source that is not public yet is retried after a delay (bounded), and the sweep has no age limit.
const HOUR = 3_600_000;
test("answer sweep (#1430): a source not public yet is read again after 1h, 6h, 24h, then picked up when it appears", async () => {
  const db = migrated();
  putFolders(db);
  putAnswer(db, "ans-1", ["q1"]);
  const calls: { system: string; user: string }[] = [];
  await run(db, model(calls));
  assert.equal((await run(db, model(calls), NOW + 1)).queued, 0, "miss 1: the source is not public");
  assert.equal((await run(db, model(calls), NOW + HOUR / 2)).queued, 0, "inside the delay it is not read at all");
  putMessages(db, [msg("q1", "2026-08-01T01:00:00.000Z", "user", "群友1", "agent 的记忆应该怎么分层？"), msg("a1", "2026-08-01T01:00:30.000Z", "bot", "bot", "分开存。")]);
  putTurn(db, "q1", "a1");
  assert.equal((await run(db, model(calls), NOW + HOUR / 2 + 1)).queued, 0, "the delay has not passed, so the public source is not seen yet");
  const retried = await run(db, model(calls), NOW + HOUR + 2);
  assert.equal(retried.queued, 1);
  assert.equal(retried.assigned, 1);
  assert.deepEqual(rows(db, "SELECT content_id FROM topic_classify_queue WHERE content_id LIKE 'sweepmiss%'"), [], "the miss marker is gone");
  assert.equal((await run(db, model(calls), NOW + 30 * HOUR)).status, "idle");
});

test("answer sweep (#1430): a source that never appears is given up after the last retry and not read again", async () => {
  const db = migrated();
  putFolders(db);
  putAnswer(db, "ans-1", ["q1"]);
  await run(db, model([]));
  const misses = () => rows(db, "SELECT content_id FROM topic_classify_queue WHERE content_id LIKE 'sweepmiss%'").map(r => String(r.content_id).replace(/@\d+/, ""));
  await run(db, model([]), NOW + 1);
  assert.deepEqual(misses(), [`sweepmiss1:${hex("q1")}`]);
  await run(db, model([]), NOW + HOUR + 2);
  assert.deepEqual(misses(), [`sweepmiss2:${hex("q1")}`]);
  await run(db, model([]), NOW + 7 * HOUR + 3);
  assert.deepEqual(misses(), [`sweepmiss3:${hex("q1")}`]);
  await run(db, model([]), NOW + 32 * HOUR);
  assert.deepEqual(misses(), []);
  // Now public, but the retries are used up: it is not read again.
  putMessages(db, [msg("q1", "2026-08-01T01:00:00.000Z", "user", "群友1", "agent 的记忆应该怎么分层？"), msg("a1", "2026-08-01T01:00:30.000Z", "bot", "bot", "分开存。")]);
  putTurn(db, "q1", "a1");
  const late = await run(db, model([]), NOW + 90 * 24 * HOUR);
  assert.equal(late.queued, 0);
  assert.equal(late.status, "idle");
});

test("answer sweep (#1430): a source older than 400 days is swept too", async () => {
  const db = migrated();
  putFolders(db);
  putMessages(db, [msg("q1", "2024-01-01T01:00:00.000Z", "user", "群友1", "agent 的记忆应该怎么分层？"), msg("a1", "2024-01-01T01:00:30.000Z", "bot", "bot", "分开存。")]);
  putTurn(db, "q1", "a1");
  putAnswer(db, "ans-1", ["q1"]);
  await run(db, model([]));
  const swept = await run(db, model([]), NOW + 1);
  assert.equal(swept.assigned, 1);
  assert.equal(rows(db, "SELECT topic_id FROM topic_labels")[0].topic_id, "agent-engineering");
});

// #1430 P2: the scan used to read the 400 smallest source ids; sources given up (or waiting out a retry) sat in that
// window forever and the later ones were never reached.
const FILLER = 400;
const fillerId = (n: number) => `0000${String(n).padStart(20, "0")}`;
function putFillers(db: DatabaseSync, mark: (id: string) => string) {
  for (let n = 0; n < FILLER; n++) {
    db.prepare("INSERT INTO entries (id, title, conclusion, points, type, topic_id, as_of, status, created_at, updated_at) VALUES (?, ?, '结论', '[]', 'method', NULL, '2026-09-01', 'published', '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z')")
      .run(`filler-${n}`, `占位 ${n}`);
    db.prepare("INSERT INTO entry_sources (entry_id, source_id) VALUES (?, ?)").run(`filler-${n}`, fillerId(n));
    db.prepare("INSERT INTO topic_classify_queue (kind, content_id, status, attempts, updated_at) VALUES ('knowledge', ?, 'seen', 0, '2026-09-01T00:00:00.000Z')").run(mark(fillerId(n)));
  }
}
const lateSource = (db: DatabaseSync) => {
  assert.ok(hex("q1") > fillerId(FILLER), "the real source sorts after the fillers");
  putMessages(db, [msg("q1", "2026-08-01T01:00:00.000Z", "user", "群友1", "agent 的记忆应该怎么分层？"), msg("a1", "2026-08-01T01:00:30.000Z", "bot", "bot", "分开存。")]);
  putTurn(db, "q1", "a1");
  putAnswer(db, "ans-1", ["q1"]);
};

test("answer sweep (#1430): 400 given-up sources at the front of the id order do not starve a later source", async () => {
  const db = migrated();
  putFolders(db);
  putFillers(db, id => `sweep:${id}`);
  lateSource(db);
  await run(db, model([]));
  const r = await run(db, model([]), NOW + 1);
  assert.equal(r.assigned, 1);
  assert.equal(rows(db, `SELECT topic_id FROM topic_labels WHERE content_id = '${hex("q1")}'`)[0].topic_id, "agent-engineering");
});

test("answer sweep (#1430): 400 sources still waiting out a retry delay do not starve a later source either", async () => {
  const db = migrated();
  putFolders(db);
  putFillers(db, id => `sweepmiss1@${NOW}:${id}`);
  lateSource(db);
  await run(db, model([]));
  const r = await run(db, model([]), NOW + 1);
  assert.equal(r.assigned, 1);
  assert.equal(rows(db, "SELECT count(*) AS n FROM topic_classify_queue WHERE content_id LIKE 'sweepmiss1@%'")[0].n, FILLER, "the waiting ones are left alone");
});
