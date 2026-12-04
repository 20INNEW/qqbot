// #1089: content inventory and the review queue. Counts only. A period filter searches an index;
// a current total walks one index (test/admin-metrics-content.ts). No ids, titles or payloads.

import { flow } from "./admin-metrics-period.js";

const ENTRY_STATUSES = ["draft", "published", "hidden"];
const INTERVIEW_STATES = ["pending", "published", "hidden", "withdrawn"];
const ASSIGNMENT_STATUSES = ["applied", "pending"];

const unionCount = (table, column, names, extra = "") => names.map((name) =>
  `SELECT '${name}' AS ${column}, COUNT(*) AS n FROM ${table} WHERE ${column} = '${name}'${extra}`).join(" UNION ALL ");

export const ENTRY_NOW_SQL = unionCount("entries", "status", ENTRY_STATUSES);
export const ENTRY_ADDED_SQL = "SELECT status, COUNT(*) AS n FROM entries WHERE created_at >= ? AND created_at < ? GROUP BY status";
export const FEATURED_NOW_SQL = "SELECT COUNT(*) AS n FROM entries WHERE featured = 1";
export const FEATURED_ADDED_SQL = "SELECT COUNT(*) AS n FROM entries WHERE featured = 1 AND created_at >= ? AND created_at < ?";
export const KNOWLEDGE_NOW_SQL = "SELECT COUNT(*) AS n FROM public_knowledge";
export const KNOWLEDGE_ADDED_SQL = "SELECT COUNT(*) AS n FROM public_knowledge WHERE created_at >= ? AND created_at < ?";
export const QA_NOW_SQL = "SELECT COUNT(*) AS n FROM public_qa";
export const QA_ADDED_SQL = "SELECT COUNT(*) AS n FROM public_qa WHERE asked_on >= ? AND asked_on <= ?";
export const INTERVIEW_NOW_SQL = unionCount("interview_submissions", "state", INTERVIEW_STATES);
export const INTERVIEW_ADDED_SQL = unionCount("interview_submissions", "state", INTERVIEW_STATES, " AND created >= ? AND created < ?");
export const TOPIC_NOW_SQL = "SELECT COUNT(*) AS n FROM topic_nodes";
export const TOPIC_ADDED_SQL = "SELECT COUNT(*) AS n FROM topic_nodes WHERE created_at >= ? AND created_at < ?";
export const ASSIGNMENT_NOW_SQL = unionCount("topic_labels", "status", ASSIGNMENT_STATUSES);
export const ASSIGNMENT_ADDED_SQL = "SELECT COUNT(*) AS n FROM topic_labels WHERE updated_at >= ? AND updated_at < ?";

export const PENDING_NOW_SQL = "SELECT COUNT(*) AS n FROM entries WHERE pending_at IS NOT NULL";
export const PENDING_ADDED_SQL = "SELECT COUNT(*) AS n FROM entries WHERE pending_at IS NOT NULL AND pending_at >= ? AND pending_at < ?";
export const NOMINATION_OPEN_SQL = "SELECT COUNT(*) AS n FROM entries WHERE nominated_at IS NOT NULL AND nomination_decision IS NULL";
export const NOMINATION_ADDED_SQL = "SELECT COUNT(*) AS n FROM entries WHERE nominated_at IS NOT NULL AND nominated_at >= ? AND nominated_at < ?";
export const CANDIDATES_SQL = "SELECT COUNT(*) AS n FROM review_candidates WHERE approved = 0";
export const QUARANTINE_NOW_SQL = "SELECT COUNT(*) AS n FROM dashboard_review_decisions WHERE quarantined_at IS NOT NULL";
export const QUARANTINE_ADDED_SQL = "SELECT COUNT(*) AS n FROM dashboard_review_decisions WHERE quarantined_at IS NOT NULL AND quarantined_at >= ? AND quarantined_at < ?";

const span = (names, start, end) => names.flatMap(() => [start, end]);
const num = (row) => Number(row?.n ?? 0);

function keyed(rows, key, names) {
  const out = Object.fromEntries(names.map((name) => [name, 0]));
  let total = 0;
  for (const row of rows) {
    const n = Number(row.n);
    total += n;
    if (Object.prototype.hasOwnProperty.call(out, row[key])) out[row[key]] = n;
  }
  return { total, by: out };
}

async function one(sql, text, values) {
  return num(await sql.prepare(text).bind(...values).first());
}

async function many(sql, text, values) {
  return sql.prepare(text).bind(...values).all();
}

/** `{ content, review }` for `section=content`. Stock is the current count; `added` is the window. */
export async function readContentMetrics(sql, range) {
  const { start, end, previousStart, previousEnd, from, to, previousFrom, previousTo } = range;
  const [
    entryNow, entryAdded, entryPrev, featuredNow, featuredAdded, featuredPrev,
    knowledgeNow, knowledgeAdded, knowledgePrev, qaNow, qaAdded, qaPrev,
    interviewNow, interviewAdded, interviewPrev, topicNow, topicAdded, topicPrev,
    assignmentNow, assignmentAdded, assignmentPrev,
    pendingNow, pendingAdded, pendingPrev, nominationOpen, nominationAdded, nominationPrev,
    candidates, quarantineNow, quarantineAdded, quarantinePrev,
  ] = await Promise.all([
    many(sql, ENTRY_NOW_SQL, []),
    many(sql, ENTRY_ADDED_SQL, [start, end]),
    many(sql, ENTRY_ADDED_SQL, [previousStart, previousEnd]),
    one(sql, FEATURED_NOW_SQL, []),
    one(sql, FEATURED_ADDED_SQL, [start, end]),
    one(sql, FEATURED_ADDED_SQL, [previousStart, previousEnd]),
    one(sql, KNOWLEDGE_NOW_SQL, []),
    one(sql, KNOWLEDGE_ADDED_SQL, [start, end]),
    one(sql, KNOWLEDGE_ADDED_SQL, [previousStart, previousEnd]),
    one(sql, QA_NOW_SQL, []),
    one(sql, QA_ADDED_SQL, [from, to]),
    one(sql, QA_ADDED_SQL, [previousFrom, previousTo]),
    many(sql, INTERVIEW_NOW_SQL, []),
    many(sql, INTERVIEW_ADDED_SQL, span(INTERVIEW_STATES, Date.parse(start), Date.parse(end))),
    many(sql, INTERVIEW_ADDED_SQL, span(INTERVIEW_STATES, Date.parse(previousStart), Date.parse(previousEnd))),
    one(sql, TOPIC_NOW_SQL, []),
    one(sql, TOPIC_ADDED_SQL, [start, end]),
    one(sql, TOPIC_ADDED_SQL, [previousStart, previousEnd]),
    many(sql, ASSIGNMENT_NOW_SQL, []),
    one(sql, ASSIGNMENT_ADDED_SQL, [start, end]),
    one(sql, ASSIGNMENT_ADDED_SQL, [previousStart, previousEnd]),
    one(sql, PENDING_NOW_SQL, []),
    one(sql, PENDING_ADDED_SQL, [start, end]),
    one(sql, PENDING_ADDED_SQL, [previousStart, previousEnd]),
    one(sql, NOMINATION_OPEN_SQL, []),
    one(sql, NOMINATION_ADDED_SQL, [start, end]),
    one(sql, NOMINATION_ADDED_SQL, [previousStart, previousEnd]),
    one(sql, CANDIDATES_SQL, []),
    one(sql, QUARANTINE_NOW_SQL, []),
    one(sql, QUARANTINE_ADDED_SQL, [start, end]),
    one(sql, QUARANTINE_ADDED_SQL, [previousStart, previousEnd]),
  ]);
  const entries = keyed(entryNow, "status", ENTRY_STATUSES);
  const entriesIn = keyed(entryAdded, "status", ENTRY_STATUSES);
  const entriesWas = keyed(entryPrev, "status", ENTRY_STATUSES);
  const interviews = keyed(interviewNow, "state", INTERVIEW_STATES);
  const interviewsIn = keyed(interviewAdded, "state", INTERVIEW_STATES);
  const interviewsWas = keyed(interviewPrev, "state", INTERVIEW_STATES);
  const assignments = keyed(assignmentNow, "status", ASSIGNMENT_STATUSES);
  return {
    content: {
      entries: {
        total: entries.total, byStatus: entries.by, featured: featuredNow,
        ...flow(entriesIn.total, entriesWas.total),
        featuredAdded: featuredAdded, previousFeaturedAdded: featuredPrev, featuredDelta: featuredAdded - featuredPrev,
      },
      knowledge: { total: knowledgeNow, ...flow(knowledgeAdded, knowledgePrev) },
      qa: { total: qaNow, ...flow(qaAdded, qaPrev) },
      interviews: { total: interviews.total, byState: interviews.by, ...flow(interviewsIn.total, interviewsWas.total) },
      topics: { total: topicNow, ...flow(topicAdded, topicPrev) },
      assignments: { total: assignments.total, byStatus: assignments.by, ...flow(assignmentAdded, assignmentPrev) },
    },
    review: {
      entryPending: { count: pendingNow, ...flow(pendingAdded, pendingPrev) },
      nominationsOpen: { count: nominationOpen, ...flow(nominationAdded, nominationPrev) },
      interviewsPending: { count: interviews.by.pending, ...flow(interviewsIn.by.pending, interviewsWas.by.pending) },
      // No timestamp on review_candidates, so the backlog has no previous window.
      reviewCandidates: { count: candidates, added: null, previousAdded: null, delta: null },
      quarantined: { count: quarantineNow, ...flow(quarantineAdded, quarantinePrev) },
    },
  };
}
