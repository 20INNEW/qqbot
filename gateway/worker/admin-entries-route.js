// Admin entry routes from D1 (#335, #1742). Distill and nominate run via the group Worker
// (admin-jobs.js, #851). Automatic checks use the publication sanitizer only.
import { publicRisk } from "../../src/dashboard/public-sanitizer.js";
import { decidePickStatements, deletePending, publishMethod, reviewStatements, upsertStatements } from "../../src/entries/write-sql.js";
import { parseAdminEntryQuery } from "../../src/entries/admin-query.js";
import { json, readJson, runBatch, sqlOf } from "./d1-batch.js";
import { adminGate } from "./admin-auth.js";
import { loadEntries } from "./public-entries-route.js";
import { bumpProjectionRevisionStmt } from "./projection-cache.js";
import { runAdminJob } from "./admin-jobs.js";

const STATUSES = ["draft", "published", "hidden"];
const TYPES = ["method", "concept", "comparison", "link", "career", "industry", "discussion"];
const EDITABLE = ["title", "conclusion", "points", "type", "topicId", "step", "mayExpire"];
const ASKER = /你(?:可以|的|要|需要|应该|先|也可以|这个|问的|说的)|楼主|题主|@/;
const RISK_LABEL = { credential: "疑似密钥", contact: "联系方式", private_data: "“请勿公开”或内部路径" };
const STALE_MONTHS = 6;

function monthsBefore(day, months) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - months);
  return date.toISOString().slice(0, 10);
}

function fieldsOf(entry) {
  const out = [["标题", entry.title], ["结论", entry.conclusion], ...entry.points.map((point, index) => [`要点 ${index + 1}`, point])];
  if (entry.discussion) {
    entry.discussion.sides.forEach((side, index) => out.push([`观点 ${index + 1}`, [side.label, ...side.reasons].join("\n")]));
    if (entry.discussion.consensus) out.push(["共识", entry.discussion.consensus]);
  }
  return out;
}

/** Hints for the reviewer. Publishing is still refused when a source is not public. */
export function edgeChecks(entry, sourceIds, now = new Date()) {
  const texts = fieldsOf(entry);
  const privacy = [];
  for (const [where, text] of texts) {
    const risk = String(text ?? "").trim() ? publicRisk(text) : null;
    if (risk && RISK_LABEL[risk]) privacy.push(`${where}含${RISK_LABEL[risk]}`);
  }
  const missing = entry.sourceIds.filter((id) => !sourceIds.has(id)).length;
  const asker = texts.flatMap(([where, text]) => { const found = ASKER.exec(text); return found ? [`${where}有“${found[0]}”`] : []; });
  const stale = entry.asOf < monthsBefore(now.toISOString().slice(0, 10), STALE_MONTHS);
  return [
    { kind: "privacy", ok: !privacy.length, note: privacy.length ? privacy.join("；") : "没有发现联系方式、密钥或“请勿公开”" },
    { kind: "sources", ok: !missing, note: missing ? `还有 ${missing} 个来源没有公开，发布会被拒绝` : `${entry.sourceIds.length} 个来源都已公开` },
    { kind: "asker", ok: !asker.length, note: asker.length ? `${asker.join("；")}，像是在对提问人说话` : "没有对提问人说的话" },
    { kind: "timeliness", ok: !stale && !entry.mayExpire, note: stale ? `信息截至 ${entry.asOf}，已超过 ${STALE_MONTHS} 个月` : entry.mayExpire ? `标了“可能过期”，信息截至 ${entry.asOf}` : `信息截至 ${entry.asOf}` },
  ];
}

async function sourceSet(sql) {
  const rows = await sql.prepare("SELECT id FROM public_messages").all();
  return new Set(rows.map((row) => row.id));
}

async function pendingOf(sql, id) {
  const row = await sql.prepare("SELECT pending_payload AS payload, pending_summary AS summary, pending_at AS at FROM entries WHERE id = ? AND pending_at IS NOT NULL").bind(id).first();
  if (!row) return null;
  const input = JSON.parse(row.payload);
  return { input, summary: row.summary, at: row.at };
}

async function topics(sql) {
  const rows = await sql.prepare("SELECT id, name, parent_id, position FROM topic_nodes ORDER BY position, id").all();
  const children = new Map();
  for (const row of rows) {
    if (!row.parent_id) continue;
    const list = children.get(row.parent_id) ?? [];
    list.push(row.name);
    children.set(row.parent_id, list);
  }
  return rows.filter((row) => !row.parent_id).map((row) => ({ id: row.id, name: row.name, steps: children.get(row.id) ?? [] }));
}

export async function handleAdminEntries(request, env) {
  const gate = await adminGate(request, env);
  if (gate instanceof Response) return gate;
  const sql = sqlOf(env);
  if (!sql) return json(503, { error: "条目库设为 D1，但还没有连上", code: "ENTRIES_D1_UNAVAILABLE" });
  const path = new URL(request.url).pathname;
  try {
    if (path === "/api/entries/distill") return runAdminJob(request, env, "entries");
    if (path === "/api/entries/picks/nominate") return runAdminJob(request, env, "picks");
    if (path === "/api/entries" && request.method === "GET") return listEntries(request, sql);
    if (path === "/api/entries/picks" && request.method === "GET") return listPicks(request, sql);
    if (request.method !== "POST") return json(405, { error: "method not allowed" });
    const body = await readJson(request);
    if (path === "/api/entries/review") return review(body, sql);
    if (path === "/api/entries/edit") return edit(body, sql);
    if (path === "/api/entries/picks") return decide(body, sql);
    return json(404, { error: "not found" });
  } catch (error) {
    console.error({ event: "admin_entries_failed", reason: String(error?.name || "Error") });
    return json(503, { error: "条目没有写入", code: "ENTRIES_D1_WRITE_FAILED" });
  }
}

async function listEntries(request, sql) {
  const query = parseAdminEntryQuery(new URL(request.url).searchParams);
  if (!query) return json(400, { error: "参数无效" });
  const where = [], params = [];
  if (query.status) { where.push("status = ?"); params.push(query.status); }
  if (query.pending) where.push("pending_at IS NOT NULL");
  // Same match as the origin: case-insensitive substring of the title (LIKE folds ASCII case only).
  if (query.q) { where.push("title LIKE ? ESCAPE '\\'"); params.push(`%${query.q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`); }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const counted = await sql.prepare(`SELECT COUNT(*) AS n FROM entries ${clause}`).bind(...params).first();
  const total = Number(counted?.n ?? 0);
  let entries;
  if (query.page) {
    const page = await sql.prepare(`SELECT id FROM entries ${clause} ORDER BY updated_at DESC, id LIMIT ? OFFSET ?`)
      .bind(...params, query.pageSize, (query.page - 1) * query.pageSize).all();
    entries = await loadEntries(sql, undefined, page.map((row) => row.id));
  } else {
    const ids = (await sql.prepare(`SELECT id FROM entries ${clause}`).bind(...params).all()).map((row) => row.id);
    const wanted = new Set(ids);
    entries = (await loadEntries(sql, query.status)).filter((entry) => wanted.has(entry.id));
  }
  const sources = await sourceSet(sql);
  const items = [];
  for (const entry of entries) {
    const pending = await pendingOf(sql, entry.id);
    items.push({ ...entry, publishMethod: publishMethod(entry.revisions), checks: edgeChecks(entry, sources), pending: pending ? { ...pending, checks: edgeChecks(pending.input, sources) } : null });
  }
  return json(200, { items, total, ...(query.page ? { page: query.page, pageSize: query.pageSize } : {}) });
}

async function listPicks(request, sql) {
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some((key) => key !== "undecided") || (params.has("undecided") && params.get("undecided") !== "1")) return json(400, { error: "参数无效" });
  const where = params.has("undecided") ? "WHERE nominated_at IS NOT NULL AND nomination_decision IS NULL" : "WHERE nominated_at IS NOT NULL";
  const rows = await sql.prepare(`SELECT id AS entry_id, nomination_reason AS reason, nominated_at, nomination_decision AS decision, nomination_decided_at AS decided_at FROM entries ${where} ORDER BY nominated_at DESC, id`).all();
  const sources = await sourceSet(sql);
  const entries = new Map((await loadEntries(sql)).map((entry) => [entry.id, entry]));
  const items = [];
  for (const row of rows) {
    const entry = entries.get(row.entry_id) ?? null;
    items.push({
      entryId: row.entry_id, reason: row.reason, nominatedAt: row.nominated_at, decision: row.decision, decidedAt: row.decided_at,
      entry: entry ? { ...entry, checks: edgeChecks(entry, sources), pending: null } : null,
    });
  }
  return json(200, { items, total: items.length });
}

async function review(body, sql) {
  const pendingAction = body && (body.pending === "apply" || body.pending === "discard") && body.status === undefined;
  if (!body || typeof body.id !== "string" || (!pendingAction && !STATUSES.includes(body.status))) return json(400, { error: "参数无效" });
  const entries = await loadEntries(sql);
  const entry = entries.find((item) => item.id === body.id);
  if (!entry) return json(404, { error: "条目不存在" });
  const now = new Date().toISOString();
  if (body.pending === "discard") {
    const pending = await pendingOf(sql, entry.id);
    if (!pending) return json(404, { error: "没有待审核的更新" });
    await runBatch(sql, [deletePending(entry.id)]);
    return json(200, { ok: true });
  }
  if (body.pending === "apply") {
    const pending = await pendingOf(sql, entry.id);
    if (!pending) return json(404, { error: "没有待审核的更新" });
    const sources = await sourceSet(sql);
    const missing = pending.input.sourceIds.filter((id) => !sources.has(id));
    if (missing.length) return json(409, { error: "还有来源问答未公开，先公开来源再发布条目", missing: missing.length });
    await runBatch(sql, [...upsertStatements(pending.input, pending.summary, now, entry.status, { status: "published" }), deletePending(entry.id), bumpProjectionRevisionStmt("entries", now)]);
    return json(200, { ok: true });
  }
  if (body.status === "published") {
    const sources = await sourceSet(sql);
    const missing = entry.sourceIds.filter((id) => !sources.has(id));
    if (missing.length) return json(409, { error: "还有来源问答未公开，先公开来源再发布条目", missing: missing.length });
  }
  if (entry.status !== body.status) await runBatch(sql, [...reviewStatements(entry.id, entry.status, body.status, now), bumpProjectionRevisionStmt("entries", now)]);
  return json(200, { ok: true });
}

function textOk(value, max) {
  return typeof value === "string" && [...value].length >= 1 && [...value].length <= max;
}

async function edit(body, sql) {
  if (!body || typeof body !== "object" || Object.keys(body).some((key) => !["id", "fields", "pending"].includes(key)) || typeof body.id !== "string"
    || (body.pending !== undefined && typeof body.pending !== "boolean")) return json(400, { error: "参数无效" });
  const fields = body.fields;
  if (!fields || typeof fields !== "object" || Array.isArray(fields) || !Object.keys(fields).length || Object.keys(fields).some((key) => !EDITABLE.includes(key))) return json(400, { error: "参数无效" });
  if (("title" in fields && typeof fields.title !== "string") || ("conclusion" in fields && typeof fields.conclusion !== "string")
    || ("points" in fields && (!Array.isArray(fields.points) || !fields.points.every((point) => typeof point === "string")))
    || ("type" in fields && !TYPES.includes(fields.type)) || ("mayExpire" in fields && typeof fields.mayExpire !== "boolean")
    || ("topicId" in fields && fields.topicId !== null && typeof fields.topicId !== "string") || ("step" in fields && fields.step !== null && !Number.isSafeInteger(fields.step))) return json(400, { error: "参数无效" });
  const entries = await loadEntries(sql);
  const entry = entries.find((item) => item.id === body.id);
  if (!entry) return json(404, { error: "条目不存在" });
  const pending = body.pending === true ? await pendingOf(sql, entry.id) : null;
  if (body.pending === true && !pending) return json(404, { error: "没有待审核的更新" });
  if (entry.status === "published" && body.pending !== true) return json(409, { error: "已发布的条目只能通过更新修改" });
  const base = pending ? pending.input : entry;
  const topicId = "topicId" in fields ? fields.topicId : base.topicId ?? null;
  const step = "step" in fields ? fields.step : topicId === null || topicId !== (base.topicId ?? null) ? null : base.step ?? null;
  const catalog = await topics(sql);
  const topic = topicId === null ? undefined : catalog.find((item) => item.id === topicId);
  if (topicId !== null && !topic) return json(400, { error: "专题不存在" });
  if (step !== null && (!topic || step < 0 || step >= topic.steps.length)) return json(400, { error: "专题没有这一步" });
  const next = {
    id: entry.id,
    title: "title" in fields ? fields.title : base.title,
    conclusion: "conclusion" in fields ? fields.conclusion : base.conclusion,
    points: "points" in fields ? fields.points : base.points,
    type: "type" in fields ? fields.type : base.type,
    discussion: base.discussion ?? null,
    topicId, step, asOf: base.asOf, mayExpire: "mayExpire" in fields ? fields.mayExpire : base.mayExpire,
    sourceIds: base.sourceIds, relatedIds: base.relatedIds,
  };
  if (!textOk(next.title, 80) || !textOk(next.conclusion, 300) || !Array.isArray(next.points) || next.points.length > 12 || !next.points.every((point) => textOk(point, 300))) return json(400, { error: "条目内容不符合要求" });
  if ((next.type === "discussion") !== !!next.discussion) return json(400, { error: "条目内容不符合要求" });
  const now = new Date().toISOString();
  if (pending) {
    const payload = JSON.stringify({ ...pending.input, ...next, id: entry.id });
    await runBatch(sql, [{ sql: "UPDATE entries SET pending_payload = ?, pending_summary = ?, pending_at = ? WHERE id = ?", params: [payload, pending.summary, now, entry.id] }]);
    return json(200, { ok: true });
  }
  await runBatch(sql, [...upsertStatements(next, "管理员修改", now, entry.status), bumpProjectionRevisionStmt("entries", now)]);
  return json(200, { ok: true });
}

async function decide(body, sql) {
  if (!body || typeof body.entryId !== "string" || !["confirm", "reject", "unfeature"].includes(body.decision)) return json(400, { error: "参数无效" });
  const entries = await loadEntries(sql);
  const entry = entries.find((item) => item.id === body.entryId);
  if (!entry) return json(404, { error: "条目不存在" });
  if (body.decision === "confirm" && entry.status !== "published") return json(409, { error: "条目还没有发布，不能精选" });
  const now = new Date().toISOString();
  const stmts = [...decidePickStatements(body.entryId, body.decision, now)];
  if (body.decision !== "reject") stmts.push(bumpProjectionRevisionStmt("entries", now));
  await runBatch(sql, stmts);
  return json(200, { ok: true });
}
