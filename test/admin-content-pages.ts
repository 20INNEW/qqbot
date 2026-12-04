// #1082: admin lists page in SQL. Synthetic rows only. A full scan of a table that grows with the
// group (review candidates, turns, reports) fails the plan check, the same way account-query-plans.ts does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { mkTmp } from "./tmp-dir.ts";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fakeD1 } from "./fake-d1.js";

const root = mkTmp("qq-admin-pages-");
process.env.QQBOT_CONFIG_DIR = path.join(root, "config");
process.env.QQBOT_DASHBOARD_DATA_DIR = path.join(root, "dashboard");
fs.mkdirSync(process.env.QQBOT_CONFIG_DIR, { recursive: true });

const { handleAdminContent } = await import("../gateway/worker/admin-content-route.js");
const { publicDay } = await import("../gateway/worker/public-day.js");

const HOST = "https://dash.example";
const TOKEN = "ab".repeat(32);
const ZONE = "Asia/Shanghai";
const PAGE = 10;
const hex = (n: number, width = 24) => n.toString(16).padStart(width, "0");

function database() {
  const raw = new DatabaseSync(":memory:");
  for (const file of fs.readdirSync("gateway/migrations").filter((name) => name.endsWith(".sql")).sort()) {
    raw.exec(fs.readFileSync(path.join("gateway/migrations", file), "utf8"));
  }
  raw.prepare("INSERT INTO admin_sessions(token_hash, expires_at) VALUES (?, ?)").run(
    createHash("sha256").update(TOKEN).digest("hex"),
    "2099-01-01T00:00:00.000Z",
  );
  return raw;
}

/** 210 Q&A pairs, 25 standalone messages, 40 knowledge rows, 30 reports. One of each kind carries the search word. */
function seed(raw: DatabaseSync) {
  const message = raw.prepare("INSERT INTO review_candidates(kind, id, payload, approved) VALUES ('message', ?, ?, 1)");
  const turn = raw.prepare("INSERT INTO public_turns(question_id, answer_id, linked_by) VALUES (?, ?, 'recorded')");
  const base = Date.parse("2026-01-01T00:00:00.000Z");
  const questions: string[] = [];
  for (let i = 0; i < 210; i++) {
    const q = hex(i * 2);
    const a = hex(i * 2 + 1);
    const tq = new Date(base + i * 3_600_000).toISOString();
    const ta = new Date(base + i * 3_600_000 + 600_000).toISOString();
    const qText = i === 40 ? "独特检索词xyz 在问题里" : `问题 ${i} 讨论 agent`;
    const aText = i === 41 ? "回答里写了独特检索词xyz" : `回答 ${i}`;
    message.run(q, JSON.stringify({ id: q, t: tq, role: "user", speaker: "群友1", text: qText }));
    message.run(a, JSON.stringify({ id: a, t: ta, role: "bot", speaker: "bot", text: aText }));
    turn.run(q, a);
    questions.push(q);
  }
  // Shanghai 2026-06-15 00:30, so a UTC date filter would put it on the 14th.
  const boundaryQ = hex(9000);
  const boundaryA = hex(9001);
  const boundary = "2026-06-14T16:30:00.000Z";
  assert.equal(publicDay(boundary, ZONE), "2026-06-15");
  message.run(boundaryQ, JSON.stringify({ id: boundaryQ, t: boundary, role: "user", speaker: "群友2", text: "边界日的问题" }));
  message.run(boundaryA, JSON.stringify({ id: boundaryA, t: new Date(Date.parse(boundary) + 60_000).toISOString(), role: "bot", speaker: "bot", text: "边界日的回答" }));
  turn.run(boundaryQ, boundaryA);

  for (let i = 0; i < 25; i++) {
    const id = hex(5000 + i);
    const t = new Date(base + (300 + i) * 3_600_000).toISOString();
    const text = i === 3 ? "独立讨论里的独特检索词xyz" : `独立讨论 ${i}`;
    message.run(id, JSON.stringify({ id, t, role: "user", speaker: "群友3", text }));
  }
  // Half a turn: the question stays a standalone because the answer candidate is missing.
  const orphan = hex(7000);
  message.run(orphan, JSON.stringify({ id: orphan, t: new Date(base + 400 * 3_600_000).toISOString(), role: "user", speaker: "群友4", text: "没有回答的问题" }));
  raw.prepare("INSERT INTO public_turns(question_id, answer_id, linked_by) VALUES (?, ?, 'recorded')").run(orphan, hex(7001));

  const knowledge = raw.prepare("INSERT INTO review_candidates(kind, id, payload, approved) VALUES ('knowledge', ?, ?, 1)");
  for (let i = 0; i < 40; i++) {
    const id = `k-${hex(i, 6)}`;
    const createdAt = new Date(Date.parse("2026-03-01T00:00:00.000Z") + i * 86_400_000).toISOString();
    const topic = i === 7 ? "独特检索词xyz 的主题" : `主题 ${i}`;
    knowledge.run(id, JSON.stringify({
      id, createdAt, kind: "qa", topic, summary: i === 8 ? "摘要含独特检索词xyz" : `摘要 ${i}`,
      confidence: "high", sourceIds: [questions[i]],
    }));
  }
  const report = raw.prepare("INSERT INTO public_reports(id, kind, date, body) VALUES (?, ?, ?, ?)");
  for (let i = 0; i < 30; i++) {
    const id = hex(i + 1, 64);
    const date = new Date(Date.parse("2026-04-01T00:00:00.000Z") + i * 86_400_000).toISOString().slice(0, 10);
    const kind = i % 6 === 0 ? "weekly" : "daily";
    const content = i === 5 ? "这期日报写了独特检索词xyz" : `报告正文 ${i}`;
    report.run(id, kind, date, JSON.stringify({ from: date, to: date, content }));
  }
}

type Plan = { sql: string; steps: string[] };

function recording(raw: DatabaseSync) {
  const plans: Plan[] = [];
  const inner = fakeD1(raw);
  const statement = (sql: string, values: unknown[] = []) => {
    const stmt = inner.prepare(sql);
    const bound = values.length ? stmt.bind(...(values as never[])) : stmt;
    const record = () => {
      if (!/^\s*select\b/i.test(sql)) return;
      const steps = (raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(values as never[])) as { detail: string }[]).map((row) => row.detail);
      plans.push({ sql, steps });
    };
    return {
      bind: (...v: unknown[]) => statement(sql, v),
      first: async () => { record(); return bound.first(); },
      all: async () => { record(); return bound.all(); },
      run: async () => bound.run(),
      exec: () => ({ meta: { changes: 0 } }),
    };
  };
  return {
    plans,
    db: { prepare: (sql: string) => statement(sql), batch: (statements: unknown[]) => inner.batch(statements as never) },
  };
}

async function get(raw: DatabaseSync, pathname: string, plans?: Plan[]) {
  const recorded = plans ? recording(raw) : null;
  const env = { DB: recorded?.db ?? fakeD1(raw), ALLOWED_HOSTS: "dash.example", REPORT_TIME_ZONE: ZONE };
  const res = await handleAdminContent(new Request(`${HOST}${pathname}`, { headers: { cookie: `qb_dash=${TOKEN}` } }), env);
  const body = await res.json() as Record<string, unknown>;
  if (recorded) plans!.push(...recorded.plans);
  return { status: res.status, body };
}

const GROWING = ["review_candidates", "public_turns", "public_reports", "public_messages", "public_knowledge"];

function scansOf(plans: Plan[]) {
  return plans.flatMap((plan) => plan.steps.filter((step) => {
    if (!/^SCAN /.test(step) || /^SCAN CONSTANT ROW/.test(step) || /^SCAN \d+-ROW VALUES CLAUSE$/.test(step)) return false;
    if (step.includes("VIRTUAL TABLE INDEX")) return false;
    return GROWING.some((table) => new RegExp(`\\bSCAN ${table}\\b`).test(step));
  }).map((step) => ({ sql: plan.sql.replace(/\s+/g, " ").slice(0, 160), step })));
}

test("public discussion moderation queue is paginated beyond one page", async () => {
  const raw = database();
  const sourceId = hex(90000);
  raw.prepare("INSERT INTO public_messages(id, t, role, speaker, text) VALUES (?, ?, 'user', '群友1', '审核测试来源')")
    .run(sourceId, "2026-11-01T00:00:00.000Z");
  const discussion = raw.prepare("INSERT INTO public_discussions(id, source_id, created_at) VALUES (?, ?, ?)");
  const post = raw.prepare("INSERT INTO discussion_posts(id, discussion_id, body, status, created_at) VALUES (?, ?, ?, 'pending', ?)");
  for (let i = 0; i < 121; i++) {
    const discussionId = `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`;
    discussion.run(discussionId, sourceId, new Date(Date.parse("2026-11-01T00:00:00.000Z") + i * 1000).toISOString());
    post.run(`10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, discussionId, `待审发言 ${i + 1}`, new Date(Date.parse("2026-11-01T00:00:00.000Z") + i * 1000).toISOString());
  }
  const first = await get(raw, "/api/public-review?page=1&pageSize=10");
  const second = await get(raw, "/api/public-review?page=2&pageSize=10");
  assert.equal(first.status, 200);
  assert.equal(first.body.discussionPostsTotal, 121);
  assert.equal(first.body.discussionPostsPage, 1);
  assert.equal((first.body.discussionPosts as unknown[]).length, 10);
  assert.equal(second.body.discussionPostsPage, 2);
  assert.equal((second.body.discussionPosts as unknown[]).length, 10);
  assert.notEqual((first.body.discussionPosts as { id: string }[])[0].id, (second.body.discussionPosts as { id: string }[])[0].id);
  const last = await get(raw, "/api/public-review?page=3&kPage=4&dPage=13&pageSize=10");
  assert.equal((last.body.discussionPosts as unknown[]).length, 1);
  assert.equal(last.body.page, 3);
  assert.equal(last.body.knowledgePage, 4);
  assert.equal(last.body.discussionPostsPage, 13);
  for (const value of ['0', '-1', '1.5', '10001', 'abc']) {
    assert.equal((await get(raw, `/api/public-review?dPage=${value}`)).status, 400);
  }
  assert.equal((await get(raw, '/api/public-review?dPage=1&dPage=2')).status, 400);
});

test("admin lists return one page and honor q, from, to (#1082)", async () => {
  const raw = database();
  seed(raw);
  const qa = await get(raw, `/api/conversations?view=qa&page=1&pageSize=${PAGE}`);
  assert.equal(qa.status, 200);
  const qaItems = qa.body.items as { id: string; t: string; kind: string }[];
  assert.equal(qaItems.length, PAGE);
  assert.equal(qa.body.page, 1);
  assert.equal(qa.body.pageSize, PAGE);
  assert.equal(qa.body.qaCount, 211);
  assert.equal(qa.body.otherCount, 26);
  assert.equal(qa.body.total, 211);
  assert.ok(qaItems.every((item) => item.kind === "qa"));
  const qa2 = await get(raw, `/api/conversations?view=qa&page=2&pageSize=${PAGE}`);
  const page2 = qa2.body.items as { id: string }[];
  assert.equal(page2.length, PAGE);
  assert.equal(new Set([...qaItems, ...page2].map((item) => item.id)).size, PAGE * 2);
  assert.ok((qaItems[0].t) > (page2[0].t));

  const found = await get(raw, `/api/conversations?view=qa&page=1&pageSize=${PAGE}&q=${encodeURIComponent("独特检索词xyz")}`);
  assert.equal(found.body.total, 2);
  assert.equal((found.body.items as unknown[]).length, 2);
  assert.equal(found.body.qaCount, 2);

  const day = await get(raw, `/api/conversations?view=qa&from=2026-06-15&to=2026-06-15&pageSize=${PAGE}`);
  assert.equal(day.body.total, 1, "the civil day is Shanghai, not the UTC date");
  const previous = await get(raw, `/api/conversations?view=qa&from=2026-06-14&to=2026-06-14&pageSize=${PAGE}`);
  assert.equal(previous.body.total, 0);

  const other = await get(raw, `/api/conversations?view=other&page=1&pageSize=${PAGE}`);
  assert.equal(other.body.total, 26);
  assert.equal((other.body.items as { kind: string }[]).length, PAGE);
  assert.ok((other.body.items as { kind: string }[]).every((item) => item.kind === "standalone"));
  const orphan = await get(raw, `/api/conversations?view=other&q=${encodeURIComponent("没有回答的问题")}&pageSize=${PAGE}`);
  assert.equal(orphan.body.total, 1);

  const knowledge = await get(raw, `/api/knowledge?page=2&pageSize=${PAGE}`);
  assert.equal(knowledge.status, 200);
  assert.equal((knowledge.body.items as unknown[]).length, PAGE);
  assert.equal(knowledge.body.total, 40);
  assert.equal(knowledge.body.page, 2);
  assert.equal(knowledge.body.pageSize, PAGE);
  assert.equal("limitations" in knowledge.body, true);
  const knowledgeHit = await get(raw, `/api/knowledge?q=${encodeURIComponent("独特检索词xyz")}&pageSize=${PAGE}`);
  assert.equal(knowledgeHit.body.total, 2);
  const knowledgeDay = await get(raw, `/api/knowledge?from=2026-03-08&to=2026-03-08&pageSize=${PAGE}`);
  assert.equal(knowledgeDay.body.total, 1);

  const review = await get(raw, `/api/public-review?page=1&pageSize=${PAGE}&kPage=2`);
  assert.equal(review.status, 200);
  assert.equal((review.body.items as unknown[]).length, PAGE);
  assert.ok((review.body.total as number) > 200);
  assert.equal(review.body.page, 1);
  assert.equal(review.body.pageSize, PAGE);
  const reviewKnowledge = review.body.knowledge as unknown[];
  assert.equal(reviewKnowledge.length, PAGE);
  assert.equal(review.body.knowledgeTotal, 40);
  assert.equal(review.body.knowledgePage, 2);
  assert.equal(review.body.knowledgePageSize, PAGE);
  const reviewHit = await get(raw, `/api/public-review?q=${encodeURIComponent("独特检索词xyz")}&pageSize=${PAGE}`);
  assert.equal(reviewHit.body.total, 3, "question, answer, and the standalone each match");
  assert.equal(reviewHit.body.knowledgeTotal, 2);

  const messages = await get(raw, `/api/messages?page=3&pageSize=${PAGE}&q=${encodeURIComponent("独特检索词xyz")}`);
  assert.equal(messages.body.total, 3);
  assert.equal((messages.body.items as unknown[]).length, 0, "page 3 is past the matches");
  assert.equal(messages.body.page, 3);
  const byId = await get(raw, `/api/messages?ids=${hex(80)},${hex(82)}`);
  assert.deepEqual((byId.body.items as { id: string }[]).map((item) => item.id).sort(), [hex(80), hex(82)]);

  const reports = await get(raw, `/api/reports?page=1&pageSize=${PAGE}`);
  assert.equal(reports.status, 200);
  assert.equal((reports.body.items as unknown[]).length, PAGE);
  assert.equal(reports.body.total, 30);
  assert.equal(reports.body.page, 1);
  assert.equal(reports.body.pageSize, PAGE);
  const weekly = await get(raw, `/api/reports?kind=weekly&pageSize=${PAGE}`);
  assert.equal(weekly.body.total, 5);
  assert.ok((weekly.body.items as { kind: string }[]).every((item) => item.kind === "weekly"));
  const reportHit = await get(raw, `/api/reports?q=${encodeURIComponent("独特检索词xyz")}&pageSize=${PAGE}`);
  assert.equal(reportHit.body.total, 1);
  const reportDay = await get(raw, `/api/reports?from=2026-04-06&to=2026-04-06&pageSize=${PAGE}`);
  assert.equal(reportDay.body.total, 1);

  assert.equal((await get(raw, "/api/conversations?pageSize=51")).status, 400);
  assert.equal((await get(raw, "/api/knowledge?page=0")).status, 400);
  assert.equal((await get(raw, "/api/reports?from=2026-13-40")).status, 400);
  assert.equal((await get(raw, "/api/public-review?q=" + "x".repeat(121))).status, 400);
});

test("admin list statements do not scan the growing tables (#1082)", async () => {
  const raw = database();
  seed(raw);
  const plans: Plan[] = [];
  const paths = [
    `/api/conversations?view=qa&page=2&pageSize=${PAGE}`,
    `/api/conversations?view=qa&q=${encodeURIComponent("独特检索词xyz")}&from=2026-01-01&to=2026-12-31&pageSize=${PAGE}`,
    `/api/conversations?view=other&page=1&pageSize=${PAGE}`,
    `/api/conversations?view=all&page=1&pageSize=${PAGE}&q=${encodeURIComponent("agent")}`,
    `/api/knowledge?page=2&pageSize=${PAGE}&q=${encodeURIComponent("主题")}&from=2026-03-01&to=2026-04-01`,
    `/api/public-review?page=1&pageSize=${PAGE}&kPage=1&q=${encodeURIComponent("问题")}&from=2026-01-01&to=2026-06-01`,
    `/api/messages?page=1&pageSize=${PAGE}&from=2026-01-01&to=2026-02-01`,
    `/api/messages?ids=${hex(0)},${hex(2)}`,
    `/api/reports?page=2&pageSize=${PAGE}&kind=daily&q=${encodeURIComponent("报告")}&from=2026-04-01&to=2026-05-01`,
  ];
  for (const pathname of paths) {
    const res = await get(raw, pathname, plans);
    assert.equal(res.status, 200, pathname);
    const items = res.body.items as unknown[] | undefined;
    if (items && !pathname.includes("ids=")) assert.ok(items.length <= PAGE, pathname);
  }
  assert.deepEqual(scansOf(plans), []);
  assert.ok(plans.some((plan) => /\bLIMIT \? OFFSET \?/.test(plan.sql)), "pages are limited in SQL");
});
