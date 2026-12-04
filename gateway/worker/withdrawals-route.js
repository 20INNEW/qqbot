// Admin side of withdrawal requests answered in the Worker (#228, #735). Requests are in the account
// table withdrawal_requests in D1. The Q&A they are about comes from the materialized review candidates
// and public_turns (0013). Withdrawing takes the question and its answer off the public tables the same
// way as un-approving them in review (admin-content-route.js), in one batch with the request's new status.
// The member's own request (POST /api/workspace/withdraw) belongs to the workspace, not to this group.
import { adminGate } from "./admin-auth.js";
import { json, readJson, runBatch, sqlOf } from "./d1-batch.js";
import { messagePayload, sha256Hex } from "./admin-content-route.js";
import { bumpProjectionRevisionStmt } from "./projection-cache.js";

async function messages(sql, ids) {
  if (!ids.length) return new Map();
  const marks = ids.map(() => "?").join(",");
  const rows = await sql.prepare(`SELECT id, payload FROM review_candidates WHERE kind = 'message' AND id IN (${marks})`).bind(...ids).all();
  const out = new Map();
  for (const row of rows) {
    let payload;
    try { payload = JSON.parse(row.payload); } catch { continue; }
    const clean = messagePayload(payload);
    if (clean && clean.id === row.id) out.set(row.id, clean);
  }
  return out;
}

/** The question and its answer, when both are known and paired in public_turns. */
async function pairOf(sql, questionId) {
  const turn = await sql.prepare("SELECT answer_id FROM public_turns WHERE question_id = ?").bind(questionId).first();
  if (!turn) return null;
  const found = await messages(sql, [questionId, turn.answer_id]);
  const question = found.get(questionId);
  const answer = found.get(turn.answer_id);
  return question && answer ? { question, answer } : null;
}

const shown = (m) => ({ id: m.id, t: m.t, speaker: m.speaker, text: m.text });

async function list(url, sql) {
  if ([...url.searchParams.keys()].length) return json(400, { error: "参数无效" });
  const rows = await sql.prepare("SELECT id, question_id, reason, created_at FROM withdrawal_requests WHERE status = 'pending' ORDER BY created_at, id").all();
  const items = [];
  for (const row of rows) {
    const qa = await pairOf(sql, row.question_id);
    const isPublic = !!(await sql.prepare("SELECT id FROM public_messages WHERE id = ?").bind(row.question_id).first());
    items.push({ id: row.id, questionId: row.question_id, reason: row.reason, createdAt: row.created_at, public: isPublic, qa: qa ? { question: shown(qa.question), answer: shown(qa.answer) } : null });
  }
  return json(200, { items, total: items.length });
}

async function unpublishStatements(id, at) {
  const unitId = `message:${id}`;
  const lineHash = await sha256Hex(JSON.stringify({ actor: "withdrawal", action: "unapprove", unit_id: unitId, at, nonce: crypto.randomUUID() }));
  return [
    { sql: "UPDATE review_candidates SET approved = 0 WHERE kind = 'message' AND id = ?", params: [id] },
    { sql: "DELETE FROM public_messages WHERE id = ?", params: [id] },
    { sql: "INSERT INTO review_audit(at, action, unit_id, detail, line_hash) VALUES (?,?,?,?,?) ON CONFLICT(line_hash) WHERE line_hash IS NOT NULL DO NOTHING", params: [at, "unapprove", unitId, "", lineHash] },
  ];
}

async function decide(request, sql, now) {
  const body = await readJson(request);
  if (!body || typeof body !== "object" || typeof body.id !== "string" || !["withdraw", "reject"].includes(body.decision) || Object.keys(body).some((k) => k !== "id" && k !== "decision")) {
    return json(400, { error: "参数无效" });
  }
  const row = await sql.prepare("SELECT question_id FROM withdrawal_requests WHERE id = ? AND status = 'pending'").bind(body.id).first();
  if (!row) return json(404, { error: "申请不存在或已处理" });
  const at = new Date(now()).toISOString();
  const stmts = [];
  if (body.decision === "withdraw") {
    // The answer goes with the question: alone it would show up as a standalone public message.
    const turn = await sql.prepare("SELECT answer_id FROM public_turns WHERE question_id = ?").bind(row.question_id).first();
    for (const id of turn ? [row.question_id, turn.answer_id] : [row.question_id]) stmts.push(...await unpublishStatements(id, at));
    stmts.push(bumpProjectionRevisionStmt("messages", at));
  }
  stmts.push({ sql: "UPDATE withdrawal_requests SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'", params: [body.decision === "withdraw" ? "withdrawn" : "rejected", at, body.id] });
  await runBatch(sql, stmts);
  return json(200, { ok: true });
}

export async function handleWithdrawals(request, env, now = Date.now) {
  const gate = await adminGate(request, env);
  if (gate instanceof Response) return gate;
  const sql = sqlOf(env);
  if (!sql) return json(503, { error: "撤回申请暂不可用" });
  const url = new URL(request.url);
  if (request.method === "GET" || request.method === "HEAD") return list(url, sql);
  if (request.method === "POST") return decide(request, sql, now);
  return json(405, { error: "method not allowed" });
}
