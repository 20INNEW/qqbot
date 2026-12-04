/**
 * Cloud Cron computation & writer for `contributor_stats` and `kv_state(contributors/thresholds)` (#1775, #741).
 * Recomputes contributor scores, breakdowns, months, and monotonic ranks purely from D1 public/review tables
 * (entries + entry_sources + public_messages + public_turns + interview_submissions + dashboard_messages).
 * No Node-only imports: bundled directly by the group Worker (`qqbot-group-agent`).
 */
import type { SqlDb, SqlStatement } from '../db/sql.js';
import { acquireLease, releaseLease } from '../db/job-leases.js';
import { getKv, getKvJson, setKvJsonStmt } from '../db/kv-state.js';
import { entryContributors } from '../dashboard/attribution-core.js';
import { pseudonymHashAsync, pseudonymLabel } from '../dashboard/message-rules.js';
import { CONTEXT_MAX_CHARS, type Conversation, type PublicMessage } from '../dashboard/projection-core.js';
import {
  DEFAULT_THRESHOLDS,
  RANKS,
  fullMonths,
  nextSnapshot,
  validThresholds,
  type Contribution,
  type LevelSnapshot,
  type Member,
  type MemberInput,
  type Rank,
} from './levels.js';

export const CONTRIBUTOR_STATS_LEASE = 'contributor_stats';
const LEASE_TTL_MS = 5 * 60_000;
const KV_NAMESPACE = 'contributors';
const THRESHOLDS_KEY = 'thresholds';
const FIRST_SEEN_KEY = 'first_seen';
const IN_CHUNK = 80;
const BATCH_LIMIT = 80;
const LABEL_RE = /^群友[1-9]\d*$/;
const HEX24 = /^[0-9a-f]{24}$/;

const UPSERT_STAT = `INSERT INTO contributor_stats
  (label, rank, months, ranked_up_on, score, answer, useful, correction, interview, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(label) DO UPDATE SET
    rank = excluded.rank,
    months = excluded.months,
    ranked_up_on = excluded.ranked_up_on,
    score = excluded.score,
    answer = excluded.answer,
    useful = excluded.useful,
    correction = excluded.correction,
    interview = excluded.interview,
    updated_at = excluded.updated_at`;

interface ExistingStatRow {
  label: string;
  rank: number;
  months: number;
  ranked_up_on: string | null;
  score: number;
  answer: number;
  useful: number;
  correction: number;
  interview: number;
}

interface FirstSeenState {
  dashboardWatermark: string;
  publicWatermark: string;
  firstSeen: Record<string, string>;
}

export interface CloudContributorStatsOptions {
  sql: SqlDb;
  /** Secret for HMAC mapping of published interview owners (QQ id -> 群友N). Optional; interviews skipped when unset. */
  pseudonymSecret?: string;
  /** Calendar time zone for `ranked_up_on` day stamps. Defaults to Asia/Shanghai. */
  zone?: string;
  /** Override thresholds; otherwise read from `kv_state(contributors/thresholds)` or DEFAULT_THRESHOLDS. */
  thresholds?: readonly number[];
  /** Current clock (for deterministic tests). */
  now?: Date;
  /** Lease owner tag (for tests). */
  owner?: string;
}

export interface CloudContributorStatsResult {
  status: 'ok' | 'locked';
  members: number;
  written: number;
  rankedUp: number;
  thresholdsWritten: boolean;
}

const marks = (n: number) => Array(n).fill('?').join(',');

function dayInZone(now: Date, zone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Synthesizes a UTC ISO date exactly `months` full calendar months before `now`, preserving historical QQ join_time months. */
function anchorForMonths(now: Date, months: number): string {
  const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1, now.getUTCHours(), now.getUTCMinutes(), now.getUTCSeconds(), now.getUTCMilliseconds()));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(now.getUTCDate(), lastDay));
  return target.toISOString();
}

function normalizeFirstSeen(raw: unknown): FirstSeenState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { dashboardWatermark: '', publicWatermark: '', firstSeen: {} };
  const obj = raw as Record<string, unknown>;
  const dashboardWatermark = typeof obj.dashboardWatermark === 'string' ? obj.dashboardWatermark : '';
  const publicWatermark = typeof obj.publicWatermark === 'string' ? obj.publicWatermark : '';
  const firstSeen: Record<string, string> = {};
  if (obj.firstSeen && typeof obj.firstSeen === 'object' && !Array.isArray(obj.firstSeen)) {
    for (const [label, t] of Object.entries(obj.firstSeen as Record<string, unknown>)) {
      if (LABEL_RE.test(label) && typeof t === 'string' && Number.isFinite(Date.parse(t))) firstSeen[label] = t;
    }
  }
  return { dashboardWatermark, publicWatermark, firstSeen };
}

async function selectIn<T>(sql: SqlDb, query: (n: number) => string, ids: readonly string[]): Promise<T[]> {
  const unique = [...new Set(ids)];
  const out: T[] = [];
  for (let i = 0; i < unique.length; i += IN_CHUNK) {
    const part = unique.slice(i, i + IN_CHUNK);
    out.push(...await sql.prepare(query(part.length)).bind(...part).all<T>());
  }
  return out;
}

/**
 * Loads published entries whose every source exists in `public_messages`, and resolves the speaking conversations
 * for their sources via indexed key lookups (matching `speakingByKey` in gateway/worker/public-projection-route.js).
 */
async function loadEntryContributions(sql: SqlDb, add: (who: string | undefined, c: Contribution) => void): Promise<void> {
  const rows = await sql
    .prepare("SELECT e.id AS entry_id, es.source_id FROM entries e JOIN entry_sources es ON es.entry_id = e.id WHERE e.status = 'published' ORDER BY e.id, es.source_id")
    .all<{ entry_id: string; source_id: string }>();
  if (!rows.length) return;

  const byEntry = new Map<string, string[]>();
  const uniqueSources: string[] = [];
  const seenSource = new Set<string>();
  for (const r of rows) {
    const list = byEntry.get(r.entry_id) ?? [];
    list.push(r.source_id);
    byEntry.set(r.entry_id, list);
    if (HEX24.test(r.source_id) && !seenSource.has(r.source_id)) {
      seenSource.add(r.source_id);
      uniqueSources.push(r.source_id);
    }
  }
  if (!uniqueSources.length) return;

  const [turns, namedAnswers] = await Promise.all([
    selectIn<{ question_id: string; answer_id: string; linked_by: string; context_ids: string }>(
      sql,
      n => `SELECT question_id, answer_id, linked_by, context_ids FROM public_turns WHERE question_id IN (${marks(n)})`,
      uniqueSources,
    ),
    selectIn<{ answer_id: string }>(
      sql,
      n => `SELECT answer_id FROM public_turns WHERE answer_id IN (${marks(n)})`,
      uniqueSources,
    ),
  ]);

  const contexts = new Map<string, string[]>();
  const wanted = new Set<string>(uniqueSources);
  for (const turn of turns) {
    wanted.add(turn.answer_id);
    let parsed: unknown = [];
    try { parsed = JSON.parse(turn.context_ids); } catch { parsed = []; }
    const ids = Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string' && HEX24.test(id)) : [];
    contexts.set(turn.question_id, ids);
    for (const cid of ids) wanted.add(cid);
  }

  const msgRows = await selectIn<{ id: string; t: string; role: string; speaker: string; text: string }>(
    sql,
    n => `SELECT id, t, role, speaker, text FROM public_messages WHERE id IN (${marks(n)})`,
    [...wanted],
  );
  const msgMap = new Map<string, PublicMessage>();
  for (const r of msgRows) {
    if (r.role !== 'user' && r.role !== 'bot') continue;
    msgMap.set(r.id, { id: r.id, t: r.t, role: r.role, speaker: r.speaker, text: r.text });
  }

  const byQuestion = new Map(turns.map(t => [t.question_id, t]));
  const answerIds = new Set(namedAnswers.map(r => r.answer_id));
  const conversations: Conversation[] = [];
  for (const id of uniqueSources) {
    const turn = byQuestion.get(id);
    if (!turn) {
      const message = msgMap.get(id);
      if (message && !answerIds.has(id)) conversations.push({ kind: 'standalone', id, t: message.t, message });
      continue;
    }
    const question = msgMap.get(turn.question_id);
    const answer = msgMap.get(turn.answer_id);
    if (!question || !answer || question.role !== 'user' || answer.role !== 'bot') continue;
    const ctxIds = contexts.get(id) ?? [];
    const ctxMsgs = ctxIds.map(cid => msgMap.get(cid));
    const safeCtx = ctxMsgs.every((m): m is PublicMessage => !!m)
      && ctxMsgs.reduce((sum, m) => sum + m.text.length, 0) <= CONTEXT_MAX_CHARS
      ? ctxMsgs
      : undefined;
    conversations.push({
      kind: 'qa',
      id,
      t: answer.t,
      question,
      answer,
      linkedBy: turn.linked_by === 'legacy' ? 'legacy' : 'recorded',
      ...(safeCtx?.length ? { context: safeCtx } : {}),
    });
  }

  for (const [entryId, sourceIds] of byEntry) {
    // Public visibility rule: every cited source must still be present in public_messages.
    if (!sourceIds.length || sourceIds.some(id => !msgMap.has(id))) continue;
    for (const who of entryContributors(sourceIds, conversations)) {
      add(who, { kind: 'answer', ref: entryId });
    }
  }
}

/** Loads published interview owners from `interview_submissions` and maps QQ id -> pseudonym via `dashboard_pseudonyms`. */
async function loadInterviewContributions(
  sql: SqlDb,
  pseudonymSecret: string | undefined,
  add: (who: string | undefined, c: Contribution) => void,
): Promise<void> {
  if (typeof pseudonymSecret !== 'string' || pseudonymSecret.length < 16) return;
  const rows = await sql
    .prepare("SELECT id, owner FROM interview_submissions WHERE state = 'published'")
    .all<{ id: string; owner: number }>();
  if (!rows.length) return;

  const owners = [...new Set(rows.map(r => Number(r.owner)).filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!owners.length) return;

  const hashByOwner = new Map<number, string>();
  await Promise.all(owners.map(async owner => {
    hashByOwner.set(owner, await pseudonymHashAsync(pseudonymSecret, owner));
  }));
  const seqRows = await selectIn<{ hash: string; seq: number }>(
    sql,
    n => `SELECT hash, seq FROM dashboard_pseudonyms WHERE hash IN (${marks(n)})`,
    [...hashByOwner.values()],
  );
  const labelByHash = new Map(seqRows.map(r => [r.hash, pseudonymLabel(Number(r.seq))]));

  for (const row of rows) {
    const hash = hashByOwner.get(Number(row.owner));
    const who = hash ? labelByHash.get(hash) : undefined;
    if (who) add(who, { kind: 'interview', ref: row.id });
  }
}

/**
 * Incrementally updates per-speaker earliest message timestamps using `dashboard_messages_t` and `public_messages_t`
 * index range scans from stored watermarks in `kv_state(contributors/first_seen)`.
 */
async function loadFirstSeen(sql: SqlDb): Promise<{ state: FirstSeenState; dirty: boolean }> {
  const stored = await getKvJson<unknown>(sql, KV_NAMESPACE, FIRST_SEEN_KEY).catch(() => null);
  const state = normalizeFirstSeen(stored);
  let dirty = stored === null;

  const [dashRows, pubRows] = await Promise.all([
    sql
      .prepare("SELECT speaker, MIN(t) AS first_t, MAX(t) AS last_t FROM dashboard_messages WHERE t >= ? AND role = 'user' GROUP BY speaker")
      .bind(state.dashboardWatermark)
      .all<{ speaker: string; first_t: string; last_t: string }>(),
    sql
      .prepare("SELECT speaker, MIN(t) AS first_t, MAX(t) AS last_t FROM public_messages WHERE t >= ? AND role = 'user' GROUP BY speaker")
      .bind(state.publicWatermark)
      .all<{ speaker: string; first_t: string; last_t: string }>(),
  ]);

  let nextDash = state.dashboardWatermark;
  for (const row of dashRows) {
    if (typeof row.last_t === 'string' && row.last_t > nextDash) nextDash = row.last_t;
    if (LABEL_RE.test(row.speaker) && typeof row.first_t === 'string' && Number.isFinite(Date.parse(row.first_t))) {
      const cur = state.firstSeen[row.speaker];
      if (!cur || row.first_t < cur) {
        state.firstSeen[row.speaker] = row.first_t;
        dirty = true;
      }
    }
  }
  if (nextDash !== state.dashboardWatermark) {
    state.dashboardWatermark = nextDash;
    dirty = true;
  }

  let nextPub = state.publicWatermark;
  for (const row of pubRows) {
    if (typeof row.last_t === 'string' && row.last_t > nextPub) nextPub = row.last_t;
    if (LABEL_RE.test(row.speaker) && typeof row.first_t === 'string' && Number.isFinite(Date.parse(row.first_t))) {
      const cur = state.firstSeen[row.speaker];
      if (!cur || row.first_t < cur) {
        state.firstSeen[row.speaker] = row.first_t;
        dirty = true;
      }
    }
  }
  if (nextPub !== state.publicWatermark) {
    state.publicWatermark = nextPub;
    dirty = true;
  }

  return { state, dirty };
}

async function runBatches(sql: SqlDb, statements: readonly SqlStatement[]): Promise<void> {
  for (let i = 0; i < statements.length; i += BATCH_LIMIT) {
    await sql.batch(statements.slice(i, i + BATCH_LIMIT));
  }
}

/**
 * Runs one idempotent pass: acquires `job_leases('contributor_stats')`, derives all current contributions from D1,
 * preserves monotonic ranks and historical months, and batch-upserts only changed rows into `contributor_stats` and
 * `kv_state(contributors/thresholds, contributors/first_seen)`.
 */
export async function runCloudContributorStats(options: CloudContributorStatsOptions): Promise<CloudContributorStatsResult> {
  const { sql } = options;
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const zone = options.zone ?? 'Asia/Shanghai';
  const owner = options.owner ?? `cron:${nowMs}`;

  const lease = await acquireLease(sql, { jobName: CONTRIBUTOR_STATS_LEASE, owner, ttlMs: LEASE_TTL_MS, nowMs });
  if (!lease) return { status: 'locked', members: 0, written: 0, rankedUp: 0, thresholdsWritten: false };

  try {
    const [existingRows, storedThresholdsRaw, firstSeenLoaded] = await Promise.all([
      sql
        .prepare('SELECT label, rank, months, ranked_up_on, score, answer, useful, correction, interview FROM contributor_stats WHERE rank >= 0')
        .all<ExistingStatRow>(),
      getKv(sql, KV_NAMESPACE, THRESHOLDS_KEY),
      loadFirstSeen(sql),
    ]);

    let storedThresholds: number[] | undefined;
    if (storedThresholdsRaw !== null) {
      try {
        const parsed = JSON.parse(storedThresholdsRaw);
        if (validThresholds(parsed)) storedThresholds = parsed;
      } catch { storedThresholds = undefined; }
    }
    const thresholds = options.thresholds && validThresholds([...options.thresholds])
      ? [...options.thresholds]
      : (storedThresholds ?? [...DEFAULT_THRESHOLDS]);

    const contributions = new Map<string, Contribution[]>();
    const add = (who: string | undefined, c: Contribution) => {
      if (!who || !LABEL_RE.test(who)) return;
      const list = contributions.get(who);
      if (list) list.push(c);
      else contributions.set(who, [c]);
    };

    await Promise.all([
      loadEntryContributions(sql, add),
      loadInterviewContributions(sql, options.pseudonymSecret, add),
    ]);

    const existingMap = new Map(existingRows.map(r => [r.label, r]));
    let previous: LevelSnapshot | undefined;
    if (existingRows.length > 0) {
      const members: Record<string, Member> = {};
      for (const r of existingRows) {
        if (!LABEL_RE.test(r.label)) continue;
        const clampedRank = (RANKS.includes(r.rank as Rank) ? r.rank : 1) as Rank;
        members[r.label] = {
          score: Number(r.score),
          rank: clampedRank,
          months: Math.max(0, Math.trunc(Number(r.months))),
          joinedFrom: 'records',
          breakdown: {
            answer: Math.max(0, Math.trunc(Number(r.answer))),
            useful: Math.max(0, Math.trunc(Number(r.useful))),
            correction: Math.max(0, Math.trunc(Number(r.correction))),
            interview: Math.max(0, Math.trunc(Number(r.interview))),
          },
          ...(r.ranked_up_on ? { rankedUpOn: r.ranked_up_on } : {}),
        };
      }
      if (Object.keys(members).length > 0) {
        previous = { version: 1, computedAt: nowIso, thresholds, members };
      }
    }

    const inputs = new Map<string, MemberInput>();
    const allLabels = new Set<string>([
      ...contributions.keys(),
      ...Object.keys(firstSeenLoaded.state.firstSeen),
      ...existingMap.keys(),
    ]);
    for (const label of allLabels) {
      if (!LABEL_RE.test(label)) continue;
      const firstAt = firstSeenLoaded.state.firstSeen[label];
      const recordMonths = firstAt ? fullMonths(firstAt, nowIso) : 0;
      const prevMonths = Math.max(0, Math.trunc(Number(existingMap.get(label)?.months ?? 0)));
      const joined: MemberInput['joined'] = prevMonths > recordMonths
        ? { at: anchorForMonths(now, prevMonths), from: 'qq' }
        : (firstAt ? { at: firstAt, from: 'records' } : undefined);
      inputs.set(label, {
        contributions: contributions.get(label) ?? [],
        ...(joined ? { joined } : {}),
      });
    }

    const day = dayInZone(now, zone);
    const next = nextSnapshot(previous, inputs, now, thresholds, day);

    const writes: SqlStatement[] = [];
    let rankedUp = 0;
    for (const [label, m] of Object.entries(next.members)) {
      const prev = existingMap.get(label);
      const rankedUpOn = m.rankedUpOn ?? null;
      if (previous && m.rank > (previous.members[label]?.rank ?? 1)) rankedUp++;
      if (
        prev
        && Number(prev.rank) === m.rank
        && Number(prev.months) === m.months
        && (prev.ranked_up_on ?? null) === rankedUpOn
        && Number(prev.score) === m.score
        && Number(prev.answer) === m.breakdown.answer
        && Number(prev.useful) === m.breakdown.useful
        && Number(prev.correction) === m.breakdown.correction
        && Number(prev.interview) === m.breakdown.interview
      ) {
        continue;
      }
      writes.push(
        sql
          .prepare(UPSERT_STAT)
          .bind(
            label,
            m.rank,
            m.months,
            rankedUpOn,
            m.score,
            m.breakdown.answer,
            m.breakdown.useful,
            m.breakdown.correction,
            m.breakdown.interview,
            nowIso,
          ),
      );
    }
    const written = writes.length;

    const thresholdsJson = JSON.stringify(next.thresholds);
    const thresholdsWritten = storedThresholdsRaw !== thresholdsJson;
    if (thresholdsWritten) {
      writes.push(setKvJsonStmt(sql, KV_NAMESPACE, THRESHOLDS_KEY, next.thresholds, nowIso));
    }
    if (firstSeenLoaded.dirty) {
      writes.push(setKvJsonStmt(sql, KV_NAMESPACE, FIRST_SEEN_KEY, firstSeenLoaded.state, nowIso));
    }

    await runBatches(sql, writes);
    return {
      status: 'ok',
      members: Object.keys(next.members).length,
      written,
      rankedUp,
      thresholdsWritten,
    };
  } finally {
    await releaseLease(sql, { jobName: CONTRIBUTOR_STATS_LEASE, owner, nowMs }).catch(() => undefined);
  }
}
