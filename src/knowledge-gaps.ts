/**
 * Weekly knowledge-gap pool (#1202, parent #1059). The admin 数据页 reads the top 20 topics of a week from
 * knowledge_gap_weekly (0057, written by the weekly job #1201) and changes their status, kept in knowledge_gap_status
 * (0064). Rows arrive already desensitized; this module redacts again on the way out and never returns a question's
 * original text. Reads and writes SQL only.
 */
import type { SqlDb } from './db/sql.js';
import { GAP_CHANNELS, parseChannels, type GapChannel } from './knowledge-gap/channels.js';
import { HIDDEN_TOPIC, hasDate, looksPrivate, maskPrivate } from './redaction.js';

export { looksPrivate };

export const GAP_LIMIT = 20;
export const GAP_STATUSES = ['pending', 'filled', 'ignored'] as const;
export const GAP_KINDS = ['missing_content', 'retrieval'] as const;
export const GAP_SUGGESTIONS = ['', 'essence', 'topic', 'faq'] as const;

export type GapStatus = (typeof GAP_STATUSES)[number];
export type GapKind = (typeof GAP_KINDS)[number];
export type GapSuggestion = (typeof GAP_SUGGESTIONS)[number];

export class GapQueryError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = 'GapQueryError'; }
}

export interface GapItem {
  /** Rank in the week (1–20): the row id the page sends back when it changes a status. */
  id: number;
  topic: string;
  /** The weekly row's 2–3 redacted phrasings; a phrasing that fails redaction is dropped. */
  samples: string[];
  count: number;
  kind: GapKind;
  status: GapStatus;
  suggestion: GapSuggestion;
  statusAt: string | null;
  /** Only for filled rows: true when the topic showed up again in a later week, false when a later week exists without it, null while no later week is written. */
  reappeared: boolean | null;
}

export interface GapReport {
  week: string | null;
  weeks: string[];
  asOf: string | null;
  metrics: {
    total: number; pending: number; filled: number; ignored: number; reappeared: number;
    searches: number | null; zeroResults: number | null; zeroRate: number | null;
  };
  items: GapItem[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export { HIDDEN_TOPIC };

/**
 * Text shown on the page. A dated text is kept with its date and loses only the private part (#1241); any other text that
 * looks private is dropped as a whole ('' ). The rest is trimmed to `max` characters.
 */
export function cleanGapText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  let text = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (looksPrivate(text)) {
    if (!hasDate(text)) return '';
    text = maskPrivate(text, HIDDEN_TOPIC);
    if (looksPrivate(text.split(HIDDEN_TOPIC).join(' '))) return '';
  }
  if (!text) return '';
  return Array.from(text).slice(0, max).join('');
}

function cleanSamples(raw: unknown): string[] {
  let list: unknown;
  try { list = JSON.parse(String(raw)); } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.map((entry) => cleanGapText(entry, 80)).filter(Boolean).slice(0, 3);
}

function oneOf<T extends string>(list: readonly T[], value: string | null, label: string): T | null {
  if (value === null || value === '') return null;
  if (!(list as readonly string[]).includes(value)) throw new GapQueryError(400, `${label}不对`);
  return value as T;
}

export interface GapFilters { week: string | null; kind: GapKind | null; status: GapStatus | null; channel: GapChannel | null }

export function parseGapFilters(params: URLSearchParams): GapFilters {
  const week = params.get('week');
  if (week !== null && week !== '' && (!DAY.test(week) || Number.isNaN(Date.parse(`${week}T00:00:00Z`)))) throw new GapQueryError(400, '知识缺口参数无效');
  try {
    return {
      week: week || null,
      kind: oneOf(GAP_KINDS, params.get('kind'), '类型'),
      status: oneOf(GAP_STATUSES, params.get('status'), '状态'),
      channel: oneOf(GAP_CHANNELS, params.get('channel'), '渠道'),
    };
  } catch {
    throw new GapQueryError(400, '知识缺口参数无效');
  }
}

type Row = { rank: number; topic: string; samples: string; count: number; kind: string; channels: string; status: GapStatus | null; suggestion: GapSuggestion | null; status_at: string | null; later: number };

export async function readKnowledgeGaps(sql: SqlDb, filters: GapFilters, now: number): Promise<GapReport> {
  const weeks = (await sql.prepare('SELECT DISTINCT week FROM knowledge_gap_weekly ORDER BY week DESC LIMIT 12').all<{ week: string }>()).map((r) => r.week);
  const week = filters.week ?? weeks[0] ?? null;
  const empty: GapReport['metrics'] = { total: 0, pending: 0, filled: 0, ignored: 0, reappeared: 0, searches: null, zeroResults: null, zeroRate: null };
  if (!week) return { week: null, weeks, asOf: new Date(now).toISOString(), metrics: empty, items: [] };
  const rows = await sql.prepare(
    `SELECT g.rank, g.topic, g.samples, g.count, g.kind, g.channels, s.status, s.suggestion, s.status_at,
            (SELECT COUNT(*) FROM knowledge_gap_weekly later WHERE later.topic = g.topic AND later.week > g.week) AS later
       FROM knowledge_gap_weekly g LEFT JOIN knowledge_gap_status s ON s.week = g.week AND s.topic = g.topic
      WHERE g.week = ? ORDER BY g.rank ASC`,
  ).bind(week).all<Row>();
  const newerWeek = weeks.some((w) => w > week);
  const items = rows.map((row): GapItem & { channels: GapChannel[] } => {
    const status = row.status ?? 'pending';
    return {
      id: row.rank,
      topic: cleanGapText(row.topic, 60) || HIDDEN_TOPIC,
      samples: cleanSamples(row.samples),
      count: row.count,
      kind: row.kind === 'retrieval' ? 'retrieval' : 'missing_content',
      status,
      suggestion: row.suggestion ?? '',
      statusAt: row.status_at,
      reappeared: status !== 'filled' ? null : row.later > 0 ? true : newerWeek ? false : null,
      channels: parseChannels(row.channels),
    };
  });
  const metrics = { ...empty, total: items.length };
  for (const item of items) {
    metrics[item.status] += 1;
    if (item.reappeared) metrics.reappeared += 1;
  }
  try {
    const snapshot = await sql.prepare("SELECT searches, searches_zero_result FROM analytics_snapshots WHERE period = 'week' AND day = ?").bind(week).first<{ searches: number; searches_zero_result: number }>();
    if (snapshot) {
      metrics.searches = snapshot.searches;
      metrics.zeroResults = snapshot.searches_zero_result;
      metrics.zeroRate = snapshot.searches > 0 ? Math.round((snapshot.searches_zero_result / snapshot.searches) * 1000) / 1000 : null;
    }
  } catch {
    // The snapshot table is a different migration; without it the rate is simply unknown.
  }
  const shown = items.filter((item) => (!filters.kind || item.kind === filters.kind) && (!filters.status || item.status === filters.status) && (!filters.channel || item.channels.includes(filters.channel)));
  return {
    week, weeks, asOf: new Date(now).toISOString(), metrics,
    items: shown.slice(0, GAP_LIMIT).map((item) => ({
      id: item.id, topic: item.topic, samples: item.samples, count: item.count, kind: item.kind,
      status: item.status, suggestion: item.suggestion, statusAt: item.statusAt, reappeared: item.reappeared,
    })),
  };
}

/** A row is addressed by (week, rank), the id the read returns; the topic text never travels back. */
export interface GapUpdate { week: string; id: number; status?: GapStatus; suggestion?: GapSuggestion }

/** The body of POST /api/admin/knowledge-gaps, or throws 400. Only these keys are accepted. */
export function parseGapUpdate(body: unknown): GapUpdate {
  const bad = () => new GapQueryError(400, '知识缺口参数无效');
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad();
  const input = body as Record<string, unknown>;
  const allowed = new Set(['week', 'id', 'status', 'suggestion']);
  if (Object.keys(input).some((key) => !allowed.has(key))) throw bad();
  const { week, id, status, suggestion } = input;
  if (typeof week !== 'string' || !DAY.test(week) || typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > GAP_LIMIT) throw bad();
  if (status === undefined && suggestion === undefined) throw bad();
  if (status !== undefined && (typeof status !== 'string' || !(GAP_STATUSES as readonly string[]).includes(status))) throw bad();
  if (suggestion !== undefined && (typeof suggestion !== 'string' || !(GAP_SUGGESTIONS as readonly string[]).includes(suggestion))) throw bad();
  return { week, id, status: status as GapStatus | undefined, suggestion: suggestion as GapSuggestion | undefined };
}

/** Returns false when the week has no row with that rank. status_at moves only when the status itself changes. */
export async function updateKnowledgeGap(sql: SqlDb, update: GapUpdate, nowIso: string): Promise<boolean> {
  const row = await sql.prepare('SELECT topic FROM knowledge_gap_weekly WHERE week = ? AND rank = ?').bind(update.week, update.id).first<{ topic: string }>();
  if (!row) return false;
  const status = update.status ?? null;
  const suggestion = update.suggestion ?? null;
  await sql.prepare(
    `INSERT INTO knowledge_gap_status (week, topic, status, suggestion, status_at) VALUES (?, ?, COALESCE(?, 'pending'), COALESCE(?, ''), ?)
     ON CONFLICT (week, topic) DO UPDATE SET
       status_at = CASE WHEN ? IS NOT NULL AND ? <> status THEN ? ELSE status_at END,
       status = COALESCE(?, status),
       suggestion = COALESCE(?, suggestion)`,
  ).bind(update.week, row.topic, status, suggestion, status !== null && status !== 'pending' ? nowIso : null, status, status, nowIso, status, suggestion).run();
  return true;
}
