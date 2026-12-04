// #334 step 2: review state in D1 (0015) and the public projection built by the group Worker's cloud review job.
// Synthetic ids and text only.
import assert from "node:assert/strict";
import test from "node:test";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SECRET = "synthetic-pseudonym-secret-0123456789";
const { d1Sql } = await import("../src/db/sql.js");
const { fakeD1 } = await import("./fake-d1.js");
const { POLICY, reviewHashAsync, reviewHashMaterial } = await import("../src/dashboard/review-core.js");
const { messageIdAsync, storeDayOf } = await import("../src/dashboard/message-rules.js");
const { runCloudReview, clearRawCache, windowDays, SQL, qaCodes } = await import("../src/dashboard/cloud-projection.js");
const { GroupIngest } = await import("../src/group-agent/ingest.js");
const { MemorySegmentBucket } = await import("./helpers/memory-bucket.js");
const { r2SegmentBucket, cloudGroupPrefix } = await import("../src/sessions/r2-segments.js");
const { reviewJobMode, contentNames } = await import("../src/group-agent/review-job.js");
const { ftsBody } = await import("../src/web-agent/corpus-row.js");
type SqlDb = import("../src/db/sql.js").SqlDb;
type SqlStatement = import("../src/db/sql.js").SqlStatement;
type SqlValue = import("../src/db/sql.js").SqlValue;
type SessionEntry = import("../src/session-types.js").SessionEntry;

const PUBLIC = 20002;
const A = 30003, B = 30004;
const NOW = Date.parse("2026-10-15T06:00:00.000Z");
const ANSWER = "缓存要按输入的哈希做键，检索结果和模型输出分开存；依赖的文档版本一变就让对应条目失效，再配一个较短的过期时间兜底，避免旧答案长期留在线上，这样 agent 的上下文也更稳定。";
const REFERENCE = "分享一篇检索增强生成的工程实践总结：先做离线评测集，再按召回率和延迟两个指标迭代分块策略，最后把缓存放在向量检索之前，线上延迟大约降低一半，答案质量保持稳定，评测集每周随真实问题更新一次，避免指标和用户体验脱节。";

const row = (t: string, role: "user" | "bot", userId: number, text: string, turnId?: string): SessionEntry =>
  ({ t, kind: "group", role, groupId: PUBLIC, userId, text, ...(turnId ? { turnId } : {}) }) as SessionEntry;
const RAW: SessionEntry[] = [
  row("2026-09-20T02:00:00.000Z", "user", B, REFERENCE.replace("分享一篇", "旧的分享：一篇")),
  row("2026-10-13T02:00:00.000Z", "user", A, "请问 agent 的上下文缓存应该怎么设计，才能避免每次都重新计算昂贵的检索结果？", "101"),
  row("2026-10-13T02:00:30.000Z", "bot", A, ANSWER, "101"),
  row("2026-10-13T02:01:30.000Z", "user", A, "继续", "104"),
  row("2026-10-13T02:02:00.000Z", "bot", A, `${ANSWER} 另外，评测时把缓存命中率单独记下来。`, "104"),
  row("2026-10-13T03:00:00.000Z", "user", B, "拒绝样例：模型推理时如何控制并发数量，防止 API 调用超出限额？", "102"),
  row("2026-10-13T03:00:30.000Z", "bot", B, `并发用令牌桶控制，${ANSWER}`, "102"),
  row("2026-10-13T04:00:00.000Z", "user", B, REFERENCE),
  row("2026-10-13T05:00:00.000Z", "user", A, "我的邮箱是 someone@real-mail.net，QQ号 123456789，有问题联系我", "105"),
  row("2026-10-13T05:10:00.000Z", "user", B, "哈哈"),
  row("2026-10-14T01:00:00.000Z", "user", A, "工具调用失败后，agent 应该怎样重试才不会重复执行有副作用的操作？", "103"),
  row("2026-10-14T01:00:30.000Z", "bot", A, `有副作用的工具先写幂等键，${ANSWER}`, "103"),
  row("2026-10-14T06:00:00.000Z", "user", A, REFERENCE),
];
const [Q1, A1, Q2, A2, Q3] = await Promise.all([RAW[1], RAW[2], RAW[5], RAW[6], RAW[10]].map(e => messageIdAsync(e as any)));
const idOf = (e: SessionEntry) => messageIdAsync(e as any);

// The mock model: rejects any unit whose text carries the marker, accepts the rest.
const verdicts = async (_system: string, prompt: string) => JSON.stringify((JSON.parse(prompt) as { id: string; messages: { text: string }[] }[]).map(u => ({
  id: u.id, decision: u.messages.some(m => m.text.includes("拒绝样例")) ? "reject" : "accept", reason: "synthetic fixture",
})));

function migrated(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const file of fs.readdirSync("gateway/migrations").filter(f => f.endsWith(".sql")).sort()) db.exec(fs.readFileSync(path.join("gateway/migrations", file), "utf8"));
  return db;
}

/** A Workers R2 binding over a Map: list honours prefix, startAfter and pages of two keys; put honours onlyIf. */
function fakeR2() {
  const objects = new Map<string, { bytes: Uint8Array; meta: Record<string, string> }>();
  let gets = 0;
  return {
    objects,
    get gets() { return gets; },
    async head(key: string) { const o = objects.get(key); return o ? { size: o.bytes.byteLength, customMetadata: o.meta } : null; },
    async put(key: string, value: Uint8Array, options?: any) {
      if (options?.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) return null;
      objects.set(key, { bytes: Uint8Array.from(value), meta: options?.customMetadata ?? {} });
      return {};
    },
    async get(key: string) { gets++; const o = objects.get(key); return o ? { arrayBuffer: async () => o.bytes.slice().buffer } : null; },
    async list({ prefix, startAfter, cursor }: { prefix: string; startAfter?: string; cursor?: string }) {
      const keys = [...objects.keys()].filter(k => k.startsWith(prefix) && (!startAfter || k > startAfter)).sort();
      const start = cursor ? Number(cursor) : 0;
      const page = keys.slice(start, start + 2);
      const truncated = start + 2 < keys.length;
      return { objects: page.map(key => ({ key })), truncated, ...(truncated ? { cursor: String(start + 2) } : {}) };
    },
  };
}

/** The cloud segments of RAW, the way the group object writes them: one part per store-calendar day. */
function cloudBucket() {
  const r2 = fakeR2();
  const byDay = new Map<string, string>();
  for (const e of RAW) byDay.set(storeDayOf(e.t), (byDay.get(storeDayOf(e.t)) ?? "") + JSON.stringify(e) + "\n");
  for (const [day, text] of byDay) {
    const bytes = new TextEncoder().encode(text);
    const sha = crypto.createHash("sha256").update(bytes).digest("hex");
    r2.objects.set(`${cloudGroupPrefix(PUBLIC)}sessions/${day}/part-1-${sha}.jsonl`, { bytes, meta: { sha256: sha } });
  }
  return r2;
}

const rows = (db: DatabaseSync, query: string) => db.prepare(query).all().map(r => ({ ...r }));
const sortBy = <T>(list: T[], key: (x: T) => string) => [...list].sort((a, b) => key(a).localeCompare(key(b)));

function cloudTables(db: DatabaseSync) {
  return {
    messages: rows(db, "SELECT id, t, role, speaker, text FROM public_messages ORDER BY id"),
    knowledge: rows(db, "SELECT id, created_at, kind, topic, summary, confidence, source_ids FROM public_knowledge ORDER BY id"),
    turns: rows(db, "SELECT question_id, answer_id, linked_by, context_ids FROM public_turns ORDER BY question_id"),
    queue: sortBy(rows(db, "SELECT kind, id, payload, approved FROM review_candidates") as { kind: string; id: string }[], r => `${r.kind}:${r.id}`),
  };
}

async function cloudDb(_withDecisions = false) {
  const db = migrated();
  const sql = d1Sql(fakeD1(db));
  const ingest = new GroupIngest({ sql, bucket: new MemorySegmentBucket(), secret: SECRET, dashboardGroups: [PUBLIC] });
  await ingest.ingest(RAW as any);
  for (const id of [Q2, A2]) db.prepare("INSERT INTO review_overrides (kind, id, approved, source, updated_at) VALUES ('message', ?, 1, 'approval', '2026-10-15T00:00:00.000Z')").run(id);
  db.prepare("INSERT INTO review_overrides (kind, id, approved, source, updated_at) VALUES ('message', ?, 0, 'override', '2026-10-15T00:00:00.000Z')").run(Q3);
  const speaker = (db.prepare("SELECT speaker FROM dashboard_messages WHERE id = ?").get(Q1) as { speaker: string }).speaker;
  const sourceRefs = JSON.stringify([{ id: Q1, t: RAW[1].t, speaker }, { id: A1, t: RAW[2].t, speaker: "bot" }]);
  db.prepare("INSERT INTO dashboard_knowledge_items (id, created_at, kind, topic, summary, confidence, source_refs) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    "k-cache", "2026-10-13T09:00:00.000Z", "qa", "上下文缓存怎么设计",
    "按输入哈希做缓存键，检索结果与模型输出分开存放；文档版本变化时让条目失效，并设置较短的过期时间兜底，避免旧答案长期留在线上。",
    "high", sourceRefs,
  );
  db.prepare("INSERT INTO dashboard_knowledge_sources (message_id, item_id) VALUES (?, ?)").run(Q1, "k-cache");
  db.prepare("INSERT INTO dashboard_knowledge_sources (message_id, item_id) VALUES (?, ?)").run(A1, "k-cache");
  return { db, sql };
}
const logs: string[] = [];
const options = (sql: SqlDb, bucket: ReturnType<typeof fakeR2>, review: boolean, days = 31, qa = false) => ({
  sql, bucket, groups: [PUBLIC], days, zone: "Asia/Shanghai", now: () => NOW, ...(qa ? { qa: true } : {}),
  ...(review ? { review: { generate: verdicts, model: { provider: "mock", id: "fixture" } } } : {}),
  log: (event: string, data: Record<string, unknown>) => logs.push(JSON.stringify({ event, ...data })),
});

test("review hash: stable sha256 over POLICY and unit", async () => {
  const unit = { id: "x", kind: "standalone" as const, messages: [] };
  const mat = reviewHashMaterial(unit);
  assert.equal(mat, JSON.stringify({ policy: POLICY, unit }));
  assert.equal(await reviewHashAsync(unit), crypto.createHash("sha256").update(mat).digest("hex"));
});

test("review build: approvals keep rejected Q/A, overrides hide Q3, knowledge and follow-up context reach public tables", async () => {
  clearRawCache();
  const { db, sql } = await cloudDb();
  const result = await runCloudReview(options(sql, cloudBucket(), true));
  assert.equal(result.status, "built");
  assert.equal(result.review, "ok");
  const cloud = cloudTables(db);
  assert.ok(cloud.messages.some(m => m.id === Q2), "human approval keeps the rejected Q/A");
  assert.ok(!cloud.messages.some(m => m.id === Q3), "the override hides Q3");
  assert.equal(cloud.knowledge.length, 1);
  assert.ok(cloud.turns.some(t => JSON.parse(String(t.context_ids)).length === 2), "the follow-up keeps its context");
  assert.ok(cloud.messages.length > 0);
  const decided = rows(db, "SELECT unit_id, decision, provider FROM dashboard_review_decisions ORDER BY unit_id") as { unit_id: string; decision: string; provider: string }[];
  assert.ok(decided.length > 0 && decided.every(d => d.provider === "mock"));
  assert.ok((rows(db, "SELECT count(*) AS n FROM review_audit")[0] as { n: number }).n >= decided.length, "decisions reach the automation page");
  const state = JSON.parse(String((rows(db, "SELECT value FROM kv_state WHERE namespace = 'dashboard_review' AND key = 'review_state'")[0] as { value: string }).value));
  assert.equal(state.lastSlot, "2026-10-15:14");
  assert.equal(state.decisions, undefined, "decisions live in their own table");
});

test("#1001 sealed days: one part per message, then the day objects of seal-days.ts: the same projection, one read per sealed day", async () => {
  // As the group Worker writes them: one part per message (sequence 1..N per store day).
  const perMessage = () => {
    const r2 = fakeR2();
    const seq = new Map<string, number>();
    for (const e of RAW) {
      const day = storeDayOf(e.t), n = (seq.get(day) ?? 0) + 1;
      seq.set(day, n);
      const bytes = new TextEncoder().encode(JSON.stringify(e) + "\n");
      const sha = crypto.createHash("sha256").update(bytes).digest("hex");
      r2.objects.set(`${cloudGroupPrefix(PUBLIC)}sessions/${day}/part-${n}-${sha}.jsonl`, { bytes, meta: { sha256: sha } });
    }
    return { r2, seq };
  };
  clearRawCache();
  const parts = perMessage();
  const plain = await cloudDb(true);
  assert.equal((await runCloudReview(options(plain.sql, parts.r2, false))).status, "built");
  const partReads = parts.r2.gets;
  assert.equal(partReads, RAW.length, "one read per message");

  clearRawCache();
  const sealed = perMessage();
  const { sealCloudDays } = await import("../src/group-agent/seal-days.js");
  // Seal every day before NOW's store day; a late part arrives after the seal of the busiest day.
  assert.equal((await sealCloudDays({ SESSION_BUCKET: sealed.r2 as any, CLOUD_GROUPS: `${PUBLIC}` }, NOW, () => {})).failed, 0);
  const busiest = [...sealed.seq].sort((a, b) => b[1] - a[1])[0][0];
  assert.ok([...sealed.r2.objects.keys()].some(k => k.includes(`/history/${busiest}/`)), "the busiest day is sealed");
  const late = row(`${busiest}T09:59:00.000Z`, "user", B, "晚到的一条消息，在封存之后才写进分段。");
  const lateBytes = new TextEncoder().encode(JSON.stringify(late) + "\n");
  const lateSha = crypto.createHash("sha256").update(lateBytes).digest("hex");
  const lateKey = `${cloudGroupPrefix(PUBLIC)}sessions/${busiest}/part-${sealed.seq.get(busiest)! + 1}-${lateSha}.jsonl`;
  const withLate = perMessage();
  withLate.r2.objects.set(lateKey, { bytes: lateBytes, meta: { sha256: lateSha } });
  sealed.r2.objects.set(lateKey, { bytes: lateBytes, meta: { sha256: lateSha } });
  clearRawCache();
  const reference = await cloudDb(true);
  assert.equal((await runCloudReview(options(reference.sql, withLate.r2, false))).status, "built");
  clearRawCache();
  const before = sealed.r2.gets;
  const cloud = await cloudDb(true);
  assert.equal((await runCloudReview(options(cloud.sql, sealed.r2, false))).status, "built");
  assert.deepEqual(cloudTables(cloud.db), cloudTables(reference.db), "sealed days give the same public rows as their parts");
  const sealedDays = [...sealed.r2.objects.keys()].filter(k => k.includes("/history/")).length;
  assert.ok(sealedDays > 0);
  assert.ok(sealed.r2.gets - before < RAW.length, `fewer reads (${sealed.r2.gets - before}) than one per message (${RAW.length + 1})`);
});

test("no QQ number, email or group number in the public or review tables, and none in the job's log lines", async () => {
  clearRawCache();
  logs.length = 0;
  const { db, sql } = await cloudDb(true);
  await runCloudReview(options(sql, cloudBucket(), true));
  const tables = ["public_messages", "public_knowledge", "public_turns", "review_candidates", "review_audit", "review_overrides", "dashboard_review_decisions", "dashboard_knowledge_items", "dashboard_knowledge_sources", "kv_state", "job_leases", "projection_revisions"];
  const dump = tables.map(t => JSON.stringify(rows(db, `SELECT * FROM ${t}`))).join("\n") + logs.join("\n");
  for (const secret of [String(A), String(B), String(PUBLIC), "123456789", "someone@real-mail.net", "real-mail"]) assert.equal(dump.includes(secret), false, `no ${secret.length}-char identifier`);
  assert.ok(logs.length && logs.every(line => !/"(text|id|group)"/.test(line)));
});

test("idempotent and incremental: unchanged inputs skip, a revision rebuilds without writes, a new message writes only its rows", async () => {
  clearRawCache();
  const { db, sql } = await cloudDb(true);
  const r2 = cloudBucket();
  assert.equal((await runCloudReview(options(sql, r2, true))).status, "built");
  const gets = r2.gets;
  assert.equal((await runCloudReview(options(sql, r2, true))).status, "unchanged");
  await sql.prepare("INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('dashboard_review', 'revision', 'x', '2026-10-15T00:00:00.000Z') ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run();
  const again = await runCloudReview(options(sql, r2, true));
  assert.deepEqual({ status: again.status, written: again.written, deleted: again.deleted }, { status: "built", written: 0, deleted: 0 });
  assert.equal(r2.gets, gets, "immutable segments come from the cache");
  // A new message through the group object's real ingest path.
  const ingest = new GroupIngest({ sql, bucket: r2SegmentBucket(r2), secret: SECRET, dashboardGroups: [PUBLIC] });
  const fresh = row("2026-10-15T05:00:00.000Z", "user", B, REFERENCE.replace("分享一篇", "再分享一篇"));
  await ingest.ingest([fresh as any]);
  const before = cloudTables(db);
  const same = await runCloudReview(options(sql, r2, true));
  assert.equal(same.review, "cached_slot", "a slot that completed waits for the next one, like the bot");
  const next = await runCloudReview({ ...options(sql, r2, true), now: () => NOW + 3_600_000 });
  assert.equal(next.status, "built");
  const after = cloudTables(db);
  const freshId = await idOf(fresh);
  assert.ok(after.messages.some(m => m.id === freshId), "reviewed and published");
  assert.equal(next.deleted, 0);
  assert.equal(next.written, 2, "one public message, its review row");
  assert.deepEqual(after.turns, before.turns);
  assert.equal(r2.gets, gets + 1, "only the new segment is read, once");
});

/** #1172 第 2 步: `rawRows` in D1 group_messages (0050) as the backfill writes them, and the group's 0051 flag. */
async function withGroupMessages(cloud: { db: DatabaseSync; sql: SqlDb }, complete = true, rawRows: SessionEntry[] = RAW) {
  const { rowStatements, writeStatements } = await import("../src/group-agent/group-messages.js");
  await writeStatements(cloud.sql, await rowStatements(cloud.sql, rawRows as any, PUBLIC, { source: "backfill", now: new Date(NOW).toISOString() }));
  cloud.db.prepare("INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('group_messages_backfill', ?, json_object('through_day', '2026-10-14', 'live_day', '2026-10-14', 'complete', ?, 'copied', 0), '2026-10-15T00:00:00.000Z')").run(String(PUBLIC), complete ? 1 : 0);
  return cloud;
}
/** An R2 binding the job must not read. */
const noR2 = () => ({ async list(): Promise<never> { throw new Error("R2 listed"); }, async get(): Promise<never> { throw new Error("R2 read"); } }) as unknown as ReturnType<typeof fakeR2>;
const logged = (event: string) => logs.map(l => JSON.parse(l)).filter(l => l.event === event);

test("#1172 第 2 步: with the group whole in D1 the review reads group_messages, not R2, and writes the same rows; new rows rebuild", async () => {
  clearRawCache();
  const reference = await cloudDb();
  assert.equal((await runCloudReview(options(reference.sql, cloudBucket(), true))).status, "built");
  clearRawCache();
  logs.length = 0;
  const cloud = await withGroupMessages(await cloudDb());
  assert.equal((await runCloudReview(options(cloud.sql, noR2(), true))).status, "built");
  assert.deepEqual(cloudTables(cloud.db), cloudTables(reference.db));
  const decisions = "SELECT hash, unit_id, decision FROM dashboard_review_decisions ORDER BY hash";
  assert.deepEqual(rows(cloud.db, decisions), rows(reference.db, decisions), "the model saw the same units");
  assert.deepEqual(logged("cloud_review").map(l => [l.source, l.raw]), [["d1", RAW.length]]);
  assert.deepEqual(logged("group_messages_read_failed"), []);
  assert.equal((await runCloudReview(options(cloud.sql, noR2(), true))).status, "unchanged", "the D1 stamp stands in for the listed keys");
  // A new message through the real ingest path: R2 segment (not read here), dashboard row and the D1 dual write.
  const ingest = new GroupIngest({ sql: cloud.sql, bucket: r2SegmentBucket(fakeR2()), secret: SECRET, dashboardGroups: [PUBLIC] });
  const fresh = row("2026-10-15T05:00:00.000Z", "user", B, REFERENCE.replace("分享一篇", "再分享一篇"));
  await ingest.ingest([fresh as any]);
  const next = await runCloudReview({ ...options(cloud.sql, noR2(), true), now: () => NOW + 3_600_000 });
  assert.equal(next.status, "built");
  const freshId = await idOf(fresh);
  assert.ok(cloudTables(cloud.db).messages.some(m => m.id === freshId), "reviewed and published from D1");
});

test("#1172 第 2 步: the review reads R2 as before when the backfill is not complete, the table is missing, or a row was cut", async () => {
  clearRawCache();
  const reference = await cloudDb();
  assert.equal((await runCloudReview(options(reference.sql, cloudBucket(), true))).status, "built");
  const cases: [string, () => Promise<{ db: DatabaseSync; sql: SqlDb }>][] = [
    ["not complete", async () => withGroupMessages(await cloudDb(), false)],
    ["no table", async () => { const c = await withGroupMessages(await cloudDb()); c.db.exec("DROP TABLE IF EXISTS group_messages_fts; DROP TABLE IF EXISTS group_messages;"); return c; }],
    ["cut row", async () => { const c = await withGroupMessages(await cloudDb()); c.db.prepare("UPDATE group_messages SET truncated = 1 WHERE seq = 2").run(); return c; }],
  ];
  for (const [name, make] of cases) {
    clearRawCache();
    logs.length = 0;
    const cloud = await make();
    const r2 = cloudBucket();
    assert.equal((await runCloudReview(options(cloud.sql, r2, true))).status, "built", name);
    assert.ok(r2.gets > 0, name);
    assert.deepEqual(cloudTables(cloud.db), cloudTables(reference.db), name);
    assert.deepEqual(logged("cloud_review").map(l => l.source), ["r2"], name);
    const failures = logged("group_messages_read_failed");
    assert.deepEqual(failures.map(f => Object.keys(f).sort()), name === "no table" ? [["event", "name", "reader"]] : [], name);
    for (const f of failures) assert.ok(f.reader === "review" && /^[A-Za-z0-9_-]{1,40}$/.test(f.name), JSON.stringify(f));
  }
});

test("window: older days and rows copied without a cloud segment are left alone", async () => {
  clearRawCache();
  const { db, sql } = await cloudDb();
  const old = "f".repeat(24), copied = Q3;
  db.prepare("INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?, '2026-09-01T00:00:00.000Z', 'user', '群友9', '旧的公开消息')").run(old);
  db.prepare("INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?, ?, 'user', '群友9', '源站拷来的行')").run(copied, RAW[10].t);
  const r2 = cloudBucket();
  for (const key of [...r2.objects.keys()]) if (key.includes("/2026-10-14/") || key.includes("/2026-10-15/")) r2.objects.delete(key);
  const result = await runCloudReview(options(sql, r2, true, 7));
  assert.equal(result.status, "built");
  const ids = (rows(db, "SELECT id FROM public_messages") as { id: string }[]).map(r => r.id);
  assert.ok(ids.includes(old), "a day before the window is frozen");
  assert.ok(ids.includes(copied), "a row without a cloud segment is not the job's to delete");
  assert.ok(ids.includes(Q1));
  assert.ok(!ids.includes(await idOf(RAW[0])), "September is outside a 7-day window");
  assert.deepEqual(windowDays(NOW, 2), { context: "2026-10-13", days: ["2026-10-14", "2026-10-15"] });
});

test("one run at a time: a held lease makes the next run return locked; it expires", async () => {
  const { db, sql } = await cloudDb();
  db.prepare("INSERT INTO job_leases (job_name, owner, lease_until, cursor, updated_at) VALUES ('dashboard_review', 'other', ?, NULL, ?)").run(NOW + 60_000, new Date(NOW).toISOString());
  assert.equal((await runCloudReview(options(sql, cloudBucket(), true))).status, "locked");
  db.prepare("UPDATE job_leases SET lease_until = ? WHERE job_name = 'dashboard_review'").run(NOW - 1);
  assert.equal((await runCloudReview(options(sql, cloudBucket(), true))).status, "built");
  assert.equal((await runCloudReview({ ...options(sql, cloudBucket(), true), groups: [] })).status, "not_configured");
});

test("reviewJobMode parses CLOUD_REVIEW", () => {
  assert.deepEqual(["on", "build", "", "yes"].map(v => reviewJobMode({ CLOUD_REVIEW: v })), ["on", "build", "off", "off"]);
});

// ---------------------------------------------------------------- #334 第 5 项: the web agent's corpus

const corpus = (db: DatabaseSync) => rows(db, "SELECT id, question, answer, asked_on, url, visitor FROM public_qa ORDER BY id") as any[];
const trigram = (db: DatabaseSync) => sortBy(rows(db, "SELECT qa_id, body FROM public_qa_fts") as { qa_id: string; body: string }[], r => r.qa_id);

test("qa: with CLOUD_CONTENT=qa the job writes corpus rows for the window's public Q&A, short codes included", async () => {
  assert.deepEqual([...contentNames({ CLOUD_CONTENT: " Knowledge,qa ,," })].sort(), ["knowledge", "qa"]);
  clearRawCache();
  const { db, sql } = await cloudDb();
  assert.equal((await runCloudReview(options(sql, cloudBucket(), true))).qa, undefined);
  assert.deepEqual(corpus(db), []);
  const result = await runCloudReview(options(sql, cloudBucket(), true, 31, true));
  assert.equal(result.status, "built", "turning qa on rebuilds even though nothing else changed");
  const rowsOut = corpus(db);
  assert.ok((result.qa ?? 0) >= 2 && rowsOut.length >= 2);
  assert.ok(rowsOut.some(r => r.url?.startsWith("/qa/")), "canonical links");
  assert.deepEqual(trigram(db), rowsOut.map(r => ({ qa_id: r.id, body: ftsBody(r) })));
  assert.deepEqual(rows(db, "SELECT id, qa_code FROM dashboard_messages WHERE qa_code IS NOT NULL ORDER BY id"), rowsOut.map(r => ({ id: r.id, qa_code: r.id.slice(0, 8) })));
  assert.equal((await runCloudReview(options(sql, cloudBucket(), true, 31, true))).status, "unchanged");
  await sql.prepare("INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('dashboard_review', 'revision', 'qa-1', '2026-10-15T00:00:00.000Z') ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run();
  assert.equal((await runCloudReview(options(sql, cloudBucket(), true, 31, true))).qa, 0);
  db.prepare("INSERT INTO review_overrides (kind, id, approved, source, updated_at) VALUES ('message', ?, 0, 'override', '2026-10-15T00:00:00.000Z') ON CONFLICT(kind, id) DO UPDATE SET approved = 0, source = 'override', updated_at = excluded.updated_at").run(Q1);
  await sql.prepare("INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('dashboard_review', 'revision', 'qa-2', '2026-10-15T00:00:00.000Z') ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run();
  const hidden = await runCloudReview(options(sql, cloudBucket(), true, 31, true));
  assert.ok((hidden.qa ?? 0) >= 1);
  assert.equal(corpus(db).some(r => r.id === Q1), false);
  assert.equal(trigram(db).some(r => r.qa_id === Q1), false);
  assert.equal(rows(db, "SELECT qa_code FROM dashboard_messages WHERE id = ? AND qa_code IS NOT NULL".replace("?", `'${Q1}'`)).length, 1, "a code, once given, stays");
});

test("qaCodes skips a prefix shared by two questions and does not rewrite a stored code (#1688)", async () => {
  const db = migrated();
  const sql = d1Sql(fakeD1(db));
  const a = `c0ffee06${"a".repeat(16)}`;
  const b = `c0ffee06${"b".repeat(16)}`;
  const answer = (n: string) => n.repeat(24);
  const putDash = (id: string, code: string | null = null) => db.prepare("INSERT INTO dashboard_messages(id, t, role, speaker, text, group_id, qa_code) VALUES (?, '2026-10-15T00:00:00.000Z', 'user', '群友1', '合成问题', 1, ?)").run(id, code);
  putDash(a);
  putDash(b);
  db.prepare("INSERT INTO public_turns(question_id, answer_id, linked_by, context_ids) VALUES (?,?,?,?)").run(a, answer("a"), "recorded", "[]");
  db.prepare("INSERT INTO public_turns(question_id, answer_id, linked_by, context_ids) VALUES (?,?,?,?)").run(b, answer("b"), "recorded", "[]");
  const fresh = await qaCodes(sql, [b, a]);
  assert.equal(fresh.get(a), a.slice(0, 9));
  assert.equal(fresh.get(b), b.slice(0, 9));
  db.prepare("UPDATE dashboard_messages SET qa_code = NULL").run();
  db.prepare("UPDATE dashboard_messages SET qa_code = ? WHERE id = ?").run("c0ffee06", a);
  const kept = await qaCodes(sql, [a, b]);
  assert.equal(kept.get(a), "c0ffee06");
  assert.equal(kept.get(b), b.slice(0, 9));
  // A question already in the tables, outside this call, still blocks the shared prefix.
  const outside = `c0ffee07${"c".repeat(16)}`;
  const newbie = `c0ffee07${"d".repeat(16)}`;
  putDash(outside, outside.slice(0, 9));
  putDash(newbie);
  db.prepare("INSERT INTO public_turns(question_id, answer_id, linked_by, context_ids) VALUES (?,?,?,?)").run(outside, answer("c"), "recorded", "[]");
  const blocked = await qaCodes(sql, [newbie]);
  assert.equal(blocked.get(newbie), newbie.slice(0, 9));
  assert.equal((db.prepare("SELECT qa_code FROM dashboard_messages WHERE id = ?").get(outside) as { qa_code: string }).qa_code, outside.slice(0, 9));
});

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
  }) as Rec;
  return {
    prepare: text => wrap(sql.prepare(text), text),
    batch: statements => { for (const s of statements) record((s as Rec).text, (s as Rec).values); return sql.batch(statements.map(s => (s as Rec).inner)); },
  };
}

/**
 * Accepted scans. public_qa_fts keeps qa_id UNINDEXED, so replacing one Q&A's trigram row scans the trigram table, as the
 * bot's corpus sync does. It runs only for a Q&A that changed.
 */
// #1574: the nickname tables, read whole once per pass that has Q&A, so a corpus url has the public page's slug. About one
// row per member, not growing with messages; the public Worker routes read the same two tables whole.
const { NICKNAME_SQL } = await import("../src/dashboard/nicknames.js");
const ALLOWED_SCANS = new Set<string>([SQL.dropQaFts, NICKNAME_SQL.labels]);

test("query plans: every statement of the cloud review job uses an index", async () => {
  clearRawCache();
  const { db, sql: inner } = await cloudDb();
  const plans = new Map<string, Plan>();
  const sql = recorder(inner, db, plans);
  await runCloudReview(options(sql, cloudBucket(), true, 31, true));
  await sql.prepare("INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('dashboard_review', 'revision', 'y', '2026-10-15T00:00:00.000Z') ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run();
  db.prepare("UPDATE review_overrides SET approved = 0 WHERE kind = 'message'").run();
  await runCloudReview(options(sql, cloudBucket(), true, 31, true));
  if (process.env.PRINT_PLANS) for (const p of plans.values()) console.log(`${p.sql}\n  ${p.steps.join("\n  ")}\n`);
  assert.ok(plans.size >= 20, String(plans.size));
  for (const needed of ["DELETE FROM public_messages", "INSERT INTO public_turns", "dashboard_review_decisions WHERE hash IN", "FROM dashboard_messages WHERE t >=", SQL.putQa, SQL.dropQa, SQL.putQaFts, SQL.tryCode, SQL.readQa(1).split(" IN ")[0], SQL.readCodes(1).split(" IN ")[0]]) {
    assert.ok([...plans.keys()].some(k => k.includes(needed)), needed);
  }
  const scans = [...plans.values()].flatMap(p => p.steps.filter(s => /^SCAN /.test(s) && !/^SCAN CONSTANT ROW/.test(s) && !/^SCAN \d+-ROW VALUES CLAUSE$/.test(s)).map(s => ({ sql: p.sql, step: s })))
    .filter(s => !ALLOWED_SCANS.has(s.sql));
  assert.deepEqual(scans, []);
});
