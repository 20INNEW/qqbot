import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const { d1Sql } = await import("../src/db/sql.js");
const { fakeD1 } = await import("./fake-d1.js");
const { runCloudPicks, PICKS_SQL } = await import("../src/entries/cloud-picks.js");
const { dayIn } = await import("../src/report-calendar.js");
const { LEGACY_REPORT_TIME_ZONE } = await import("../src/report-calendar.js");
const { runContentJob, CONTENT_CRONS } = await import("../src/group-agent/content-jobs.js");
type SqlDb = import("../src/db/sql.js").SqlDb;
type SqlStatement = import("../src/db/sql.js").SqlStatement;
type SqlValue = import("../src/db/sql.js").SqlValue;

const S = (n: number) => n.toString(16).padStart(24, "0");
const NOW = Date.parse("2026-10-15T04:00:00.000Z");
const DAY = 86_400_000;
const ZONE = LEGACY_REPORT_TIME_ZONE;
const iso = (ms: number) => new Date(ms).toISOString();
const PUBLIC = [S(1), S(2)];

function seeded() {
  const db = new DatabaseSync(":memory:");
  for (const file of fs.readdirSync("gateway/migrations").filter(f => f.endsWith(".sql")).sort()) {
    db.exec(fs.readFileSync(path.join("gateway/migrations", file), "utf8"));
  }
  let seq = 0;
  const put = (title: string, opts: { status?: "draft" | "published"; at?: number; source?: number; conclusion?: string; featured?: boolean; rejected?: boolean } = {}) => {
    const id = `entry-${++seq}`;
    const at = iso(opts.at ?? NOW - DAY);
    db.prepare(`INSERT INTO entries(id, title, conclusion, points, type, discussion, topic_id, step, as_of, may_expire, status, featured, created_at, updated_at)
      VALUES (?, ?, ?, '["依赖变化后重新计算"]', 'method', NULL, NULL, NULL, '2026-10-01', 0, ?, ?, ?, ?)`).run(
      id, title, opts.conclusion ?? "先测量，再缓存。", opts.status ?? "published", opts.featured ? 1 : 0, at, at,
    );
    db.prepare("INSERT INTO entry_sources(entry_id, source_id) VALUES (?, ?)").run(id, S(opts.source ?? 1));
    if (opts.featured) db.prepare("UPDATE entries SET nomination_reason = '已选', nominated_at = ?, nomination_decision = 'confirmed', nomination_decided_at = ? WHERE id = ?").run(at, at, id);
    if (opts.rejected) db.prepare("UPDATE entries SET nomination_reason = '不选', nominated_at = ?, nomination_decision = 'rejected', nomination_decided_at = ? WHERE id = ?").run(at, at, id);
    return id;
  };
  const ids = {
    fresh: put("缓存什么时候值得用", { at: NOW - DAY }),
    second: put("检索评测怎么做", { at: NOW - 2 * DAY, source: 2 }),
    third: put("提示词边界怎么写", { at: NOW - 3 * DAY }),
    draft: put("草稿", { status: "draft" }),
    old: put("太旧", { at: NOW - 8 * DAY }),
    hidden: put("来源没公开", { source: 9 }),
    featured: put("已精选", { featured: true }),
    rejected: put("被拒过", { rejected: true }),
    risky: put("风险条目", { conclusion: "请勿公开：内部路径" }),
  };
  for (const id of PUBLIC) db.prepare("INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?, ?, 'user', '群友1', '公开来源')").run(id, iso(NOW - DAY));
  return { db, ids };
}
const d1Nominations = (db: DatabaseSync) => (db.prepare("SELECT id AS entry_id, nomination_reason AS reason, nominated_at, nomination_decision AS decision FROM entries WHERE nominated_at IS NOT NULL ORDER BY id").all() as any[]).map(r => ({ ...r }));
const lastDay = (db: DatabaseSync) => (db.prepare("SELECT value FROM kv_state WHERE namespace = 'distill' AND key = 'picks_last_day'").get() as { value: string } | undefined)?.value;

function picker(calls: { system: string; prompt: string }[], pick: (ids: string[]) => unknown) {
  return async (system: string, prompt: string) => {
    calls.push({ system, prompt });
    return JSON.stringify(pick(JSON.parse(prompt).candidates.map((c: any) => c.id)));
  };
}

test("cloud picks: selects eligible published entries, stores nominations, and runs once per day", async () => {
  const { db, ids } = seeded();
  const cloudCalls: { system: string; prompt: string }[] = [];
  const choose = (list: string[]) => ({ picks: list.slice(0, 2).map((entryId, i) => ({ entryId, reason: i ? "做法具体，可以直接照着做" : "结论清楚，适合入门" })) });
  const cloud = await runCloudPicks({ sql: d1Sql(fakeD1(db)), generate: picker(cloudCalls, choose), zone: ZONE, perDay: 2, now: () => NOW });
  assert.deepEqual(cloud, { status: "ok", nominated: 2, offered: 3 });
  assert.deepEqual(JSON.parse(cloudCalls[0].prompt).candidates.map((c: any) => c.id), [ids.fresh, ids.second, ids.third],
    "no draft, nothing older than a week, no unpublished source, nothing featured, rejected or risky");
  assert.equal(d1Nominations(db).filter(r => r.decision === null).length, 2);
  assert.equal(lastDay(db), dayIn(NOW, ZONE));
  assert.equal((db.prepare("SELECT featured FROM entries WHERE id = ?").get(ids.fresh) as { featured: number }).featured, 0, "a nomination changes nothing for visitors");

  // Once per day, whoever nominated first; the next day offers only what was not nominated.
  assert.deepEqual(await runCloudPicks({ sql: d1Sql(fakeD1(db)), generate: picker(cloudCalls, choose), zone: ZONE, now: () => NOW + 60_000 }), { status: "skipped", reason: "already_today" });
  assert.equal(cloudCalls.length, 1);
  const next = await runCloudPicks({ sql: d1Sql(fakeD1(db)), generate: picker(cloudCalls, () => ({ picks: [] })), zone: ZONE, now: () => NOW + DAY });
  assert.deepEqual(next, { status: "ok", nominated: 0, offered: 1 });
});

test("invalid answers write nothing and the same day retries; no candidates closes the day without a call", async () => {
  const { db, ids } = seeded();
  const sql = d1Sql(fakeD1(db));
  const calls: { system: string; prompt: string }[] = [];
  const run = (pick: (ids: string[]) => unknown, perDay = 3) => runCloudPicks({ sql, generate: picker(calls, pick), zone: ZONE, perDay, now: () => NOW });
  assert.deepEqual(await run(() => ({ picks: [{ entryId: ids.draft, reason: "好" }] })), { status: "error", reason: "unknown_entry" });
  assert.deepEqual(await run(list => ({ picks: [{ entryId: list[0], reason: "群友12 说得好" }] })), { status: "error", reason: "reason" });
  assert.deepEqual(await run(list => ({ picks: list.map(entryId => ({ entryId, reason: "好" })) }), 2), { status: "error", reason: "schema" });
  assert.deepEqual(await runCloudPicks({ sql, generate: async () => "不是 JSON", zone: ZONE, now: () => NOW }), { status: "error", reason: "invalid_json" });
  assert.deepEqual(await runCloudPicks({ sql, generate: async () => { throw new Error("503"); }, zone: ZONE, now: () => NOW }), { status: "error", reason: "model_error" });
  assert.equal(lastDay(db), undefined);
  assert.equal(d1Nominations(db).length, 2, "only the admin's two decisions");

  db.prepare("UPDATE entries SET updated_at = ? WHERE status = 'published'").run(iso(NOW - 9 * DAY));
  const before = calls.length;
  assert.deepEqual(await run(() => ({ picks: [] })), { status: "skipped", reason: "no_candidates" });
  assert.equal(calls.length, before);
  assert.equal(lastDay(db), dayIn(NOW, ZONE));
});

test("a run that loses the day to another nominator rolls back", async () => {
  const { db } = seeded();
  const sql = d1Sql(fakeD1(db));
  const today = dayIn(NOW, ZONE);
  const racing = async (_system: string, prompt: string) => {
    db.prepare("INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('distill', 'picks_last_day', ?, ?)").run(today, new Date(NOW).toISOString());
    return JSON.stringify({ picks: [{ entryId: JSON.parse(prompt).candidates[0].id, reason: "结论清楚" }] });
  };
  assert.deepEqual(await runCloudPicks({ sql, generate: racing, zone: ZONE, now: () => NOW }), { status: "skipped", reason: "already_today" });
  assert.equal(d1Nominations(db).length, 2);
});

test("picks cron job runs only when listed in CLOUD_CONTENT", async () => {
  assert.equal(CONTENT_CRONS["15 * * * *"], "picks");
  const logs: string[] = [];
  assert.equal(await runContentJob("picks", { CLOUD_CONTENT: "knowledge,entries,topics" } as any, e => logs.push(e)), undefined);
  assert.deepEqual(logs, []);
});

// ---------------------------------------------------------------- query plans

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

test("query plans: every statement of the picks job uses an index", async () => {
  const { db } = seeded();
  const plans = new Map<string, Plan>();
  const sql = recorder(d1Sql(fakeD1(db)), db, plans);
  await runCloudPicks({ sql, generate: picker([], list => ({ picks: [{ entryId: list[0], reason: "结论清楚" }] })), zone: ZONE, now: () => NOW });
  await runCloudPicks({ sql, generate: picker([], () => ({ picks: [] })), zone: ZONE, now: () => NOW + 60 * DAY });
  if (process.env.PRINT_PLANS) for (const p of plans.values()) console.log(`${p.sql}\n  ${p.steps.join("\n  ")}\n`);
  const texts = [...plans.keys()];
  for (const needed of [PICKS_SQL.lastDay, PICKS_SQL.recent, PICKS_SQL.nominated(1).split(" IN ")[0], PICKS_SQL.sources(1).split(" IN ")[0], PICKS_SQL.public(1).split(" IN ")[0], PICKS_SQL.guard, "UPDATE entries SET nomination_reason=?", "INSERT INTO kv_state"]) {
    assert.ok(texts.some(k => k.includes(needed)), needed);
  }
  const scans = [...plans.values()].flatMap(p => p.steps.filter(s => /^SCAN /.test(s) && !/^SCAN CONSTANT ROW/.test(s) && !/^SCAN \d+-ROW VALUES CLAUSE$/.test(s)).map(s => ({ sql: p.sql, step: s })));
  assert.deepEqual(scans, []);
});
