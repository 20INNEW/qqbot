/**
 * Cloud group-file query builders and R2 key helpers (#331, #882, #965).
 * Pure Workers/TS code with zero origin SQL/R2 bridge paths.
 */
import { normalizeGroupFileText } from './normalize.js';

export const GROUP_FILE_SQL_LIMITS = { statements: 40, sqlChars: 4000, params: 50, bodyBytes: 512 * 1024 } as const;

export interface GroupFileSearchFilter {
  uploader?: number;
  since?: string;
  until?: string;
}

export type GroupFileQuery =
  | { kind: 'recent' }
  | { kind: 'name'; name: string[] }
  | { kind: 'match'; index: string[]; name: string[] };

const SHA = /^[0-9a-f]{64}$/;
const FTS_TABLES = new Set(['group_file_fts', 'file_fts']);
const FILE_TABLES = new Set(['group_files', 'files']);
const DAY = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const STAMP = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,3}))?Z$/;

/**
 * The only search statement. `fts` and `files` are fixed names, never request input.
 * Uploader and time are bounds on the joined row, so LIMIT applies after them.
 * Do not replace MATCH with LIKE.
 */
export function groupFileSearchSql(fts: 'group_file_fts' | 'file_fts', files: 'group_files' | 'files'): string {
  if (!FTS_TABLES.has(fts) || !FILE_TABLES.has(files)) throw new Error('bad table');
  return `SELECT ${fts}.row_id AS id, ${fts}.idx AS idx, ${fts}.text AS text FROM ${fts} JOIN ${files} ON ${files}.id = ${fts}.row_id AND ${files}.group_id = ${fts}.group_id WHERE ${fts} MATCH ? AND ${fts}.group_id = ? AND ${files}.status = 'stored' AND ${files}.uploader >= ? AND ${files}.uploader <= ? AND ${files}.uploaded_at >= ? AND ${files}.uploaded_at <= ? ORDER BY rank LIMIT ?`;
}

/** UTC date or timestamp, or undefined. A date-only value is the start or end of that UTC day. */
export function groupFileTimeBound(value: unknown, end: boolean): string | undefined {
  if (typeof value !== 'string') return undefined;
  let iso: string;
  if (DAY.test(value)) iso = end ? `${value}T23:59:59.999Z` : `${value}T00:00:00.000Z`;
  else {
    const match = STAMP.exec(value);
    if (!match) return undefined;
    iso = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${(match[7] ?? '').padEnd(3, '0')}Z`;
  }
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed) || !new Date(parsed).toISOString().startsWith(iso.slice(0, 10))) return undefined;
  return iso;
}

/** Uploader and time binds, the full range when omitted. Undefined when a bound is unusable. */
function groupFileBounds(filter?: GroupFileSearchFilter): [number, number, string, string] | undefined {
  const bounds = filter && typeof filter === 'object' ? filter : {};
  let upMin = 1;
  let upMax = Number.MAX_SAFE_INTEGER;
  if (bounds.uploader != null) {
    if (!Number.isSafeInteger(bounds.uploader) || bounds.uploader <= 0) return undefined;
    upMin = upMax = bounds.uploader;
  }
  const since = bounds.since == null || bounds.since === '' ? '0001-01-01T00:00:00.000Z' : groupFileTimeBound(bounds.since, false);
  const until = bounds.until == null || bounds.until === '' ? '9999-12-31T23:59:59.999Z' : groupFileTimeBound(bounds.until, true);
  if (!since || !until || since > until) return undefined;
  return [upMin, upMax, since, until];
}

function groupFileCap(limit?: number): number {
  return Math.min(Math.max(Number.isSafeInteger(limit) && limit! > 0 ? limit! : 10, 1), 50);
}

/**
 * Binds for groupFileSearchSql. Undefined when the MATCH text or a bound is unusable.
 * An omitted uploader or time is the full range, not a table scan.
 */
export function groupFileSearchArgs(groupId: number, terms: readonly string[] | undefined, limit: number, filter?: GroupFileSearchFilter): { args: (string | number)[]; cap: number } | undefined {
  const match = ftsMatchQuery(terms);
  const bounds = groupFileBounds(filter);
  if (!match || !bounds || !Number.isSafeInteger(groupId) || groupId <= 0) return undefined;
  const cap = groupFileCap(limit);
  return { args: [match, groupId, ...bounds, cap * 5], cap };
}

/**
 * How a search runs (#965). Terms of three characters or more go to the trigram MATCH (`index`).
 * Two-character terms match the file name (`name`): on their own through groupFileNameSql, next to
 * trigram terms as a filter on the MATCH hits. One-character terms are dropped. No terms at all is the
 * newest-files listing. Undefined when a term is unusable or nothing is left to match.
 * Characters are code points, as the trigram tokenizer counts them.
 */
export function groupFileQuery(terms: readonly string[]): GroupFileQuery | undefined {
  if (!Array.isArray(terms)) return undefined;
  if (!terms.length) return { kind: 'recent' };
  const index: string[] = [];
  const name: string[] = [];
  for (const raw of terms) {
    if (typeof raw !== 'string') return undefined;
    const term = normalizeGroupFileText(raw).trim();
    if (term.length > 64 || /[\u0000-\u001f"]/.test(term)) return undefined;
    const chars = [...term].length;
    if (chars >= 3) index.push(term);
    else if (chars === 2) name.push(term);
    if (index.length + name.length === 5) break;
  }
  if (index.length) return { kind: 'match', index, name };
  return name.length ? { kind: 'name', name } : undefined;
}

/**
 * This group's stored rows, newest first, whose name contains each of `nameTerms` terms (none: every
 * row). `files` and `columns` are fixed by the caller, never request input. The `group_id` equality
 * and the `uploaded_at` range run on the (group_id, uploaded_at) index; `+status` keeps the planner
 * off the status index, which would read every group's rows. instr() runs on those rows' names only,
 * never on page text (#965).
 */
export function groupFileNameSql(files: 'group_files' | 'files', columns: string, nameTerms: number): string {
  if (!FILE_TABLES.has(files) || !/^[A-Za-z_][\w ,]*$/.test(columns) || !Number.isSafeInteger(nameTerms) || nameTerms < 0 || nameTerms > 5) throw new Error('bad name query');
  const names = ' AND instr(lower(name), ?) > 0'.repeat(nameTerms);
  return `SELECT ${columns} FROM ${files} WHERE group_id = ? AND +status = 'stored' AND uploader >= ? AND uploader <= ? AND uploaded_at >= ? AND uploaded_at <= ?${names} ORDER BY uploaded_at DESC LIMIT ?`;
}

/** Binds for groupFileNameSql. ASCII is lowered here to match SQLite's lower(). */
export function groupFileNameArgs(groupId: number, nameTerms: readonly string[], limit: number, filter?: GroupFileSearchFilter): { args: (string | number)[]; cap: number } | undefined {
  const bounds = groupFileBounds(filter);
  if (!bounds || !Number.isSafeInteger(groupId) || groupId <= 0 || !Array.isArray(nameTerms) || nameTerms.length > 5) return undefined;
  const cap = groupFileCap(limit);
  return { args: [groupId, ...bounds, ...nameTerms.map(asciiLower), cap], cap };
}

/** SQLite's lower() folds ASCII only; JS comparisons on names use the same folding. */
export function asciiLower(text: string): string {
  return String(text).replace(/[A-Z]+/g, s => s.toLowerCase());
}

/** A quoted trigram phrase. Empty when there is nothing to match. Terms shorter than 3 characters match nothing; that is the trigram index, not a LIKE scan. */
export function ftsMatchQuery(terms: readonly string[] | undefined): string | undefined {
  const clean: string[] = [];
  for (const raw of terms ?? []) {
    if (typeof raw !== 'string') return undefined;
    const term = normalizeGroupFileText(raw).trim();
    if (!term) continue;
    if (term.length > 64 || /[\u0000-\u001f"]/.test(term)) return undefined;
    clean.push(`"${term}"`);
    if (clean.length === 5) break;
  }
  return clean.length ? clean.join(' AND ') : undefined;
}

/** Key is built here. Callers pass a group id and a hash, not a raw object key. */
export function groupFileObjectKey(groupId: number, sha: string): string | undefined {
  if (!Number.isSafeInteger(groupId) || groupId <= 0 || !SHA.test(sha)) return undefined;
  return `group-files/${groupId}/${sha}`;
}
