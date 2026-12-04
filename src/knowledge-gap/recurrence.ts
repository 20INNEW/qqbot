/**
 * #1203: the metric for "the gap was filled, did it stop coming back". For every topic the maintainer marked filled
 * (knowledge_gap_status, #1202), count how often the same topic showed up on a weekly board that starts after the fill
 * and no later than 14 days after it. Counts only; no phrase leaves this module.
 */
import type { SqlDb } from "../db/sql.js";
import { normalize } from "./board.js";
import { cosine } from "./vector.js";

export const RECURRENCE_DAYS = 14;
const DAY = 86_400_000;
const MAX_FILLED = 500;
const COHORTS = 8;

export interface RecurrenceCohort {
  /** The Monday of the week the topics were marked filled in. */
  week: string;
  filled: number;
  /** Filled topics that appeared on at least one board inside the window. */
  reappeared: number;
  /** Total asked count of those appearances. */
  occurrences: number;
  /** false while some topic's 14 days are still running: the numbers can still grow. */
  closed: boolean;
}

export interface Recurrence { windowDays: number; cohorts: RecurrenceCohort[] }

/** Same topic: equal after normalization, or (when vectors are given) close enough to be one cluster. */
export type SameTopic = (a: string, b: string) => boolean;
export const sameByText: SameTopic = (a, b) => normalize(a) === normalize(b);

export function sameByVector(vectors: ReadonlyMap<string, readonly number[]>, threshold: number): SameTopic {
  return (a, b) => {
    if (sameByText(a, b)) return true;
    const x = vectors.get(a), y = vectors.get(b);
    return x !== undefined && y !== undefined && cosine(x, y) >= threshold;
  };
}

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const mondayOf = (iso: string) => {
  const d = new Date(iso);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back)).toISOString().slice(0, 10);
};

interface FilledRow { week: string; topic: string; status_at: string }
interface BoardRow { week: string; topic: string; count: number }

/** Pure: the cohorts from the filled rows, the board rows and a clock. */
export function computeRecurrence(filled: readonly FilledRow[], boards: readonly BoardRow[], now: Date, same: SameTopic = sameByText): Recurrence {
  const cohorts = new Map<string, RecurrenceCohort>();
  for (const f of filled) {
    const at = Date.parse(f.status_at);
    if (!Number.isFinite(at)) continue;
    const day = new Date(at).toISOString().slice(0, 10);
    const cohortWeek = mondayOf(f.status_at);
    const cohort = cohorts.get(cohortWeek) ?? { week: cohortWeek, filled: 0, reappeared: 0, occurrences: 0, closed: true };
    cohort.filled += 1;
    const until = addDays(day, RECURRENCE_DAYS);
    if (now.getTime() < Date.parse(`${until}T00:00:00Z`)) cohort.closed = false;
    // Boards of weeks that start after the fill day and no later than 14 days after it.
    const seen = boards.filter((b) => b.week > day && b.week <= until && b.week > f.week && same(f.topic, b.topic));
    if (seen.length > 0) { cohort.reappeared += 1; cohort.occurrences += seen.reduce((sum, b) => sum + b.count, 0); }
    cohorts.set(cohortWeek, cohort);
  }
  return { windowDays: RECURRENCE_DAYS, cohorts: [...cohorts.values()].sort((a, b) => (a.week < b.week ? 1 : -1)).slice(0, COHORTS) };
}

/** Reads the filled statuses and the boards that can fall in their windows. */
export async function readRecurrence(sql: SqlDb, now: Date, same: SameTopic = sameByText): Promise<Recurrence> {
  const filled = await sql.prepare(
    "SELECT week, topic, status_at FROM knowledge_gap_status WHERE status = 'filled' AND status_at IS NOT NULL ORDER BY status_at DESC LIMIT ?",
  ).bind(MAX_FILLED).all<FilledRow>();
  if (filled.length === 0) return { windowDays: RECURRENCE_DAYS, cohorts: [] };
  const earliest = filled.reduce((min, f) => (f.week < min ? f.week : min), filled[0].week);
  const boards = await sql.prepare("SELECT week, topic, count FROM knowledge_gap_weekly WHERE week > ?").bind(earliest).all<BoardRow>();
  return computeRecurrence(filled, boards, now, same);
}

/** The topic texts a vector-based `same` needs embedded: every filled topic and every later board topic. */
export async function recurrenceTopics(sql: SqlDb): Promise<string[]> {
  const rows = await sql.prepare(
    `SELECT topic FROM knowledge_gap_status WHERE status = 'filled' UNION SELECT topic FROM knowledge_gap_weekly
     WHERE week >= COALESCE((SELECT MIN(week) FROM knowledge_gap_status WHERE status = 'filled'), '9999-12-31')`,
  ).all<{ topic: string }>();
  return rows.map((r) => String(r.topic)).sort();
}
