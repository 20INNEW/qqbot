// Public meta, messages, stats, knowledge, conversations and reports (#335). The topic feed is 404 (#906).
// Rows are the materialized projection. Raw session logs are not read here.
// Field lists are built here. Stored rows are not spread into the response.
// Whole-projection work (validating every message, nickname maps, the Q&A index) is done once per
// projection revision and kept in isolate memory; a request presents only the rows it returns.
import { createHash } from "node:crypto";
import { nicknameMapsFromRows, presentMessage, presentSpeaker } from "../../src/dashboard/nicknames.js";
import { presentConversation, presentKnowledge } from "../../src/dashboard/present.js";
import { cleanPublicText, publicRisk } from "../../src/dashboard/public-sanitizer.js";
import { contributorPage, entryContributors, presentContributors, withAttributions } from "../../src/dashboard/attribution-core.js";
import { conversationWithLevels, withLevel } from "../../src/contributors/public-levels.js";
import { showsOriginalNicknames } from "../../src/accounts/viewer.js";
// The slug is the pseudonymized question (#1574): qaPublicPath, never qaCanonicalPath on the stored text.
import { qaPublicPath } from "../../src/dashboard/qa-permalink.js";
import { lowInfoField } from "../lib/qa-info.js";
import { collapseDuplicateQa } from "../lib/qa-list.js";
import { HEX24, validMessage } from "../lib/public-message.js";
import { hexPrefixUpper, uniquePrefixedId } from "../lib/id-prefix.js";
import { pickQaCode, questionPrefixCounts } from "../lib/qa-code-pick.js";
import { json, sqlOf } from "./d1-batch.js";
import { bumpProjectionRevision, cached, peek, peekSettled, projectionRevision } from "./projection-cache.js";
import { publicDay, reportZone } from "./public-day.js";
import { contributorView, weeklySections } from "./contributors.js";
import { visibleEntries } from "./public-entries-route.js";
import { filterBySearch, foldSearch } from "../../src/dashboard/search-query.js";
import { redactDigest, redactPublicAccounts } from "../lib/public-accounts.js";
import { REPORT_PUBLIC_ID, reportPublicId } from "../lib/report-permalink.js";

const DESCRIPTION = "Joye 非官方粉丝群公开精选 · 价值粗筛及审核后发布 · 非完整 QQ 历史";
const LIMITATIONS = "精选内容、最小脱敏；审核侧重信息价值、上下文与明显错误，不代表事实核验。未收录图片、语音与私信。日期按墨尔本时间。";
const DELETION = "如需反馈或删除内容，请在原 QQ 群联系群管理员，并提供本页消息时间或精华标题。";
const SHA = /^[0-9a-f]{7,40}$/;
// `level` is the speaker's contributor level (#741), present only when shown; the origin's message carries it too.
const MESSAGE_KEYS = ["id", "t", "role", "speaker", "text", "level"];

function finish(response, request) {
  if (request.method !== "HEAD") return response;
  return new Response(null, { status: response.status, headers: response.headers });
}

function parseQuery(params) {
  const allowed = new Set(["q", "from", "to", "page", "pageSize", "ids"]);
  for (const key of params.keys()) if (!allowed.has(key) || params.getAll(key).length !== 1) return { error: "无效查询参数" };
  const q = params.get("q") ?? "";
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  if ([...q].length > 120) return { error: "搜索最多 120 字" };
  for (const day of [from, to]) if (day && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day)) return { error: "日期格式错误" };
  if (from && to && from > to) return { error: "日期范围错误" };
  const page = Number(params.get("page") ?? 1);
  const pageSize = Number(params.get("pageSize") ?? 20);
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50) return { error: "分页参数超出范围" };
  const ids = params.has("ids") ? params.get("ids").split(",") : [];
  if (ids.length > 50 || ids.some((id) => !HEX24.test(id))) return { error: "来源标识无效" };
  return { q, from, to, page, pageSize, ids };
}

function joinInfo(raw) {
  if (!raw || typeof raw !== "object") return null;
  const { text, url, label } = raw;
  if (typeof text !== "string" || !text.trim() || [...text.trim()].length > 300) return null;
  const out = { text: text.trim() };
  let link;
  try { if (typeof url === "string") link = new URL(url); } catch { /* leave the link out */ }
  if (link?.protocol === "https:" && !link.username && !link.password) {
    out.url = link.href;
    if (typeof label === "string" && label.trim() && [...label.trim()].length <= 16) out.label = label.trim();
  }
  return out;
}

function knowledgeOf(rows, messageIds) {
  const out = [];
  for (const row of rows) {
    let sourceIds;
    try { sourceIds = JSON.parse(row.source_ids); } catch { continue; }
    if (!Array.isArray(sourceIds) || !sourceIds.length || sourceIds.some((id) => !messageIds.has(id))) continue;
    if (!["qa", "discussion", "reference"].includes(row.kind) || publicRisk(row.topic) || publicRisk(row.summary)) continue;
    out.push({
      id: row.id, createdAt: row.created_at, kind: row.kind, topic: cleanPublicText(row.topic),
      summary: cleanPublicText(row.summary), confidence: row.confidence === "high" ? "high" : "low", sourceIds: [...new Set(sourceIds)],
    });
  }
  return out;
}

/** The maps from the pseudonyms and member_nicks rows; shared with the cloud jobs (src/dashboard/nicknames.ts). */
export const nicknameMaps = nicknameMapsFromRows;

async function originalNames(request, env) {
  try {
    const viewer = await (await import("./accounts.js")).sessionViewer(request, env);
    return !!viewer && showsOriginalNicknames(viewer);
  } catch {
    return false;
  }
}

function filterMessages(bundle, messages, query, zone) {
  const q = query.q.toLowerCase();
  return messages.filter((message) => (!query.ids.length || query.ids.includes(message.id))
    && (!query.q || redactPublicAccounts(message.text).toLowerCase().includes(q))
    && (!query.from || bundle.day(message.t, zone) >= query.from)
    && (!query.to || bundle.day(message.t, zone) <= query.to));
}

function statsOf(bundle, messages, zone) {
  const days = new Map();
  for (const message of messages) {
    const day = bundle.day(message.t, zone);
    const row = days.get(day) ?? { user: 0, bot: 0 };
    row[message.role] += 1;
    days.set(day, row);
  }
  return {
    total: messages.length,
    totalUser: messages.filter((message) => message.role === "user").length,
    totalBot: messages.filter((message) => message.role === "bot").length,
    activeSpeakers: new Set(messages.filter((message) => message.role === "user").map((message) => message.speaker)).size,
    dailyTrend: [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, counts]) => ({ date, ...counts })),
  };
}

function qaCandidates(messageId) {
  const out = [];
  for (let n = 8; n <= 23; n++) out.push(messageId.slice(0, n));
  for (let n = 1; n <= 64; n++) out.push(createHash("sha256").update(`${messageId}:${n}`).digest("hex").slice(0, 8));
  return out;
}

async function qaCode(sql, messageId, used, counts) {
  // Privacy invariant (#1775 4A): public routes read/write ONLY dashboard_messages(id, qa_code), never text/speaker/group_id.
  const existing = await sql.prepare("SELECT qa_code FROM dashboard_messages WHERE id = ?").bind(messageId).first();
  if (!existing) return undefined;
  if (existing.qa_code) {
    used.add(existing.qa_code);
    return existing.qa_code;
  }
  // A shared prefix is not stored for either question. A row that already exists is returned as-is (#1688).
  const candidates = qaCandidates(messageId);
  for (;;) {
    const code = pickQaCode(messageId, candidates, used, counts);
    if (!code) return undefined;
    try {
      const [updated] = await sql.batch([
        sql.prepare("UPDATE dashboard_messages SET qa_code = ? WHERE id = ? AND qa_code IS NULL").bind(code, messageId),
        bumpProjectionRevision(sql, "messages"),
      ]);
      if (updated?.changes) {
        used.add(code);
        return code;
      }
      const again = await sql.prepare("SELECT qa_code FROM dashboard_messages WHERE id = ?").bind(messageId).first();
      if (again?.qa_code) {
        used.add(again.qa_code);
        return again.qa_code;
      }
      return undefined;
    } catch {
      const again = await sql.prepare("SELECT qa_code FROM dashboard_messages WHERE id = ?").bind(messageId).first();
      if (again?.qa_code) {
        used.add(again.qa_code);
        return again.qa_code;
      }
      used.add(code);
    }
  }
}

// Each turn with the topic of its question, the same shape the origin adds to Q&A items (topicOfContent, #557).
// Joined here so neither the projection nor a read by key costs another statement.
const TURNS = "SELECT public_turns.question_id, public_turns.answer_id, public_turns.linked_by, public_turns.context_ids, topic_nodes.id AS topic_id, topic_nodes.name AS topic_name FROM public_turns LEFT JOIN topic_labels ON topic_labels.kind = 'qa' AND topic_labels.content_id = public_turns.question_id AND topic_labels.status = 'applied' LEFT JOIN topic_nodes ON topic_nodes.id = topic_labels.topic_id AND topic_nodes.parent_id IS NULL";
const PROJECTION_DOMAINS = ["messages", "entries", "topics", "meta"];
const topicOf = (turn) => (turn.topic_id && turn.topic_name ? { topic: { id: turn.topic_id, slug: turn.topic_id, name: turn.topic_name } } : {});

/** `maps` is the base nickname table (no viewer, no attributions), so every visitor gets the same path (#1574). */
async function conversationsOf(sql, messages, turns, codes, maps) {
  const map = new Map(messages.map((message) => [message.id, message]));
  const grouped = new Set();
  const orphaned = new Set();
  const result = [];
  const counts = questionPrefixCounts(turns.map((turn) => turn.question_id));
  const used = new Set(codes.values());
  for (const turn of turns) {
    const question = map.get(turn.question_id);
    const answer = map.get(turn.answer_id);
    if (!question || !answer || question.role !== "user" || answer.role !== "bot") {
      orphaned.add(turn.question_id);
      orphaned.add(turn.answer_id);
      continue;
    }
    let contextIds = [];
    try { contextIds = JSON.parse(turn.context_ids); } catch { contextIds = []; }
    const context = Array.isArray(contextIds) ? contextIds.map((id) => map.get(id)) : [];
    const safe = context.every(Boolean) && context.reduce((sum, message) => sum + message.text.length, 0) <= 4000
      ? context.map((message) => ({ id: message.id, t: message.t, role: message.role, speaker: message.speaker, text: message.text }))
      : undefined;
    grouped.add(question.id);
    grouped.add(answer.id);
    // Every code comes from one read; qaCode() runs only for a question that has none yet (#762).
    let code = codes.get(question.id);
    if (!code) {
      code = await qaCode(sql, question.id, used, counts);
      if (code) codes.set(question.id, code);
    }
    result.push({
      kind: "qa", id: question.id, t: answer.t, question, answer, linkedBy: turn.linked_by === "legacy" ? "legacy" : "recorded",
      ...(safe?.length ? { context: safe } : {}),
      ...(code ? { code, path: qaPublicPath(code, question.text, maps) } : {}),
      ...lowInfoField(question.text, answer.text),
      ...topicOf(turn),
    });
  }
  for (const message of messages) if (!grouped.has(message.id) && !orphaned.has(message.id)) result.push({ kind: "standalone", id: message.id, t: message.t, message });
  return result.sort((a, b) => b.t.localeCompare(a.t) || a.id.localeCompare(b.id));
}

/**
 * Everything derived from the whole projection, read in one round of parallel statements.
 * Shared by every request of this isolate until the revision changes: never mutate it.
 */
async function loadBundle(sql, revision) {
  const [messageRows, knowledgeRows, turns, codeRows, meta, maps] = await Promise.all([
    sql.prepare("SELECT id, t, role, speaker, text FROM public_messages ORDER BY t DESC, id").all(),
    sql.prepare("SELECT id, created_at, kind, topic, summary, confidence, source_ids FROM public_knowledge ORDER BY created_at DESC, id").all(),
    sql.prepare(TURNS).all(),
    sql.prepare("SELECT id, qa_code FROM dashboard_messages WHERE qa_code IS NOT NULL").all(),
    metaIn(sql, revision),
    nicknamesIn(sql, revision),
  ]);
  const messages = messageRows.map(validMessage).filter(Boolean);
  const ids = new Set(messages.map((message) => message.id));
  const knowledge = knowledgeOf(knowledgeRows, ids);
  const codes = new Map(codeRows.map((row) => [row.id, row.qa_code]));
  const conversations = await conversationsOf(sql, messages, turns, codes, maps);
  // Folded, redacted search text once per revision. A search then only runs includes (#1657).
  const conversationSearch = new Map();
  for (const item of conversations) {
    const parts = item.kind === "qa" ? [item.question.text, item.answer.text] : [item.message.text];
    conversationSearch.set(item, parts.map((part) => foldSearch(redactPublicAccounts(part))));
  }
  const days = new Map();
  const history = new Map();
  return {
    meta, messages, ids, knowledge, conversations, conversationSearch,
    maps,
    byCode: new Map([...codes].map(([messageId, code]) => [code, messageId])),
    knowledgeById: new Map(knowledge.map((item) => [item.id, item])),
    conversationById: new Map(conversations.flatMap((item) => item.kind === "qa"
      ? [[item.id, item], [item.answer.id, item]]
      : [[item.id, item]])),
    day(t, zone) {
      const key = `${zone}\n${t}`;
      let day = days.get(key);
      if (day === undefined) { day = publicDay(t, zone); days.set(key, day); }
      return day;
    },
    /** First public day and the newest message time, as meta reports them. */
    history(zone) {
      if (!history.has(zone)) {
        const sorted = messages.map((message) => this.day(message.t, zone)).filter(Boolean).sort();
        const last = [...messages].sort((a, b) => a.t.localeCompare(b.t)).at(-1)?.t ?? null;
        history.set(zone, { first: sorted[0] ?? null, last });
      }
      return history.get(zone);
    },
  };
}

function projection(sql, revision) {
  return cached(sql, "public-projection", revision, () => loadBundle(sql, revision));
}

const HISTORY_BATCH = 50;

/**
 * The t of the first valid message in this order. Messages are walked in small pages until one passes
 * validMessage (the rule the projection uses), so a withdrawn or unsafe row never counts. Nearly always the first row.
 */
async function edgeMessageTime(sql, order) {
  for (let offset = 0; ; offset += HISTORY_BATCH) {
    const rows = await sql.prepare(`SELECT id, t, role, speaker, text FROM public_messages ORDER BY t ${order}, id LIMIT ? OFFSET ?`).bind(HISTORY_BATCH, offset).all();
    for (const row of rows) { const message = validMessage(row); if (message) return message.t; }
    if (rows.length < HISTORY_BATCH) return null;
  }
}

/**
 * What /api/public/meta reports: kv_state 'projection' + the two ends of public_messages (#1339),
 * cached per messages+meta revision so it never shares or thrashes the projection-meta slot.
 */
function metaRouteData(sql, revision, zone) {
  return cached(sql, `public-meta:${zone}`, revision, async () => {
    const [values, first, last] = await Promise.all([readMeta(sql), edgeMessageTime(sql, "ASC"), edgeMessageTime(sql, "DESC")]);
    return { values, history: { first: first === null ? null : publicDay(first, zone) || null, last } };
  });
}

async function readMeta(sql) {
  const rows = await sql.prepare("SELECT key, value FROM kv_state WHERE namespace = 'projection'").all();
  return new Map(rows.map((row) => [row.key, row.value]));
}

/** projection kv_state as a map. A handful of rows. */
function projectionMeta(sql, revision) {
  return cached(sql, "projection-meta", revision, () => readMeta(sql));
}

/**
 * For code running inside another slot's build: a slot cached() would wait on can hang, and then the
 * outer build hangs with it (#1319). Take the cached value if there is one, else read without a slot.
 */
function metaIn(sql, revision) {
  return peekSettled(sql, "projection-meta", revision) ?? readMeta(sql);
}

async function readNicknames(sql, meta) {
  const rows = await sql.prepare("SELECT ('群友' || seq) AS label, nick FROM dashboard_pseudonyms ORDER BY seq").all();
  return nicknameMaps(rows, meta.get("admin_label"), rows);
}

function nicknamesIn(sql, revision) {
  return peekSettled(sql, "nicknames", revision) ?? metaIn(sql, revision).then((meta) => readNicknames(sql, meta));
}

/** #857: the search page is closed with the rest of the public site, as on the origin. */
export async function publicEnabled(env) {
  const sql = sqlOf(env);
  if (!sql) return true;
  const revision = await projectionRevision(sql, "meta");
  return (await cached(sql, "projection-meta:meta", revision, () => readMeta(sql))).get("public_enabled") !== "0";
}

/** Nickname maps from pseudonyms and member_nicks (about 100 rows each). */
export function nicknames(sql, revision) {
  return cached(sql, "nicknames", revision, async () => readNicknames(sql, await metaIn(sql, revision)));
}

const MESSAGE_COLUMNS = "SELECT id, t, role, speaker, text FROM public_messages";

/** Valid public messages with these ids, newest first like the projection. Unknown or unsafe ids are left out. */
async function messagesById(sql, ids) {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const rows = await sql.prepare(`${MESSAGE_COLUMNS} WHERE id IN (${unique.map(() => "?").join(",")}) ORDER BY t DESC, id`).bind(...unique).all();
  return rows.map(validMessage).filter(Boolean);
}

/**
 * One conversation by message id, read by key, for an isolate that has no projection cached yet.
 * The same rules as conversationsOf: a turn whose question or answer is not public hides both
 * messages, and a message named by any turn is never a standalone discussion. Returns null for
 * "not found", and undefined when the question has no short code yet: the caller then builds the
 * whole projection, so codes are still assigned in turn order.
 */
async function conversationByKey(sql, messageId, maps) {
  const turn = await sql.prepare(`${TURNS} WHERE public_turns.question_id = ? OR public_turns.answer_id = ?`).bind(messageId, messageId).first();
  if (!turn) {
    const [message] = await messagesById(sql, [messageId]);
    if (!message) return null;
    const named = await sql.prepare("SELECT 1 AS hit FROM public_turns WHERE question_id = ? OR answer_id = ? LIMIT 1").bind(messageId, messageId).first();
    return named ? null : { kind: "standalone", id: message.id, t: message.t, message };
  }
  let contextIds = [];
  try { contextIds = JSON.parse(turn.context_ids); } catch { contextIds = []; }
  const wanted = Array.isArray(contextIds) ? contextIds : [];
  const [found, codeRow] = await Promise.all([
    messagesById(sql, [turn.question_id, turn.answer_id, ...wanted.filter((id) => typeof id === "string")]),
    sql.prepare("SELECT qa_code FROM dashboard_messages WHERE id = ?").bind(turn.question_id).first(),
  ]);
  const map = new Map(found.map((message) => [message.id, message]));
  const question = map.get(turn.question_id);
  const answer = map.get(turn.answer_id);
  if (!question || !answer || question.role !== "user" || answer.role !== "bot") return null;
  if (!codeRow?.qa_code) return undefined;
  const context = wanted.map((id) => map.get(id));
  const safe = context.every(Boolean) && context.reduce((sum, message) => sum + message.text.length, 0) <= 4000
    ? context.map((message) => ({ id: message.id, t: message.t, role: message.role, speaker: message.speaker, text: message.text }))
    : undefined;
  return {
    kind: "qa", id: question.id, t: answer.t, question, answer, linkedBy: turn.linked_by === "legacy" ? "legacy" : "recorded",
    ...(safe?.length ? { context: safe } : {}),
    code: codeRow.qa_code, path: qaPublicPath(codeRow.qa_code, question.text, maps),
    ...lowInfoField(question.text, answer.text),
    ...topicOf(turn),
  };
}

/**
 * The conversations behind these message ids, read by key, as far as their speakers go: by the same rules as
 * conversationsOf (a turn whose question or answer is not public hides both, a message named by any turn is never
 * a standalone discussion, context only when all of it is public and short enough), without short codes. For an
 * entry's contributors on a cold isolate (#815), so one answer page does not read the whole projection.
 */
async function speakingByKey(sql, ids) {
  const unique = [...new Set(ids)].filter((id) => HEX24.test(id));
  if (!unique.length) return [];
  const marks = unique.map(() => "?").join(",");
  const [turns, named] = await Promise.all([
    sql.prepare(`SELECT question_id, answer_id, context_ids FROM public_turns WHERE question_id IN (${marks})`).bind(...unique).all(),
    sql.prepare(`SELECT question_id, answer_id FROM public_turns WHERE answer_id IN (${marks})`).bind(...unique).all(),
  ]);
  const contexts = new Map(turns.map((turn) => {
    let list = [];
    try { list = JSON.parse(turn.context_ids); } catch { list = []; }
    return [turn.question_id, Array.isArray(list) ? list : []];
  }));
  const wanted = new Set(unique);
  for (const turn of turns) {
    wanted.add(turn.answer_id);
    for (const id of contexts.get(turn.question_id)) if (typeof id === "string") wanted.add(id);
  }
  const all = [...wanted];
  const found = [];
  // D1 binds at most 100 values per statement.
  for (let i = 0; i < all.length; i += 90) found.push(...await messagesById(sql, all.slice(i, i + 90)));
  const map = new Map(found.map((message) => [message.id, message]));
  const byQuestion = new Map(turns.map((turn) => [turn.question_id, turn]));
  const answers = new Set(named.map((row) => row.answer_id));
  const out = [];
  for (const id of unique) {
    const turn = byQuestion.get(id);
    if (!turn) {
      const message = map.get(id);
      if (message && !answers.has(id)) out.push({ kind: "standalone", id, t: message.t, message });
      continue;
    }
    const question = map.get(turn.question_id);
    const answer = map.get(turn.answer_id);
    if (!question || !answer || question.role !== "user" || answer.role !== "bot") continue;
    const context = contexts.get(id).map((cid) => map.get(cid));
    const safe = context.every(Boolean) && context.reduce((sum, message) => sum + message.text.length, 0) <= 4000 ? context : undefined;
    out.push({ kind: "qa", id, t: answer.t, question, answer, ...(safe?.length ? { context: safe } : {}), ...lowInfoField(question.text, answer.text) });
  }
  return out;
}

/** One knowledge item by id, read by key. Every source must be a public message, as in knowledgeOf. */
async function knowledgeByKey(sql, id) {
  const row = await sql.prepare("SELECT id, created_at, kind, topic, summary, confidence, source_ids FROM public_knowledge WHERE id = ?").bind(id).first();
  if (!row) return undefined;
  let sourceIds;
  try { sourceIds = JSON.parse(row.source_ids); } catch { return undefined; }
  const ids = Array.isArray(sourceIds) ? sourceIds.filter((source) => typeof source === "string") : [];
  const found = await messagesById(sql, ids);
  return knowledgeOf([row], new Set(found.map((message) => message.id)))[0];
}

/** Q&A ids cited by entries this visitor sees, read once per revision. */
function citedSources(sql, revision, scopeAll) {
  return cached(sql, `cited:${scopeAll ? "all" : "featured"}`, revision, async () => {
    const scope = scopeAll ? "" : " AND e.featured = 1";
    const rows = await sql.prepare(`SELECT s.source_id FROM entry_sources s JOIN entries e ON e.id = s.entry_id WHERE e.status = 'published'${scope}`).all();
    return new Set(rows.map((row) => row.source_id));
  });
}

function page(items, query) {
  return { items: items.slice((query.page - 1) * query.pageSize, query.page * query.pageSize), total: items.length, page: query.page, pageSize: query.pageSize };
}

const REPORT_KEYS = ["id", "kind", "date", "from", "to", "content", "digest", "publicId", "sourceIds", "generatedSummary", "detailUrl"];

function projectReport(row, messageIds) {
  let body;
  try { body = JSON.parse(row.body); } catch { return undefined; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const item = {};
  for (const key of REPORT_KEYS) if (key in body) item[key] = body[key];
  if (typeof item.id !== "string") item.id = row.id;
  if (item.kind !== row.kind || typeof item.date !== "string" || typeof item.content !== "string") return undefined;
  if (publicRisk(item.content) || (typeof item.digest === "string" && publicRisk(item.digest))) return undefined;
  if (!Array.isArray(item.sourceIds) || item.sourceIds.some((id) => !messageIds.has(id))) return undefined;
  item.kind = row.kind;
  item.date = row.date;
  item.generatedSummary = true;
  if (item.digest === undefined) delete item.digest;
  if (typeof item.detailUrl !== "string" || !item.detailUrl.startsWith("https://")) delete item.detailUrl;
  item.content = redactPublicAccounts(item.content);
  if ("digest" in item) item.digest = redactDigest(item.digest);
  return item;
}

export async function handlePublicProjection(request, env) {
  const sql = sqlOf(env);
  if (!sql) return json(503, { error: "公开内容尚未开放" });
  const url = new URL(request.url);
  const zone = reportZone(env);
  // #906: the topic feed is gone. Folders list answers from /api/public/entries.
  if (url.pathname === "/api/public/topic-feed") return finish(json(404, { error: "not found" }), request);
  // #1339: where a request spends its time, as Server-Timing (durations only). revision = the revision row,
  // load = the cached or freshly read data, build = presenting and serializing the response.
  const started = performance.now();
  let last = started;
  const timings = [];
  const mark = (name) => { const now = performance.now(); timings.push(`${name};dur=${(now - last).toFixed(1)}`); last = now; };
  const done = (response) => {
    mark("build");
    response.headers.set("server-timing", timings.join(", "));
    return finish(response, request);
  };
  try {
    // #1339: meta needs only messages + meta, not topics/entries/reports.
    if (url.pathname === "/api/public/meta") {
      const metaRev = await projectionRevision(sql, ["messages", "meta"]);
      mark("revision");
      const { values, history } = await metaRouteData(sql, metaRev, zone);
      mark("load");
      return done(meta(values, history, env, zone));
    }
    // #1434: the reports list needs neither topics nor entries: only reports + messages + meta.
    if (url.pathname === "/api/public/reports" && !url.searchParams.has("id")) {
      const reportsRev = await projectionRevision(sql, ["reports", "messages", "meta"]);
      mark("revision");
      const hit = peek(sql, "public-reports-list", reportsRev) !== undefined;
      const out = await reportSummaries(sql, reportsRev);
      mark("load");
      if (!out.enabled) return done(json(404, { error: "公开内容尚未开放" }));
      timings.push(`cache;desc="${hit ? "hit" : "miss"}"`);
      return done(reportList(out.items, url));
    }
    const revision = await projectionRevision(sql, PROJECTION_DOMAINS);
    mark("revision");
    if ((await projectionMeta(sql, revision)).get("public_enabled") === "0") return done(json(404, { error: "公开内容尚未开放" }));
    // #815: chosen names and levels, read per request so turning them off shows at once. Stats name nobody.
    const [maps, original, people] = await Promise.all([nicknames(sql, revision), originalNames(request, env), url.pathname === "/api/public/stats" ? undefined : contributorView(sql)]);
    const shown = people ? withAttributions(maps, people.attr) : maps;
    const levels = people?.levels;
    const present = {
      maps: shown,
      message: (message) => presentMessage(levels ? withLevel(message, levels) : message, shown, original),
      conversation: (item) => presentConversation(levels ? conversationWithLevels(item, levels) : item, shown, original),
      knowledge: (item) => presentKnowledge(item, shown, original),
    };
    // A single item is read by key until this isolate has the projection; lists always use the projection.
    const warm = peekSettled(sql, "public-projection", revision);
    if (url.pathname === "/api/public/knowledge" && url.searchParams.has("id")) {
      const item = await knowledgeOne(url.searchParams, warm ? (id) => warm.then((bundle) => bundle.knowledgeById.get(id)) : (id) => knowledgeByKey(sql, id));
      return done(item.found ? json(200, { items: [present.knowledge(item.found)], total: 1, page: 1, pageSize: 1 }) : item.response);
    }
    if (url.pathname === "/api/public/conversations" && url.searchParams.has("id") && !warm) {
      const answered = await conversationOne(sql, url, null, present, maps);
      if (answered) return done(answered);
    }
    if (url.pathname === "/api/public/messages" && url.searchParams.has("ids") && !warm) {
      const query = parseQuery(url.searchParams);
      if (query.error) return done(json(400, { error: query.error }));
      const matched = filterMessages({ day: publicDay }, await messagesById(sql, query.ids), query, zone);
      const items = matched.map(present.message);
      for (const item of items) for (const key of Object.keys(item)) if (!MESSAGE_KEYS.includes(key)) delete item[key];
      return done(json(200, { items, total: matched.length, page: query.page, pageSize: query.pageSize }));
    }
    const bundle = await projection(sql, revision);
    mark("load");
    if (url.pathname === "/api/public/reports") {
      const sections = (items) => weeklySections(items, people, {
        entries: () => visibleEntries(sql, revision), conversations: bundle.conversations, show: present.conversation, day: (t) => publicDay(t, zone),
      });
      return done(await reports(sql, url, bundle.ids, sections));
    }
    if (url.pathname === "/api/public/messages" || url.pathname === "/api/public/stats" || url.pathname === "/api/public/knowledge") {
      const query = parseQuery(url.searchParams);
      if (query.error) return done(json(400, { error: url.pathname === "/api/public/knowledge" ? "精华查询参数无效" : query.error }));
      const matched = filterMessages(bundle, bundle.messages, query, zone);
      if (url.pathname === "/api/public/stats") return done(json(200, statsOf(bundle, matched, zone)));
      if (url.pathname === "/api/public/messages") {
        // Page first, then present: only the rows in the response pay for nickname replacement.
        const items = (query.ids.length ? matched : matched.slice((query.page - 1) * query.pageSize, query.page * query.pageSize)).map(present.message);
        for (const item of items) for (const key of Object.keys(item)) if (!MESSAGE_KEYS.includes(key)) delete item[key];
        return done(json(200, { items, total: matched.length, page: query.page, pageSize: query.pageSize }));
      }
      const dated = query.ids.length || query.from || query.to ? new Set(filterMessages(bundle, bundle.messages, { ...query, q: "" }, zone).map((message) => message.id)) : bundle.ids;
      // The origin's matcher (#563): phrase first, then the token fallback.
      const items = filterBySearch(bundle.knowledge.filter((item) => item.sourceIds.some((id) => dated.has(id))), query.q, (item) => [redactPublicAccounts(item.topic), redactPublicAccounts(item.summary)]);
      const one = page(items, query);
      return done(json(200, { ...one, items: one.items.map(present.knowledge) }));
    }
    if (url.pathname === "/api/public/conversations") return done(await conversations(sql, url, bundle, revision, present, original, zone));
    return done(json(404, { error: "not found" }));
  } catch (error) {
    console.error({ event: "public_projection_failed", reason: String(error?.name || "Error") });
    return json(503, { error: "公开内容暂不可用" });
  }
}

function meta(values, history, env, zone) {
  let join = null;
  const rawJoin = values.get("join");
  if (rawJoin) { try { join = joinInfo(JSON.parse(rawJoin)); } catch { join = null; } }
  const enabled = values.get("public_enabled") !== "0";
  const commit = SHA.test(String(env.PUBLIC_COMMIT || "")) ? { commit: String(env.PUBLIC_COMMIT) } : {};
  return json(200, {
    ...commit,
    environment: env.ENVIRONMENT === "staging" ? "staging" : "production",
    automation: {
      enabled: false, lastUpdate: null, lastIngestedAt: null, lastPublishedAt: history.last,
      state: "disabled", timezone: zone, schedule: "08:00–23:00 每小时；夜间 23:00 / 02:00 / 05:00", uiRefreshSeconds: 60,
    },
    enabled, historyStartDate: history.first, description: DESCRIPTION, limitations: LIMITATIONS, deletionNotice: DELETION, join,
    // #1188: whether /mcp is on, so the app shows its links (footer, answer pages) only where they lead somewhere. The origin
    // does not send it: no MCP there, and a missing field reads as off.
    mcpEnabled: env.MCP_ENABLED === "1",
  });
}

/** Where `/qa/<id>` should send a visitor (#1676). A Q&A keeps its canonical path. A standalone message
 * opens at `/discussions?id=<24位>`, the address the app actually renders. */
export async function conversationPathFromD1(env, messageId) {
  const sql = sqlOf(env);
  if (!sql || !HEX24.test(messageId)) return undefined;
  const revision = await projectionRevision(sql, PROJECTION_DOMAINS);
  if ((await projectionMeta(sql, revision)).get("public_enabled") === "0") return undefined;
  const warm = peekSettled(sql, "public-projection", revision);
  let item = warm ? (await warm).conversationById.get(messageId) : await conversationByKey(sql, messageId, await nicknames(sql, revision));
  if (item === undefined && !warm) item = (await projection(sql, revision)).conversationById.get(messageId);
  if (item?.kind === "qa" && typeof item.path === "string") return item.path;
  if (item?.kind === "standalone" && item.id === messageId) return `/discussions?id=${item.id}`;
  return undefined;
}

async function knowledgeOne(params, lookup) {
  const id = params.get("id") ?? "";
  const onlyId = [...params.keys()].every((key) => key === "id") && params.getAll("id").length === 1 && /^[A-Za-z0-9-]{1,64}$/.test(id);
  if (!onlyId) return { response: json(400, { error: "精华查询参数无效" }) };
  const found = await lookup(id);
  return found ? { found } : { response: json(404, { error: "内容暂不可用" }) };
}

const SHORT_HEX = /^[a-f0-9]{8,23}$/;

/** One conversation for `prefix`. Undefined when a Q&A still needs a code.
 * Two rows of one turn are that session; a third id in the range, or two sessions, is 404 (#1678). */
async function conversationByPrefix(sql, prefix, maps) {
  const upper = hexPrefixUpper(prefix);
  if (!upper || !SHORT_HEX.test(prefix)) return null;
  // Primary-key range. LIMIT 2 is the whole answer: D1 must not read the rest of public_messages.
  const rows = await sql.prepare("SELECT id FROM public_messages WHERE id >= ? AND id < ? ORDER BY id LIMIT 2").bind(prefix, upper).all();
  const ids = rows.map((row) => row.id).filter((id) => HEX24.test(id) && id.startsWith(prefix));
  if (ids.length === 0) return null;
  if (ids.length === 1) return conversationByKey(sql, ids[0], maps);
  const session = await oneSession(sql, ids);
  if (!session) return null;
  // The two rows can be one turn while a later id is another session. Do not guess.
  const more = await sql.prepare("SELECT id FROM public_messages WHERE id > ? AND id < ? LIMIT 1").bind(ids.at(-1), upper).first();
  if (more) return null;
  return conversationByKey(sql, session, maps);
}

/** Question id when every id is that one turn (the question, its answer, or its context). Null otherwise. */
async function oneSession(sql, ids) {
  const marks = ids.map(() => "?").join(",");
  const [asQuestion, asAnswer] = await Promise.all([
    sql.prepare(`SELECT question_id, answer_id, context_ids FROM public_turns WHERE question_id IN (${marks})`).bind(...ids).all(),
    sql.prepare(`SELECT question_id, answer_id, context_ids FROM public_turns WHERE answer_id IN (${marks})`).bind(...ids).all(),
  ]);
  const sessionOf = new Map();
  const claim = (messageId, sessionId) => {
    if (!ids.includes(messageId)) return;
    const prev = sessionOf.get(messageId);
    if (prev !== undefined && prev !== sessionId) sessionOf.set(messageId, "");
    else sessionOf.set(messageId, sessionId);
  };
  const seen = new Set();
  for (const turn of [...asQuestion, ...asAnswer]) {
    if (seen.has(turn.question_id)) continue;
    seen.add(turn.question_id);
    claim(turn.question_id, turn.question_id);
    claim(turn.answer_id, turn.question_id);
    let context = [];
    try { context = JSON.parse(turn.context_ids ?? "[]"); } catch { context = []; }
    if (Array.isArray(context)) for (const id of context) if (typeof id === "string") claim(id, turn.question_id);
  }
  const sessions = new Set();
  for (const id of ids) {
    if (!sessionOf.has(id)) sessions.add(id);
    else if (!sessionOf.get(id)) return null;
    else sessions.add(sessionOf.get(id));
  }
  return sessions.size === 1 ? [...sessions][0] : null;
}

function sessionOf(conversations, messageId) {
  for (const item of conversations) {
    if (item.id === messageId) return item.id;
    if (item.kind !== "qa") continue;
    if (item.answer?.id === messageId) return item.id;
    if (item.context?.some((message) => message.id === messageId)) return item.id;
  }
  return undefined;
}

/** Warm path, same rule as the cold range (#1678): one session among at most two message ids.
 * A single id still resolves only as a conversation id, so an answer alone does not open its question. */
function conversationByPrefixIn(messages, conversations, prefix) {
  const hits = [];
  for (const message of messages) {
    const id = message?.id;
    if (typeof id === "string" && id.length > prefix.length && id.startsWith(prefix)) {
      hits.push(id);
      if (hits.length > 2) return undefined;
    }
  }
  if (hits.length === 1) {
    const id = uniquePrefixedId(conversations.map((item) => item.id), prefix);
    return id ? conversations.find((item) => item.id === id) : undefined;
  }
  if (hits.length !== 2) return undefined;
  const sessions = new Set();
  for (const id of hits) {
    const session = sessionOf(conversations, id);
    if (!session) return undefined;
    sessions.add(session);
  }
  if (sessions.size !== 1) return undefined;
  return conversations.find((item) => item.id === [...sessions][0]);
}

/**
 * `?id=` on the conversation list: a 24-hex message id, a stored short code, or an 8–23 hex
 * prefix of one session (#1676, #1678). With a bundle the lookup is a map read; without one it goes
 * to D1 by key. Undefined means "build the projection and ask again".
 */
async function conversationOne(sql, url, bundle, present, maps) {
  const id = (url.searchParams.get("id") ?? "").toLowerCase();
  if (url.searchParams.getAll("id").length !== 1) return json(404, { error: "内容暂不可用" });
  // A message id is 24 hex. Anything else may be a short code (8–23 hex), so the two never collide.
  let item;
  if (bundle) {
    item = bundle.conversationById.get(id) ?? (HEX24.test(id) ? undefined : bundle.conversationById.get(bundle.byCode.get(id)));
    if (!item && SHORT_HEX.test(id)) item = conversationByPrefixIn(bundle.messages, bundle.conversations, id);
  } else {
    const messageId = HEX24.test(id) ? id : (await sql.prepare("SELECT id FROM dashboard_messages WHERE qa_code = ? AND qa_code IS NOT NULL").bind(id).first())?.id;
    if (messageId) {
      item = await conversationByKey(sql, messageId, maps);
      if (item === undefined) return undefined;
    } else if (SHORT_HEX.test(id)) {
      item = await conversationByPrefix(sql, id, maps);
      if (item === undefined) return undefined;
    } else item = null;
  }
  return item ? json(200, { items: [present.conversation(item)], total: 1, page: 1, pageSize: 1 }) : json(404, { error: "内容暂不可用" });
}

async function conversations(sql, url, bundle, revision, present, original, zone) {
  const params = new URLSearchParams(url.searchParams);
  const view = params.get("view") ?? "qa";
  let query;
  let speaker;
  let entry;
  let topic;
  if (!params.has("id")) {
    if (!["qa", "other", "all"].includes(view) || params.getAll("view").length > 1 || params.has("ids")) return json(400, { error: "问答查询参数无效" });
    if (params.has("entry")) {
      const value = params.get("entry");
      if (params.getAll("entry").length !== 1 || view !== "qa" || (value !== "yes" && value !== "no")) return json(400, { error: "问答查询参数无效" });
      entry = value;
      params.delete("entry");
    }
    if (params.has("speaker")) {
      const value = params.get("speaker").trim();
      if (params.getAll("speaker").length !== 1 || !value || [...value].length > 64) return json(400, { error: "问答查询参数无效" });
      speaker = value;
      params.delete("speaker");
    }
    if (params.has("topic")) {
      const value = params.get("topic") ?? "";
      if (params.getAll("topic").length !== 1 || !/^[a-z0-9-]{1,40}$/.test(value)) return json(400, { error: "问答查询参数无效" });
      topic = value;
      params.delete("topic");
    }
    params.delete("view");
    query = parseQuery(params);
    if (query.error) return json(400, { error: "问答查询参数无效" });
  }
  if (url.searchParams.has("id")) return conversationOne(sql, url, bundle, present);
  let topicIds;
  if (topic) {
    const rows = await sql.prepare("SELECT content_id FROM topic_labels WHERE status = 'applied' AND topic_id = ? AND kind = 'qa'").bind(topic).all();
    topicIds = new Set(rows.map((row) => row.content_id));
  }
  const cited = entry ? await citedSources(sql, revision, bundle.meta.get("entries_visitor_scope") === "all") : undefined;
  // Date and viewer filters first, then the origin's matcher (#563), as queryConversations does.
  const eligible = bundle.conversations.filter((item) => {
    return (!query.from || bundle.day(item.t, zone) >= query.from) && (!query.to || bundle.day(item.t, zone) <= query.to)
      && (!topicIds || topicIds.has(item.id))
      && (!speaker || presentSpeaker(item.kind === "qa" ? item.question : item.message, present.maps, original) === speaker)
      && (!cited || item.kind !== "qa" || cited.has(item.id) === (entry === "yes"));
  });
  const filtered = filterBySearch(eligible, query.q, (item) => (item.kind === "qa" ? [redactPublicAccounts(item.question.text), redactPublicAccounts(item.answer.text)] : [redactPublicAccounts(item.message.text)]), (item) => bundle.conversationSearch?.get(item));
  // Search lists only (#1710). The unfiltered discussion list still returns every public row.
  const listed = query.q ? collapseDuplicateQa(filtered, (item) => bundle.day(item.t, zone)) : filtered;
  const qaCount = listed.filter((item) => item.kind === "qa").length;
  const selected = listed.filter((item) => view === "all" || (view === "qa" ? item.kind === "qa" : item.kind === "standalone"));
  // Page first, then present: only the rows in the response pay for nickname replacement.
  const one = page(selected, query);
  return json(200, { ...one, items: one.items.map(present.conversation), total: selected.length, qaCount, otherCount: listed.length - qaCount });
}

/** How much of a report's text the list carries. The pages cut it to about 120 characters; the full text is the detail's (#1339). */
export const REPORT_LIST_EXCERPT = 240;

/**
 * A report as the list shows it (#1339): dates, the digest's overview and item titles, and the start of the text.
 * No full text, no per-item reasons or links, no source ids and no named sections; `?id=` answers all of those.
 */
function listReport(item) {
  const out = {};
  for (const key of ["id", "kind", "date", "from", "to", "publicId", "generatedSummary"]) if (key in item) out[key] = item[key];
  const text = [...item.content];
  out.content = text.length > REPORT_LIST_EXCERPT ? `${text.slice(0, REPORT_LIST_EXCERPT).join("")}…` : item.content;
  if (item.digest && typeof item.digest === "object") {
    out.digest = { version: item.digest.version, overview: item.digest.overview, items: (item.digest.items ?? []).map((row) => ({ sourceId: row.sourceId, title: row.title })) };
  }
  return out;
}

/**
 * Every report as the list shows it, with the lowercased full text kept only for `q` search (#1434).
 * Viewer-independent (no names, levels or sections), so it is cached per revision like the projection. A report
 * is public only when every source id is a valid public message; those ids are read by key (chunks of 90), not
 * by loading the whole projection, which is what made the list's load stage 2 s+ cold. A withdrawn message or report
 * changes the revision, so the next request rebuilds.
 */
async function reportSummaries(sql, revision) {
  return cached(sql, "public-reports-list", revision, async () => {
    const metaValues = await readMeta(sql);
    if (metaValues.get("public_enabled") === "0") return { enabled: false, items: [] };
    const rows = await sql.prepare("SELECT id, kind, date, body FROM public_reports ORDER BY date DESC, id").all();
    const wanted = new Set();
    for (const row of rows) {
      try {
        const ids = JSON.parse(row.body)?.sourceIds;
        if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") wanted.add(id);
      } catch { /* projectReport rejects it below */ }
    }
    const all = [...wanted];
    const valid = new Set();
    for (let i = 0; i < all.length; i += 90) for (const message of await messagesById(sql, all.slice(i, i + 90))) valid.add(message.id);
    const items = [];
    for (const row of rows) {
      const item = projectReport(row, valid);
      if (item) items.push({ kind: item.kind, date: item.date, text: item.content.toLowerCase(), listed: listReport(item) });
    }
    return { enabled: true, items };
  });
}

/** The list route: same filters and paging as before, answered from reportSummaries(). */
function reportList(summaries, url) {
  const params = new URLSearchParams(url.searchParams);
  const kind = params.get("kind");
  if (params.getAll("kind").length > 1 || (kind && !["daily", "weekly"].includes(kind))) return json(400, { error: "报告查询参数无效" });
  params.delete("kind");
  const query = parseQuery(params);
  if (query.error || query.ids.length) return json(400, { error: "报告查询参数无效" });
  const needle = query.q ? query.q.toLowerCase() : "";
  const items = summaries.filter((item) => (!kind || item.kind === kind) && (!query.from || item.date >= query.from) && (!query.to || item.date <= query.to) && (!needle || item.text.includes(needle)));
  const one = page(items, query);
  return json(200, { ...one, items: one.items.map((item) => item.listed) });
}

/** One public report by its hash id or by publicId (`daily-…` / `weekly-…`). Two matches is not a result. */
async function reportById(sql, id) {
  let rows;
  try {
    rows = await sql.prepare("SELECT id, kind, date, body FROM public_reports WHERE id = ? OR json_extract(body, '$.publicId') = ?").bind(id, id).all();
  } catch {
    rows = await sql.prepare("SELECT id, kind, date, body FROM public_reports WHERE id = ?").bind(id).all();
  }
  if (!Array.isArray(rows)) rows = [];
  const exact = rows.find((row) => row.id === id);
  if (exact) return exact;
  if (rows.length === 1) return rows[0];
  if (rows.length > 1 || !REPORT_PUBLIC_ID.test(id)) return undefined;
  // Rows copied before publicId was stored still open: the key is the same string reportKey builds.
  const matched = [];
  for (const row of await sql.prepare("SELECT id, kind, date, body FROM public_reports").all()) {
    let body;
    try { body = JSON.parse(row.body); } catch { continue; }
    if (reportPublicId({ ...body, kind: row.kind, date: row.date }) === id) matched.push(row);
  }
  return matched.length === 1 ? matched[0] : undefined;
}

/** `sections` adds the weekly report's named sections (#815), the same way the origin does. */
async function reports(sql, url, messageIds, sections = async (items) => items) {
  const params = new URLSearchParams(url.searchParams);
  if (params.has("id")) {
    const id = params.get("id") ?? "";
    if (params.getAll("id").length !== 1 || ![...params.keys()].every((key) => key === "id")) return json(400, { error: "报告查询参数无效" });
    const row = await reportById(sql, id);
    const item = row ? projectReport(row, messageIds) : undefined;
    return item ? json(200, { items: await sections([item]), total: 1, page: 1, pageSize: 1 }) : json(404, { error: "内容暂不可用" });
  }
  // The list is reportList() (#1434); only ?id= comes here.
  return json(400, { error: "报告查询参数无效" });
}

/**
 * `contributors` of one entry (#734, #741, #815), as the origin builds them for `/api/public/entries?id=`: who spoke
 * in its sources, most first, under the name this visitor sees, with the profile of people shown by name and their
 * level unless hidden. Sources come from the cached projection, so the rules for what counts as a public source
 * are the conversation list's.
 */
export async function entryContributorList(request, env, sql, revision, sourceIds) {
  const warm = peekSettled(sql, "public-projection", revision);
  const [sources, maps, original, people] = await Promise.all([
    warm ? warm.then((bundle) => sourceIds.map((id) => bundle.conversationById.get(id)).filter(Boolean)) : speakingByKey(sql, sourceIds),
    nicknames(sql, revision), originalNames(request, env), contributorView(sql),
  ]);
  const internal = entryContributors(sourceIds, sources);
  if (!internal.length) return [];
  return presentContributors(internal, withAttributions(maps, people.attr), original, people.attr)
    .map((person, i) => people.levels.has(internal[i]) ? { ...person, level: people.levels.get(internal[i]) } : person);
}

/**
 * GET /api/public/contributors?name= (#858), as the origin answers it: the visible entries this person's messages went
 * into, newest first, only while their attribution is on, plus their level unless hidden. Off or unknown is 404.
 */
export async function handleContributorPage(request, env) {
  const sql = sqlOf(env);
  if (!sql) return json(503, { error: "贡献者主页暂不可用" });
  try {
    const revision = await projectionRevision(sql, PROJECTION_DOMAINS);
    if ((await projectionMeta(sql, revision)).get("public_enabled") === "0") return finish(json(404, { error: "公开内容尚未开放" }), request);
    const [bundle, entries, people] = await Promise.all([projection(sql, revision), visibleEntries(sql, revision), contributorView(sql)]);
    const r = contributorPage(new URL(request.url).searchParams, people.attr, entries, bundle.conversations);
    const internal = r.status === 200 ? [...people.attr].find(([, a]) => a.name === r.body.name)?.[0] : undefined;
    const level = internal ? people.levels.get(internal) : undefined;
    return finish(json(r.status, level ? { ...r.body, level } : r.body), request);
  } catch (error) {
    console.error({ event: "public_contributor_failed", reason: String(error?.name || "Error") });
    return json(503, { error: "贡献者主页暂不可用" });
  }
}

/** #735 workspace: the public message ids and the latest weekly report, by the same rules as the routes above. */
export async function workspaceProjection(sql) {
  // The same cached projection the public routes read (#335), so the ids follow its revision.
  const { ids } = await projection(sql, await projectionRevision(sql, PROJECTION_DOMAINS));
  const rows = await sql.prepare("SELECT id, kind, date, body FROM public_reports WHERE kind = 'weekly' ORDER BY date DESC, id").all();
  let weekly = null;
  for (const row of rows) if ((weekly = projectReport(row, ids) ?? null)) break;
  return { ids, weekly };
}
