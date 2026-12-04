import { publicRisk, cleanPublicText } from "../../src/dashboard/public-sanitizer.js";
import { USER_COOKIE } from "../../src/accounts/auth-api.js";
import { takeCounterStmt } from "../../src/db/rate-counters.js";
import { cookie, csrfOk, json, readJson } from "./http.js";
import { sqlOf } from "./d1-batch.js";
import { beijingDay } from "../lib/discussion-day.js";

const ANSWER_ID = /^[0-9a-f]{24}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isoNow = () => new Date().toISOString();

function discussionPage(url) {
  const page = Number(url.searchParams.get("page") ?? 1);
  const pageSize = Number(url.searchParams.get("pageSize") ?? 20);
  if (url.searchParams.getAll("page").length > 1 || url.searchParams.getAll("pageSize").length > 1 ||
      !Number.isSafeInteger(page) || page < 1 || page > 1000 ||
      !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50) return undefined;
  return { page, pageSize, offset: (page - 1) * pageSize };
}

async function userId(request, sql) {
  const token = cookie(request, USER_COOKIE);
  if (!/^[0-9a-f]{64}$/.test(token)) return undefined;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const row = await sql.prepare("SELECT s.user_id FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'")
    .bind(hash, isoNow()).first();
  return row?.user_id;
}

async function answerIsPublic(sql, answerId) {
  return !!await sql.prepare(`SELECT 1 AS visible FROM public_turns t
    JOIN public_messages q ON q.id = t.question_id AND q.role = 'user'
    JOIN public_messages a ON a.id = t.answer_id AND a.role = 'bot'
    WHERE t.answer_id = ?`).bind(answerId).first();
}

async function sourceIsPublic(sql, sourceId) {
  const message = await sql.prepare("SELECT role FROM public_messages WHERE id = ?").bind(sourceId).first();
  return message?.role === 'user' || (message?.role === 'bot' && await answerIsPublic(sql, sourceId));
}

// A standalone public message stays a message; it is never given a fabricated bot answer.
const sourceJoin = `JOIN public_messages s ON s.id = d.source_id
  LEFT JOIN public_turns t ON t.answer_id = d.source_id
  LEFT JOIN public_messages q ON q.id = t.question_id AND q.role = 'user'
  LEFT JOIN public_messages a ON a.id = t.answer_id AND a.role = 'bot'`;
const sourceVisible = `(s.role = 'user' OR (q.id IS NOT NULL AND a.id IS NOT NULL))`;
const sourceFields = `d.source_id AS sourceId, a.id AS answerId, COALESCE(q.id, s.id) AS questionId,
  COALESCE(q.text, s.text) AS question, COALESCE(a.text, '') AS answer`;

function validBody(body) {
  if (!body || typeof body !== "string" || body.trim().length < 1 || body.length > 2000) return undefined;
  const text = body.trim();
  if (publicRisk(text)) return undefined;
  return cleanPublicText(text);
}

function reservePostStatement(sql, owner, now, submissionId) {
  const day = beijingDay(now);
  const expiresAt = Date.parse(`${day}T00:00:00Z`) + 3 * 86_400_000;
  return takeCounterStmt(sql, {
    namespace: "discussion_daily",
    subject: owner,
    window: day,
    limit: 5,
    meta: submissionId,
    expiresAt,
  });
}

async function createThread(request, sql) {
  if (!csrfOk(request)) return json(403, { error: "请求来源不合法" });
  const owner = await userId(request, sql);
  if (!owner) return json(401, { error: "请先登录后参与讨论" });
  const body = await readJson(request, 8 * 1024);
  const answerId = body?.answerId;
  const sourceId = body?.sourceId ?? answerId;
  if (body?.sourceId !== undefined && answerId !== undefined) return json(400, { error: "只能指定一个讨论来源" });
  const content = validBody(body?.body);
  if (!ANSWER_ID.test(sourceId || "") || !content) return json(400, { error: "讨论内容或来源编号无效" });
  if (!(answerId ? await answerIsPublic(sql, answerId) : await sourceIsPublic(sql, sourceId))) return json(404, { error: "这条来源当前不可公开讨论" });
  const now = isoNow();
  const day = beijingDay(now);
  const discussionId = crypto.randomUUID();
  const postId = crypto.randomUUID();
  const reserved = await sql.batch([
    reservePostStatement(sql, owner, now, postId),
    sql.prepare(`INSERT INTO public_discussions(id, source_id, created_by, created_at)
      SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM rate_counters WHERE namespace = 'discussion_daily' AND subject = ? AND window = ? AND meta = ?)`)
      .bind(discussionId, sourceId, owner, now, owner, day, postId),
    sql.prepare(`INSERT INTO discussion_posts(id, discussion_id, parent_id, user_id, body, status, created_at)
      SELECT ?, ?, NULL, ?, ?, 'pending', ? WHERE EXISTS (SELECT 1 FROM public_discussions WHERE id = ?)`)
      .bind(postId, discussionId, owner, content, now, discussionId),
  ]);
  if (!reserved[0]?.changes) return json(429, { error: "今天提交次数已达上限" });
  return json(202, { id: discussionId, postId, status: "pending", message: "已提交，审核通过后会公开" });
}

async function createReply(request, sql, discussionId) {
  if (!csrfOk(request)) return json(403, { error: "请求来源不合法" });
  const owner = await userId(request, sql);
  if (!owner) return json(401, { error: "请先登录后参与讨论" });
  const body = await readJson(request, 8 * 1024);
  const parentId = body?.parentId;
  const content = validBody(body?.body);
  if (!UUID.test(discussionId) || !content || (parentId !== undefined && !UUID.test(parentId))) return json(400, { error: "回复内容或编号无效" });
  const thread = await sql.prepare(`SELECT d.source_id, root.id AS root_id FROM public_discussions d
    JOIN discussion_posts root ON root.discussion_id = d.id AND root.parent_id IS NULL AND root.status = 'approved'
    WHERE d.id = ?`).bind(discussionId).first();
  if (!thread || !await sourceIsPublic(sql, thread.source_id)) return json(404, { error: "讨论当前不可用" });
  const effectiveParentId = parentId ?? thread.root_id;
  if (!UUID.test(effectiveParentId)) return json(400, { error: "回复目标不存在" });
  if (effectiveParentId) {
    const parent = await sql.prepare("SELECT 1 AS visible FROM discussion_posts WHERE id = ? AND discussion_id = ? AND status = 'approved'").bind(effectiveParentId, discussionId).first();
    if (!parent) return json(404, { error: "回复目标不存在" });
  }
  const now = isoNow();
  const day = beijingDay(now);
  const postId = crypto.randomUUID();
  const reserved = await sql.batch([
    reservePostStatement(sql, owner, now, postId),
    sql.prepare(`INSERT INTO discussion_posts(id, discussion_id, parent_id, user_id, body, status, created_at)
      SELECT ?, ?, ?, ?, ?, 'pending', ? WHERE EXISTS (SELECT 1 FROM rate_counters WHERE namespace = 'discussion_daily' AND subject = ? AND window = ? AND meta = ?)`)
      .bind(postId, discussionId, effectiveParentId, owner, content, now, owner, day, postId),
  ]);
  if (!reserved[0]?.changes) return json(429, { error: "今天提交次数已达上限" });
  return json(202, { postId, status: "pending", message: "已提交，审核通过后会公开" });
}

async function listForSource(sql, sourceId, url, answerOnly = false) {
  if (!ANSWER_ID.test(sourceId || "") || !(answerOnly ? await answerIsPublic(sql, sourceId) : await sourceIsPublic(sql, sourceId))) return json(404, { error: "来源当前不可用" });
  const page = discussionPage(url);
  if (!page) return json(400, { error: "讨论分页参数无效" });
  const from = `FROM public_discussions d JOIN discussion_posts root ON root.discussion_id = d.id ${sourceJoin}
    WHERE d.source_id = ? AND root.parent_id IS NULL AND root.status = 'approved' AND ${sourceVisible}`;
  const [count, rows] = await Promise.all([
    sql.prepare(`SELECT count(*) AS n ${from}`).bind(sourceId).first(),
    sql.prepare(`SELECT d.id, ${sourceFields}, root.id AS postId, root.body,
    root.created_at AS createdAt,
    (SELECT count(*) FROM discussion_posts p WHERE p.discussion_id = d.id AND p.status = 'approved' AND p.parent_id IS NOT NULL) AS replyCount,
    (SELECT max(p.created_at) FROM discussion_posts p WHERE p.discussion_id = d.id AND p.status = 'approved') AS updatedAt
      ${from} ORDER BY updatedAt DESC, d.id DESC LIMIT ? OFFSET ?`).bind(sourceId, page.pageSize, page.offset).all(),
  ]);
  return json(200, { items: rows.map((row) => ({ ...row, author: "社区成员" })), total: Number(count?.n ?? 0), page: page.page, pageSize: page.pageSize });
}

async function readThread(sql, discussionId) {
  if (!UUID.test(discussionId || "")) return json(404, { error: "讨论不存在" });
  const root = await sql.prepare(`SELECT d.id, ${sourceFields}, p.id AS postId, p.body, p.created_at AS createdAt
    FROM public_discussions d JOIN discussion_posts p ON p.discussion_id = d.id ${sourceJoin}
    WHERE d.id = ? AND p.parent_id IS NULL AND p.status = 'approved' AND ${sourceVisible}`).bind(discussionId).first();
  if (!root) return json(404, { error: "讨论不存在" });
  const posts = await sql.prepare(`SELECT id, parent_id AS parentId, body, created_at AS createdAt
    FROM discussion_posts WHERE discussion_id = ? AND status = 'approved' ORDER BY created_at, id`).bind(discussionId).all();
  return json(200, { discussion: { ...root, author: "社区成员" }, posts: posts.map((post) => ({ ...post, author: "社区成员" })) });
}

async function listAll(sql, url) {
  const page = discussionPage(url);
  if (!page) return json(400, { error: "讨论分页参数无效" });
  const from = `FROM public_discussions d
    JOIN discussion_posts root ON root.discussion_id = d.id AND root.parent_id IS NULL AND root.status = 'approved'
    ${sourceJoin} WHERE ${sourceVisible}`;
  const [count, rows] = await Promise.all([
    sql.prepare(`SELECT count(*) AS n ${from}`).first(),
    sql.prepare(`SELECT d.id, ${sourceFields}, root.id AS postId, root.body, root.created_at AS createdAt,
      (SELECT count(*) FROM discussion_posts p WHERE p.discussion_id = d.id AND p.status = 'approved' AND p.parent_id IS NOT NULL) AS replyCount,
      (SELECT max(p.created_at) FROM discussion_posts p WHERE p.discussion_id = d.id AND p.status = 'approved') AS updatedAt
      ${from} ORDER BY updatedAt DESC, d.id DESC LIMIT ? OFFSET ?`).bind(page.pageSize, page.offset).all(),
  ]);
  return json(200, { items: rows.map((row) => ({ ...row, author: "社区成员" })), total: Number(count?.n ?? 0), page: page.page, pageSize: page.pageSize });
}

export async function handlePublicDiscussions(request, env) {
  const sql = sqlOf(env);
  if (!sql) return json(503, { error: "讨论服务暂不可用" });
  const url = new URL(request.url);
  if (url.pathname === "/api/public/discussions") {
    if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: "method not allowed" });
    const answerIds = url.searchParams.getAll("answerId");
    const sourceIds = url.searchParams.getAll("sourceId");
    const discussionIds = url.searchParams.getAll("id");
    if (answerIds.length + sourceIds.length + discussionIds.length === 0 && [...url.searchParams.keys()].every((key) => ["page", "pageSize"].includes(key))) return listAll(sql, url);
    const pageKeys = [...url.searchParams.keys()].filter((key) => key === "page" || key === "pageSize");
    if (answerIds.length + sourceIds.length + discussionIds.length !== 1 ||
      [...url.searchParams.keys()].some((key) => !["answerId", "sourceId", "id", "page", "pageSize"].includes(key)) ||
      (discussionIds.length && pageKeys.length)) return json(400, { error: "讨论查询参数无效" });
    return answerIds.length ? listForSource(sql, answerIds[0], url, true) : sourceIds.length ? listForSource(sql, sourceIds[0], url) : readThread(sql, discussionIds[0]);
  }
  if (request.method !== "POST") return json(404, { error: "讨论服务不可用" });
  if (url.pathname === "/api/discussions") return createThread(request, sql);
  const match = url.pathname.match(/^\/api\/discussions\/([0-9a-f-]{36})\/replies$/);
  return match ? createReply(request, sql, match[1]) : json(404, { error: "not found" });
}
