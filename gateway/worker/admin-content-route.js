// Admin reads of the materialized projection, and the review switch that copies a whitelist
// into the public tables (#335, #1742). The knowledge run executes on the group Worker via admin-jobs.js (#851).
// Topic folders are their own group (admin-topics-route.js).
// Admin lists page in SQL (#1082). Never mutate stored rows.
import { publicRisk, cleanPublicText } from "../../src/dashboard/public-sanitizer.js";
import { json, readJson, runBatch, sqlOf } from "./d1-batch.js";
import { adminGate } from "./admin-auth.js";
import { instantRange, publicDay, reportZone } from "./public-day.js";
import { bumpProjectionRevisionStmt } from "./projection-cache.js";
import { readDailyStats } from "../../src/sessions/daily-stats-read.js";
import { adminJobsOn, runAdminJob } from "./admin-jobs.js";

const LIMITATIONS = "脱敏为启发式正则规则：手机号仅覆盖中国大陆 11 位号码；QQ 号/长数字串按 6 位以上数字统一屏蔽（会误伤订单号等正常数字，也可能有遗漏）；链接里的数字保留，只隐藏 token、手机号这类参数值；邮箱/密钥/内部路径复用现有过滤规则；图片、语音等非文本内容不做识别。原始未脱敏文本仅保留在既有业务日志（data/sessions/）中，与本 dashboard 展示层物理隔离。";
const HEX24 = /^[0-9a-f]{24}$/;

export function messagePayload(payload) {
  if (!payload || typeof payload !== "object") return undefined;
  const { id, t, role, speaker, text } = payload;
  if (!HEX24.test(id) || !Number.isFinite(Date.parse(t)) || (role !== "user" && role !== "bot")) return undefined;
  if (role === "user" ? !/^群友\d{1,6}$/.test(speaker) : speaker !== "bot") return undefined;
  if (typeof text !== "string" || publicRisk(text)) return undefined;
  return { id, t, role, speaker, text: cleanPublicText(text) };
}

function knowledgePayload(payload) {
  if (!payload || typeof payload !== "object") return undefined;
  const { id, createdAt, kind, topic, summary, confidence, sourceIds } = payload;
  if (typeof id !== "string" || id.length < 1 || id.length > 64) return undefined;
  if (!["qa", "discussion", "reference"].includes(kind) || (confidence !== "high" && confidence !== "low")) return undefined;
  if (typeof createdAt !== "string" || !createdAt || typeof topic !== "string" || typeof summary !== "string" || publicRisk(topic) || publicRisk(summary)) return undefined;
  if (!Array.isArray(sourceIds) || !sourceIds.length || sourceIds.some((source) => !HEX24.test(source))) return undefined;
  return { id, createdAt, kind, topic: cleanPublicText(topic), summary: cleanPublicText(summary), confidence, sourceIds: [...new Set(sourceIds)] };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME_INDEX = "review_candidates_kind_t";
const OPEN_DAY = "0001-01-01";
const CLOSE_DAY = "9999-12-31";

function validDay(value) {
  if (!DAY.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** page, pageSize (1–50), q (≤120), from/to. Search is a trimmed lowercase substring, matched in SQL. */
function listQuery(params, extras = []) {
  const allowed = new Set(["q", "from", "to", "page", "pageSize", ...extras]);
  for (const key of params.keys()) if (!allowed.has(key) || params.getAll(key).length !== 1) return undefined;
  const page = Number(params.get("page") ?? 1);
  const pageSize = Number(params.get("pageSize") ?? 20);
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) return undefined;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50) return undefined;
  const rawQ = params.get("q") ?? "";
  if (rawQ.length > 120) return undefined;
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  if ((from && !validDay(from)) || (to && !validDay(to)) || (from && to && from > to)) return undefined;
  const query = { q: rawQ.trim().toLowerCase(), from, to, page, pageSize, offset: (page - 1) * pageSize };
  if (extras.includes("view")) {
    const view = params.get("view") ?? "qa";
    if (view !== "qa" && view !== "other" && view !== "all") return undefined;
    query.view = view;
  }
  if (extras.includes("kPage")) {
    const kPage = Number(params.get("kPage") ?? 1);
    if (!Number.isSafeInteger(kPage) || kPage < 1 || kPage > 10000) return undefined;
    query.kPage = kPage;
    query.kOffset = (kPage - 1) * pageSize;
  }
  if (extras.includes("dPage")) {
    const dPage = Number(params.get("dPage") ?? page);
    if (!Number.isSafeInteger(dPage) || dPage < 1 || dPage > 10000) return undefined;
    query.dPage = dPage;
    query.dOffset = (dPage - 1) * pageSize;
  }
  if (extras.includes("kind")) {
    const kind = params.get("kind") ?? "";
    if (kind !== "" && kind !== "daily" && kind !== "weekly") return undefined;
    query.kind = kind;
  }
  return query;
}

function messageOf(row) {
  let payload;
  try { payload = JSON.parse(row.payload); } catch { return undefined; }
  const clean = messagePayload(payload);
  return clean && { ...clean, approved: row.approved === 1 };
}

function knowledgeOf(row) {
  let payload;
  try { payload = JSON.parse(row.payload); } catch { return undefined; }
  const clean = knowledgePayload(payload);
  return clean && { ...clean, approved: row.approved === 1 };
}

function candidateWhere(search) {
  return `kind = ? AND list_t >= ? AND list_t < ?${search ? " AND instr(list_text, ?) > 0" : ""}`;
}

function candidateArgs(kind, start, end, needle) {
  return needle ? [kind, start, end, needle] : [kind, start, end];
}

async function readCandidates(sql, kind, query, env) {
  const [start, end] = instantRange(query.from, query.to, reportZone(env));
  const where = candidateWhere(Boolean(query.q));
  const args = candidateArgs(kind, start, end, query.q);
  const parse = kind === "message" ? messageOf : knowledgeOf;
  const [count, rows] = await Promise.all([
    sql.prepare(`SELECT count(*) AS n FROM review_candidates INDEXED BY ${TIME_INDEX} WHERE ${where}`).bind(...args).first(),
    sql.prepare(`SELECT id, payload, approved FROM review_candidates INDEXED BY ${TIME_INDEX} WHERE ${where} ORDER BY list_t DESC, id DESC LIMIT ? OFFSET ?`).bind(...args, query.pageSize, query.offset).all(),
  ]);
  return { total: Number(count?.n ?? 0), items: rows.flatMap((row) => { const item = parse(row); return item ? [item] : []; }) };
}

export async function handleAdminContent(request, env) {
  const gate = await adminGate(request, env);
  if (gate instanceof Response) return gate;
  const sql = sqlOf(env);
  if (!sql) return json(503, { error: "公开内容暂不可用" });
  const url = new URL(request.url);
  const path = url.pathname;
  try {
    if (path === "/api/knowledge/run") {
      if (request.method === "POST" && adminJobsOn(env) && !(await readJson(request))) return json(400, { error: "请求必须为 JSON" });
      return runAdminJob(request, env, "knowledge");
    }
    if (path === "/api/public-review" && request.method === "GET") return reviewList(url, sql, env);
    if (path === "/api/public-review" && request.method === "POST") return reviewWrite(request, sql, env);
    if (path === "/api/reports/unpublish" && request.method === "POST") return unpublish(request, sql);
    if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: "method not allowed" });
    if (path === "/api/automation") return automation(sql);
    if (path === "/api/reports") return adminReports(url, sql);
    if (path === "/api/meta") return adminMeta(sql);
    if (path === "/api/messages") return adminMessages(url, sql, env);
    if (path === "/api/stats") return adminStats(url, sql);
    if (path === "/api/knowledge") return adminKnowledge(url, sql, env);
    if (path === "/api/conversations") return adminConversations(url, sql, env);
    return json(404, { error: "not found" });
  } catch (error) {
    console.error({ event: "admin_content_failed", reason: String(error?.name || "Error") });
    return json(503, { error: "公开内容暂不可用" });
  }
}

async function reviewList(url, sql, env) {
  const query = listQuery(url.searchParams, ["kPage", "dPage"]);
  if (!query) return json(400, { error: "审核查询参数无效" });
  const [messages, knowledge] = await Promise.all([
    readCandidates(sql, "message", query, env),
    readCandidates(sql, "knowledge", { ...query, offset: query.kOffset }, env),
  ]);
  const [discussionPostCount, discussionPosts] = await Promise.all([
      sql.prepare("SELECT count(*) AS n FROM discussion_posts WHERE status = 'pending'").first(),
      sql.prepare(`SELECT p.id, p.discussion_id AS discussionId, d.source_id AS sourceId,
        p.parent_id AS parentId, p.body, p.created_at AS createdAt,
        COALESCE((SELECT q.text FROM public_turns t JOIN public_messages q ON q.id = t.question_id WHERE t.answer_id = d.source_id), (SELECT text FROM public_messages WHERE id = d.source_id)) AS question
        FROM discussion_posts p JOIN public_discussions d ON d.id = p.discussion_id
        WHERE p.status = 'pending' ORDER BY p.created_at, p.id LIMIT ? OFFSET ?`).bind(query.pageSize, query.dOffset).all(),
    ]);
    return json(200, {
      items: messages.items, total: messages.total, page: query.page, pageSize: query.pageSize,
      knowledge: knowledge.items, knowledgeTotal: knowledge.total, knowledgePage: query.kPage, knowledgePageSize: query.pageSize,
      discussionPosts, discussionPostsTotal: Number(discussionPostCount?.n ?? 0),
      discussionPostsPage: query.dPage, discussionPostsPageSize: query.pageSize,
    });
}

async function reviewWrite(request, sql, env) {
  const body = await readJson(request);
  if (body?.kind === "discussion_post") {
    if (typeof body.id !== "string" || !/^[0-9a-f-]{36}$/.test(body.id)) return json(400, { error: "审核参数不正确" });
    if (body.action === "withdraw") {
      if (body.approved !== undefined) return json(400, { error: "审核参数不正确" });
      const post = await sql.prepare("SELECT status FROM discussion_posts WHERE id = ?").bind(body.id).first();
      if (!post) return json(404, { error: "发言不存在" });
      if (post.status !== "approved") return json(409, { error: "发言状态已变化，请刷新后重试" });
      const at = new Date().toISOString();
      const unitId = `discussion_post:${body.id}`;
      const lineHash = await sha256Hex(JSON.stringify({ actor: "admin", kind: "discussion_post", id: body.id, action: "unapprove", at, nonce: crypto.randomUUID() }));
      // Audit before the update in one transaction: concurrent requests cannot audit the same transition twice.
      const result = await sql.batch([
        sql.prepare(`INSERT INTO review_audit(at, action, unit_id, detail, line_hash)
          SELECT ?, 'unapprove', ?, '', ? WHERE EXISTS (SELECT 1 FROM discussion_posts WHERE id = ? AND status = 'approved')
          ON CONFLICT(line_hash) WHERE line_hash IS NOT NULL DO NOTHING`)
          .bind(at, unitId, lineHash, body.id),
        sql.prepare("UPDATE discussion_posts SET status = 'rejected', moderated_at = ? WHERE id = ? AND status = 'approved'")
          .bind(at, body.id),
      ]);
      if (!result[1]?.changes) return json(409, { error: "发言状态已变化，请刷新后重试" });
      return json(200, { ok: true, status: "rejected" });
    }
    if (body.action !== undefined || typeof body.approved !== "boolean") return json(400, { error: "审核参数不正确" });
    const row = await sql.prepare("SELECT id FROM discussion_posts WHERE id = ? AND status = 'pending'").bind(body.id).first();
    if (!row) return json(404, { error: "待审核发言不存在" });
    const at = new Date().toISOString();
    const lineHash = await sha256Hex(JSON.stringify({ actor: "admin", kind: "discussion_post", id: body.id, approved: body.approved, at, nonce: crypto.randomUUID() }));
    const result = await sql.batch([
      sql.prepare("UPDATE discussion_posts SET status = ?, moderated_at = ? WHERE id = ? AND status = 'pending'")
        .bind(body.approved ? "approved" : "rejected", at, body.id),
      sql.prepare(`INSERT INTO review_audit(at, action, unit_id, detail, line_hash)
        SELECT ?, ?, ?, '', ? WHERE EXISTS (SELECT 1 FROM discussion_posts WHERE id = ? AND moderated_at = ?)
        ON CONFLICT(line_hash) WHERE line_hash IS NOT NULL DO NOTHING`)
        .bind(at, body.approved ? "approve" : "reject", `discussion_post:${body.id}`, lineHash, body.id, at),
    ]);
    if (!result[0]?.changes) return json(404, { error: "待审核发言不存在" });
    return json(200, { ok: true });
  }
  if (!body || !["message", "knowledge"].includes(body.kind) || typeof body.id !== "string" || body.id.length > 64 || typeof body.approved !== "boolean") return json(400, { error: "审核参数不正确" });
  const row = await sql.prepare("SELECT payload, approved FROM review_candidates WHERE kind = ? AND id = ?").bind(body.kind, body.id).first();
  if (!row) return json(400, { error: "审核对象不存在" });
  let payload;
  try { payload = JSON.parse(row.payload); } catch { return json(400, { error: "审核参数不正确" }); }
  const clean = body.kind === "message" ? messagePayload(payload) : knowledgePayload(payload);
  if (!clean || clean.id !== body.id) return json(400, { error: "审核参数不正确" });
  const stmts = [{ sql: "UPDATE review_candidates SET approved = ? WHERE kind = ? AND id = ?", params: [body.approved ? 1 : 0, body.kind, body.id] }];
  if (body.kind === "message") {
    stmts.push({ sql: "DELETE FROM public_messages WHERE id = ?", params: [clean.id] });
    if (body.approved) {
      stmts.push({ sql: "INSERT INTO public_messages(id, t, role, speaker, text) VALUES (?,?,?,?,?)", params: [clean.id, clean.t, clean.role, clean.speaker, clean.text] });
    }
  } else {
    stmts.push({ sql: "DELETE FROM public_knowledge WHERE id = ?", params: [clean.id] });
    if (body.approved) {
      stmts.push({ sql: "INSERT INTO public_knowledge(id, created_at, kind, topic, summary, confidence, source_ids) VALUES (?,?,?,?,?,?,?)", params: [clean.id, clean.createdAt, clean.kind, clean.topic, clean.summary, clean.confidence, JSON.stringify(clean.sourceIds)] });
    }
  }
  const at = new Date().toISOString();
  const record = JSON.stringify({ actor: "admin", kind: body.kind, id: body.id, approved: body.approved, at, nonce: crypto.randomUUID() });
  const lineHash = await sha256Hex(record);
  stmts.push({
    sql: "INSERT INTO review_audit(at, action, unit_id, detail, line_hash) VALUES (?,?,?,?,?) ON CONFLICT(line_hash) WHERE line_hash IS NOT NULL DO NOTHING",
    params: [at, body.approved ? "approve" : "unapprove", `${body.kind}:${body.id}`, "", lineHash],
  });
  if (await cloudReviewOwned(sql)) stmts.push(...durableReview(body.kind, body.id, body.approved, at));
  stmts.push(bumpProjectionRevisionStmt("messages", at));
  await runBatch(sql, stmts);
  return json(200, { ok: true });
}

/**
 * #334 step 2: once the cloud review job owns review (kv_state dashboard_review.owner = cloud), it rebuilds the public
 * rows from the review store every minute. An admin switch here is also written to review_overrides, the way the origin's
 * updatePublicApproval writes public-overrides.json, review-audit.jsonl, and the revision changes so the job rebuilds.
 */
async function cloudReviewOwned(sql) {
  try {
    const row = await sql.prepare("SELECT value FROM kv_state WHERE namespace = 'dashboard_review' AND key = 'owner'").first();
    return row?.value === "cloud";
  } catch (error) {
    if (/no such table/i.test(String(error?.message ?? ""))) return false;
    throw error;
  }
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function durableReview(kind, id, approved, at) {
  return [
    {
      sql: "INSERT INTO review_overrides(kind, id, approved, source, updated_at) VALUES (?, ?, ?, 'override', ?) ON CONFLICT(kind, id) DO UPDATE SET approved = excluded.approved, source = excluded.source, updated_at = excluded.updated_at",
      params: [kind, id, approved ? 1 : 0, at],
    },
    {
      sql: "INSERT INTO kv_state(namespace, key, value, updated_at) VALUES ('dashboard_review', 'revision', ?, ?) ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      params: [`admin:${at}:${crypto.randomUUID()}`, at],
    },
  ];
}

async function unpublish(request, sql) {
  const body = await readJson(request);
  if (!body || typeof body.id !== "string" || !/^[0-9a-f]{64}$/.test(body.id)) return json(400, { error: "无效报告" });
  const row = await sql.prepare("SELECT id FROM public_reports WHERE id = ?").bind(body.id).first();
  if (!row) return json(400, { error: "无效报告" });
  await runBatch(sql, [
    { sql: "DELETE FROM public_reports WHERE id = ?", params: [body.id] },
    bumpProjectionRevisionStmt("reports"),
  ]);
  return json(200, { ok: true });
}

async function automation(sql) {
  const audit = await sql.prepare("SELECT at, action, unit_id, detail FROM review_audit WHERE domain = 'review' ORDER BY seq DESC LIMIT 100").all();
  return json(200, {
    enabled: false, status: "disabled", lastSuccessAt: null, reports: [], reportDiagnostics: [], reportAttempts: [],
    audit: audit.map((row) => ({ at: row.at, action: row.action, unitId: row.unit_id, detail: row.detail })),
  });
}

async function adminReports(url, sql) {
  const query = listQuery(url.searchParams, ["kind"]);
  if (!query) return json(400, { error: "报告查询参数无效" });
  const search = Boolean(query.q);
  const index = query.kind ? "public_reports_kind_recent" : "public_reports_date_id";
  const where = `${query.kind ? "kind = ? AND " : ""}date >= ? AND date <= ?${search ? " AND instr(list_text, ?) > 0" : ""}`;
  const args = [...(query.kind ? [query.kind] : []), query.from || OPEN_DAY, query.to || CLOSE_DAY, ...(search ? [query.q] : [])];
  const [count, rows] = await Promise.all([
    sql.prepare(`SELECT count(*) AS n FROM public_reports INDEXED BY ${index} WHERE ${where}`).bind(...args).first(),
    sql.prepare(`SELECT id, kind, date, body FROM public_reports INDEXED BY ${index} WHERE ${where} ORDER BY date DESC, id DESC LIMIT ? OFFSET ?`).bind(...args, query.pageSize, query.offset).all(),
  ]);
  const items = rows.flatMap((row) => {
    let body;
    try { body = JSON.parse(row.body); } catch { return []; }
    return [{ id: row.id, kind: row.kind, date: row.date, from: body.from, to: body.to, content: body.content }];
  });
  return json(200, { items, total: Number(count?.n ?? 0), page: query.page, pageSize: query.pageSize });
}

// Admin trend clocks use the stats day zone, not the report calendar.
const TREND_ZONE = "Australia/Melbourne";
const REVIEW_SCHEDULE = "08:00–23:00 每小时；夜间 23:00 / 02:00 / 05:00";

// Three indexed reads (plus the session check) stay inside the warm budget of four statements
// (test/edge-routes-bench.ts). Scalar subqueries are not used: EXPLAIN plans the audit one as a full
// scan, and "SCAN CONSTANT ROW" makes the bench counter look up a table that does not exist.
const PUBLIC_SPAN_SQL = "SELECT MIN(t) AS first_t, MAX(t) AS last_t FROM public_messages";
const LATEST_AUDIT_SQL = "SELECT at FROM review_audit WHERE domain = 'review' ORDER BY seq DESC LIMIT 1";
const INGEST_AND_REVIEW_SQL = `SELECT * FROM (SELECT 'ingested' AS kind, t AS a, NULL AS b FROM dashboard_messages ORDER BY t DESC LIMIT 1)
UNION ALL
SELECT 'meta', key, value FROM kv_state WHERE namespace = 'dashboard_review' AND key IN ('owner', 'review_state')`;

/** A missing table is "couldn't read", not a claim that review is off. Any other error still fails the request. */
async function readOne(sql, query) {
  try {
    return { ok: true, row: await sql.prepare(query).first() };
  } catch (error) {
    if (/no such table/i.test(String(error?.message ?? error))) return { ok: false, row: null };
    throw error;
  }
}

/**
 * Real admin status (#1083). lastUpdate is the newest review_audit row, lastPublishedAt the newest
 * public_messages.t, lastIngestedAt the newest dashboard_messages.t (the ingest high-water mark).
 * With no audit row and no cloud review run, state is "unknown": the page says 未知, not 未启用.
 * The bot's reviewEnabled() is not visible here, so this route never reports state "disabled".
 * `readable` is false when that source's table is missing.
 */
function automationFrom(row, readable = { audit: true, review: true, published: true, ingested: true }) {
  let status = null;
  if (readable.review && row.review_state) {
    try {
      const parsed = JSON.parse(row.review_state);
      if (parsed && typeof parsed.status === "string") status = parsed.status;
    } catch { /* a bad state blob is not a run */ }
  }
  const sawAudit = Boolean(readable.audit && row.audit_at);
  const sawRun = status === "ok" || status === "error" || status === "running" || status === "partial";
  const sawOwner = row.owner === "cloud";
  const known = (readable.audit || readable.review) && (sawAudit || sawRun || sawOwner);
  const state = !known ? "unknown" : status === "error" ? "error" : status === "ok" ? "ok" : "waiting";
  return {
    enabled: known,
    state,
    lastUpdate: sawAudit ? row.audit_at : null,
    lastPublishedAt: readable.published && row.last_t ? row.last_t : null,
    lastIngestedAt: readable.ingested && row.ingested_t ? row.ingested_t : null,
    timezone: TREND_ZONE,
    schedule: REVIEW_SCHEDULE,
  };
}

function metaBody(row, readable) {
  const automation = automationFrom(row, readable);
  return {
    historyStartDate: row.first_t ? publicDay(row.first_t, TREND_ZONE) : null,
    limitations: LIMITATIONS,
    automation,
  };
}

async function adminMetaFallback(sql) {
  const [earliest, published, audit, ingested, owner, review] = await Promise.all([
    readOne(sql, "SELECT t FROM public_messages ORDER BY t LIMIT 1"),
    readOne(sql, "SELECT t FROM public_messages ORDER BY t DESC LIMIT 1"),
    readOne(sql, "SELECT at FROM review_audit WHERE domain = 'review' ORDER BY seq DESC LIMIT 1"),
    readOne(sql, "SELECT t FROM dashboard_messages ORDER BY t DESC LIMIT 1"),
    readOne(sql, "SELECT value FROM kv_state WHERE namespace = 'dashboard_review' AND key = 'owner'"),
    readOne(sql, "SELECT value FROM kv_state WHERE namespace = 'dashboard_review' AND key = 'review_state'"),
  ]);
  return metaBody({
    first_t: earliest.row?.t ?? null,
    last_t: published.row?.t ?? null,
    audit_at: audit.row?.at ?? null,
    ingested_t: ingested.row?.t ?? null,
    owner: owner.row?.value ?? null,
    review_state: review.row?.value ?? null,
  }, {
    published: earliest.ok,
    ingested: ingested.ok,
    audit: audit.ok,
    review: owner.ok || review.ok,
  });
}

async function adminMeta(sql) {
  try {
    const [span, audit, rest] = await Promise.all([
      sql.prepare(PUBLIC_SPAN_SQL).first(),
      sql.prepare(LATEST_AUDIT_SQL).first(),
      sql.prepare(INGEST_AND_REVIEW_SQL).all(),
    ]);
    let ingested = null;
    let owner = null;
    let reviewState = null;
    for (const row of rest) {
      if (row.kind === "ingested") ingested = row.a;
      if (row.kind === "meta" && row.a === "owner") owner = row.b;
      if (row.kind === "meta" && row.a === "review_state") reviewState = row.b;
    }
    return json(200, metaBody({
      first_t: span?.first_t ?? null,
      last_t: span?.last_t ?? null,
      audit_at: audit?.at ?? null,
      ingested_t: ingested,
      owner,
      review_state: reviewState,
    }));
  } catch (error) {
    if (!/no such table/i.test(String(error?.message ?? error))) throw error;
    return json(200, await adminMetaFallback(sql));
  }
}

async function messagesByIds(sql, params) {
  if (params.getAll("ids").length !== 1) return json(400, { error: "消息查询参数无效" });
  for (const key of params.keys()) if (key !== "ids") return json(400, { error: "消息查询参数无效" });
  const ids = [];
  const seen = new Set();
  for (const part of params.get("ids").split(",")) {
    const id = part.trim();
    if (!HEX24.test(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length === 50) break;
  }
  if (!ids.length) return json(200, { items: [] });
  const rows = await sql.prepare(`SELECT id, payload, approved FROM review_candidates WHERE kind = 'message' AND id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all();
  const byId = new Map(rows.flatMap((row) => { const item = messageOf(row); return item ? [[item.id, item]] : []; }));
  return json(200, { items: ids.flatMap((id) => byId.has(id) ? [byId.get(id)] : []) });
}

async function adminMessages(url, sql, env) {
  if (url.searchParams.has("ids")) return messagesByIds(sql, url.searchParams);
  const query = listQuery(url.searchParams);
  if (!query) return json(400, { error: "消息查询参数无效" });
  const page = await readCandidates(sql, "message", query, env);
  return json(200, { items: page.items, total: page.total, page: query.page, pageSize: query.pageSize });
}

// Per-day summary rows (#704), the same reader as the origin route. Never the review queue or a message scan.
async function adminStats(url, sql) {
  for (const key of url.searchParams.keys()) if (!["from", "to"].includes(key) || url.searchParams.getAll(key).length !== 1) return json(400, { error: "统计参数无效" });
  const opts = { from: url.searchParams.get("from") ?? undefined, to: url.searchParams.get("to") ?? undefined };
  try {
    return json(200, await readDailyStats(sql, opts, Date.now()));
  } catch (error) {
    console.error({ event: "admin_stats_failed", reason: String(error?.name || "Error") });
    return json(503, { error: "统计暂不可用", code: "STATS_FAILED" });
  }
}

async function adminKnowledge(url, sql, env) {
  const query = listQuery(url.searchParams);
  if (!query) return json(400, { error: "精华查询参数无效" });
  const page = await readCandidates(sql, "knowledge", query, env);
  return json(200, { items: page.items, total: page.total, page: query.page, pageSize: query.pageSize, limitations: LIMITATIONS });
}

// A complete turn is one whose question and answer both still exist. Everything else is a standalone,
// including a question whose answer row is gone. The answer's time orders a Q&A.
function conversationSql(view, search) {
  if (view === "qa") {
    return `FROM review_candidates AS a INDEXED BY ${TIME_INDEX}
      CROSS JOIN public_turns AS t ON t.answer_id = a.id
      CROSS JOIN review_candidates AS q ON q.kind = 'message' AND q.id = t.question_id
      WHERE a.kind = 'message' AND a.list_t >= ? AND a.list_t < ?${search ? " AND (instr(q.list_text, ?) > 0 OR instr(a.list_text, ?) > 0)" : ""}`;
  }
  return `FROM review_candidates AS m INDEXED BY ${TIME_INDEX}
    WHERE m.kind = 'message' AND m.list_t >= ? AND m.list_t < ?${search ? " AND instr(m.list_text, ?) > 0" : ""}
    AND NOT EXISTS (SELECT 1 FROM public_turns AS t WHERE t.question_id = m.id
      AND EXISTS (SELECT 1 FROM review_candidates AS a WHERE a.kind = 'message' AND a.id = t.answer_id))
    AND NOT EXISTS (SELECT 1 FROM public_turns AS t WHERE t.answer_id = m.id
      AND EXISTS (SELECT 1 FROM review_candidates AS q WHERE q.kind = 'message' AND q.id = t.question_id))`;
}

function conversationArgs(start, end, needle, view) {
  if (!needle) return [start, end];
  return view === "qa" ? [start, end, needle, needle] : [start, end, needle];
}

function qaItem(row) {
  const question = messageOf({ payload: row.question, approved: row.question_approved });
  const answer = messageOf({ payload: row.answer, approved: row.answer_approved });
  if (!question || !answer) return undefined;
  return { kind: "qa", id: question.id, t: row.t, question, answer, linkedBy: row.linkedBy, sortId: row.sortId };
}

function standaloneItem(row) {
  const message = messageOf(row);
  if (!message) return undefined;
  return { kind: "standalone", id: message.id, t: row.t, message, sortId: row.sortId };
}

function withoutSort(item) {
  const { sortId, ...rest } = item;
  return rest;
}

async function conversationRows(sql, view, args, limit, offset) {
  const search = args.length > 2;
  const order = view === "qa" ? "a.list_t DESC, a.id DESC" : "m.list_t DESC, m.id DESC";
  const columns = view === "qa"
    ? "t.question_id AS id, t.linked_by AS linkedBy, a.list_t AS t, a.id AS sortId, q.payload AS question, a.payload AS answer, q.approved AS question_approved, a.approved AS answer_approved"
    : "m.id AS id, m.list_t AS t, m.id AS sortId, m.payload AS payload, m.approved AS approved";
  const rows = await sql.prepare(`SELECT ${columns} ${conversationSql(view, search)} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...args, limit, offset).all();
  const parse = view === "qa" ? qaItem : standaloneItem;
  return rows.flatMap((row) => { const item = parse(row); return item ? [item] : []; });
}

async function adminConversations(url, sql, env) {
  const query = listQuery(url.searchParams, ["view"]);
  if (!query) return json(400, { error: "问答查询参数无效" });
  const [start, end] = instantRange(query.from, query.to, reportZone(env));
  const qaArgs = conversationArgs(start, end, query.q, "qa");
  const otherArgs = conversationArgs(start, end, query.q, "other");
  // Two statements, not one scalar wrapper: the wrapper is planned as SCAN CONSTANT ROW, which is not a table.
  const [qaRow, otherRow] = await Promise.all([
    sql.prepare(`SELECT count(*) AS n ${conversationSql("qa", Boolean(query.q))}`).bind(...qaArgs).first(),
    sql.prepare(`SELECT count(*) AS n ${conversationSql("other", Boolean(query.q))}`).bind(...otherArgs).first(),
  ]);
  const qaCount = Number(qaRow?.n ?? 0);
  const otherCount = Number(otherRow?.n ?? 0);
  let items;
  if (query.view === "all") {
    const span = query.page * query.pageSize;
    const [qa, other] = await Promise.all([
      conversationRows(sql, "qa", qaArgs, span, 0),
      conversationRows(sql, "other", otherArgs, span, 0),
    ]);
    items = [...qa, ...other]
      .sort((a, b) => (a.t < b.t ? 1 : a.t > b.t ? -1 : a.sortId < b.sortId ? 1 : a.sortId > b.sortId ? -1 : 0))
      .slice(query.offset, query.offset + query.pageSize)
      .map(withoutSort);
  } else {
    items = (await conversationRows(sql, query.view, query.view === "qa" ? qaArgs : otherArgs, query.pageSize, query.offset)).map(withoutSort);
  }
  const total = query.view === "other" ? otherCount : query.view === "qa" ? qaCount : qaCount + otherCount;
  return json(200, { items, total, page: query.page, pageSize: query.pageSize, qaCount, otherCount });
}
