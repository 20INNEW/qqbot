/**
 * #1169: the statements of the one-time import of the bot's pre-cloud group logs into group_messages (0050), and the
 * per-group marker history_search reads. The only group_messages statements /api/internal/conversation-sql accepts:
 * state-sql.ts allows these exact texts and nothing else on that table (no UPDATE: flipping a privacy flag would put a
 * private row into the FTS index).
 * No imports: the gateway Worker and the group Worker both bundle this file.
 */

/** rowValues' 16 values (group-messages.ts), in its order; ingested_at is the batch's createdAt. */
export const IMPORT_COLUMNS = [
  'group_id', 'id', 'at', 'day', 'role', 'user_id', 'nick', 'text', 'truncated', 'turn_id', 'reply_to', 'images',
  'private_knowledge', 'audit_only', 'jev', 'ingested_at',
] as const;
/** The columns the manifest hash covers: the content, not the batch stamp. */
export const CONTENT_COLUMNS = IMPORT_COLUMNS.slice(0, -1);
/** D1 binds at most 100 parameters per statement (16 × 6 = 96, CONVERSATION_SQL_LIMITS.params). */
export const INSERT_ROWS_MAX = 6;
export const DELETE_SEQ_MAX = 90;
export const PAGE_ROWS = 200;

const values = `(${IMPORT_COLUMNS.map(() => '?').join(', ')}, NULL, 'backfill')`;
/** Same source as the R2 backfill (0050's CHECK has no third value); epoch unknown. A row D1 already has stays. */
export const importInsert = (rows: number) =>
  `INSERT INTO group_messages (${IMPORT_COLUMNS.join(', ')}, epoch, source) VALUES ${Array(rows).fill(values).join(', ')} ON CONFLICT(group_id, id) DO NOTHING`;
/** Only rows this batch wrote (its ingested_at stamp), by the seq read back just before. */
export const importDelete = (rows: number) =>
  `DELETE FROM group_messages WHERE group_id = ? AND ingested_at = ? AND source = 'backfill' AND seq IN (${Array(rows).fill('?').join(', ')})`;

export const IMPORT_SQL = {
  /** The group's first cloud row (history-search.ts SQL.first): the import takes only local rows before it. */
  first: 'SELECT min(at) AS first FROM group_messages WHERE group_id = ?',
  /** The R2 backfill of the cloud rows is complete (messages-backfill.ts): only then is `first` the real first. */
  complete: "SELECT CAST(json_extract(value, '$.complete') AS INTEGER) AS complete FROM kv_state WHERE namespace = 'group_messages_backfill' AND key = ?",
  /** The group's rows before `before`, paged by (at, seq) on group_messages_at. */
  page: `SELECT seq, ${IMPORT_COLUMNS.join(', ')} FROM group_messages WHERE group_id = ? AND at < ? AND (at, seq) > (?, ?) ORDER BY at, seq LIMIT ${PAGE_ROWS}`,
  marker: "SELECT value FROM kv_state WHERE namespace = 'conversation_meta' AND key = ?",
  setMarker: "INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('conversation_meta', ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
} as const;

/** Every group_messages / group_messages_backfill statement the conversation endpoint runs. */
export const IMPORT_STATEMENTS: ReadonlySet<string> = new Set([
  IMPORT_SQL.first, IMPORT_SQL.complete, IMPORT_SQL.page,
  ...Array.from({ length: INSERT_ROWS_MAX }, (_, i) => importInsert(i + 1)),
  ...Array.from({ length: DELETE_SEQ_MAX }, (_, i) => importDelete(i + 1)),
]);

/**
 * conversation_meta key of a group's import. Value: { before, batch, complete, rows, updatedAt }. `before` (the first
 * cloud row when the first import started) never changes afterwards; `complete` is true only after a verified import
 * and false again after a rollback. history_search skips the bot's archive only while it is true.
 */
export const importMarkerKey = (group: number) => `pre-cloud-messages:${group}`;
export interface ImportMarker { before: string; batch: string; complete: boolean; rows: number; updatedAt: string }

export function parseImportMarker(value: unknown): ImportMarker | undefined {
  let m: any;
  try { m = typeof value === 'string' ? JSON.parse(value) : undefined; } catch { return undefined; }
  if (typeof m?.before !== 'string' || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(m.before) || typeof m.batch !== 'string' || typeof m.complete !== 'boolean') return undefined;
  return { before: m.before, batch: m.batch, complete: m.complete, rows: Number.isSafeInteger(m.rows) ? m.rows : 0, updatedAt: String(m.updatedAt ?? '') };
}
