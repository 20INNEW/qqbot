/**
 * 群聊会话的读写面。D1 实现用 #330 的表（gateway/migrations/0007_conversation_state.sql），内存实现给测试和没绑 D1 时用。
 * 群 DO 不把这些行写进自己的 storage。
 */
import { d1Sql, type D1Like, type SqlDb } from "../db/sql.js";
import { privateKnowledgeTurn } from "./tools.js";

const GROUP_ID = /^[1-9][0-9]{0,18}$/;
const TURN_ID = /^[A-Za-z0-9:_-]{1,80}$/;
const QUESTION_MAX = 200_000;

export interface StoredTurn {
  id: string;
  at: string;
  question: string;
  answer: string;
  provider: string;
  model: string;
  fallback: boolean;
  tools: readonly string[];
  phase: "running" | "done";
  failure?: string;
  /** Who asked. Memory is per person in the group, the scope the bot uses. */
  userId?: string;
  /** How the answer left: sent, uncertain (no result), or failed (definitely not sent). Absent when nothing was sent. */
  delivery?: Delivery;
  /** The turn read private material (#919); stored as conversation_turns.private_knowledge. */
  privateKnowledge?: boolean;
}

export type Delivery = "sent" | "uncertain" | "failed";
export type FinishPatch = Pick<StoredTurn, "answer" | "provider" | "model" | "fallback" | "tools"> & { failure?: string; delivery?: Delivery; privateKnowledge?: boolean };

export interface GroupSessionStore {
  /** Finished turns, oldest first. With userId, only that person's turns (the D1 store needs it). */
  load(groupId: string, userId?: string): Promise<readonly StoredTurn[]>;
  find(groupId: string, turnId: string): Promise<StoredTurn | undefined>;
  /** Insert a running row. False when that id is already present; the existing row is left as it is. */
  claim(groupId: string, turn: Pick<StoredTurn, "id" | "at" | "question" | "userId">): Promise<boolean>;
  finish(groupId: string, turnId: string, patch: FinishPatch): Promise<void>;
  /** All of this person's remembered answers in the current epoch, past the window too (the bot's omitted note). */
  retainedCount?(groupId: string, userId: string): Promise<number>;
  /** /reset-context (#877): later turns no longer load the group's earlier memory. History rows stay. */
  resetContext(groupId: string): Promise<void>;
}

export function assertGroupId(groupId: string): string {
  if (!GROUP_ID.test(groupId)) throw new Error("Invalid group");
  return groupId;
}

export function assertTurnId(turnId: string): string {
  if (!TURN_ID.test(turnId)) throw new Error("Invalid turn");
  return turnId;
}

export function assertUserId(userId: string): string {
  if (!GROUP_ID.test(userId)) throw new Error("Invalid user");
  return userId;
}

function copyTurn(turn: StoredTurn): StoredTurn {
  return { ...turn, tools: [...turn.tools] };
}

/** Process-local store. A second instance does not see the first. Not durable across eviction. */
export class MemoryGroupSessionStore implements GroupSessionStore {
  private readonly groups = new Map<string, StoredTurn[]>();
  /** Rows from before a reset: still found by id, never loaded as memory. */
  private readonly before = new WeakSet<StoredTurn>();

  async load(groupId: string, userId?: string): Promise<readonly StoredTurn[]> {
    return (this.groups.get(assertGroupId(groupId)) ?? []).filter(turn => !this.before.has(turn) && (userId === undefined || turn.userId === userId)).map(copyTurn);
  }

  async resetContext(groupId: string): Promise<void> {
    for (const row of this.groups.get(assertGroupId(groupId)) ?? []) this.before.add(row);
  }

  async find(groupId: string, turnId: string): Promise<StoredTurn | undefined> {
    const row = (this.groups.get(assertGroupId(groupId)) ?? []).find(turn => turn.id === assertTurnId(turnId));
    return row ? copyTurn(row) : undefined;
  }

  async claim(groupId: string, turn: Pick<StoredTurn, "id" | "at" | "question" | "userId">): Promise<boolean> {
    const group = assertGroupId(groupId);
    const id = assertTurnId(turn.id);
    if (!Number.isFinite(Date.parse(turn.at))) throw new Error("Invalid turn time");
    const question = turn.question.trim();
    if (!question || question.length > QUESTION_MAX) throw new Error("Invalid question");
    const rows = this.groups.get(group) ?? [];
    if (rows.some(row => row.id === id)) return false;
    rows.push({ id, at: new Date(turn.at).toISOString(), question, answer: "", provider: "", model: "", fallback: false, tools: [], phase: "running", ...(turn.userId ? { userId: assertUserId(turn.userId) } : {}) });
    this.groups.set(group, rows);
    return true;
  }

  async finish(groupId: string, turnId: string, patch: FinishPatch): Promise<void> {
    const rows = this.groups.get(assertGroupId(groupId));
    const row = rows?.find(item => item.id === assertTurnId(turnId));
    if (!row || row.phase !== "running") throw new Error("Turn is not running");
    row.answer = patch.answer;
    row.provider = patch.provider;
    row.model = patch.model;
    row.fallback = patch.fallback;
    row.tools = [...patch.tools];
    row.phase = "done";
    if (patch.failure) row.failure = patch.failure;
    if (patch.privateKnowledge) row.privateKnowledge = true;
    if (patch.delivery) row.delivery = patch.delivery;
  }
}

/** Recent memory read for the model: at most this many turns; the bot's window rule (recentWindow) then picks. */
export const D1_RECENT_TURNS = 20;

/**
 * Same rule as storedTurnText in src/conversation-memory.ts (that module is Node-only):
 * image payloads and QQ temporary image URLs never become durable text. test/group-agent-d1.ts keeps them equal.
 */
export function durableText(text: string): string {
  return text.replace(/data:image\/[^;\s]+;base64,[A-Za-z0-9+/=]+/gi, "[原图不保存]").replace(/https?:\/\/(?:[^\s/]+\.)?(?:qpic\.cn|qq\.com)\/[^\s]+/gi, "[QQ临时图片地址不保存]");
}

/**
 * #1171 step 2: a member's turns up to their cover row (0056 conversation_summary_covers) are in the segment's
 * rolling summary (compaction.ts), so memory reads only the turns after it. Same order and filters as before: the
 * index on (scope, epoch, time, id) still serves the order, the cover is one primary-key lookup.
 */
const AFTER_COVER = `LEFT JOIN conversation_summary_covers c ON c.scope = t.scope AND c.epoch = t.epoch
  WHERE t.scope=? AND t.epoch=? AND t.answer<>'' AND (c.scope IS NULL OR t.time > c.through_at OR (t.time = c.through_at AND t.id > c.through_id))`;
export const STORE_SQL = {
  load: `SELECT t.id, t.time, t.question, t.answer, t.delivery, t.outcome FROM conversation_turns t ${AFTER_COVER} ORDER BY t.time DESC, t.id DESC LIMIT ?`,
  count: `SELECT count(*) AS n FROM conversation_turns t ${AFTER_COVER} AND (t.outcome IS NULL OR t.outcome='answer')`,
  /** Before 0056 is applied: every turn of the epoch, as until #1171 step 2. */
  loadAll: "SELECT id, time, question, answer, delivery, outcome FROM conversation_turns WHERE scope=? AND epoch=? AND answer<>'' ORDER BY time DESC, id DESC LIMIT ?",
  countAll: "SELECT count(*) AS n FROM conversation_turns WHERE scope=? AND epoch=? AND answer<>'' AND (outcome IS NULL OR outcome='answer')",
} as const;

/** The read after the member's cover, or the plain read while 0056 is not applied: memory never fails over it. */
async function uncovered<T>(read: () => Promise<T>, before: () => Promise<T>): Promise<T> {
  try { return await read(); } catch (error) {
    if (!/no such table/i.test(String((error as Error)?.message ?? ""))) throw error;
    return before();
  }
}

/**
 * Group turns in D1 (#723), on the #330 tables the bot's memory was copied into:
 * - claims: conversation_claims (chat `group:<id>`, message = turn id). A repeated id is not run again.
 * - memory: conversation_turns, scope `group:<group>:user:<user>`, the current epoch from conversation_epochs,
 *   after the member's cover row (#1171 step 2, STORE_SQL above).
 *   Only answers that were sent (or whose send result is unknown, marked uncertain) are written; a failed send
 *   or a failed turn leaves no row, so the next turn never sees an answer the group did not get.
 * The question and asker are held in memory between claim and finish. If the object is evicted in between,
 * finish writes nothing; the claim still blocks a rerun.
 */
export class D1GroupSessionStore implements GroupSessionStore {
  private readonly pending = new Map<string, { at: string; question: string; userId?: string }>();

  constructor(private readonly sql: SqlDb) {}

  /** The bot's ConversationMemory.reset for a group chat: one epoch for every member's memory (conversation-context-reset.md). */
  async resetContext(groupId: string): Promise<void> {
    await this.sql.prepare(
      `INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('conversation_epochs', ?, '1', ?)
       ON CONFLICT(namespace, key) DO UPDATE SET
         value = CAST(CAST(kv_state.value AS INTEGER) + 1 AS TEXT),
         updated_at = excluded.updated_at`,
    ).bind(`group:${assertGroupId(groupId)}`, new Date().toISOString()).run();
  }

  private async epoch(groupId: string): Promise<number> {
    const row = await this.sql
      .prepare("SELECT CAST(value AS INTEGER) AS epoch FROM kv_state WHERE namespace = 'conversation_epochs' AND key = ?")
      .bind(`group:${groupId}`)
      .first<{ epoch: number }>();
    return Number(row?.epoch ?? 0);
  }

  async load(groupId: string, userId?: string): Promise<readonly StoredTurn[]> {
    const group = assertGroupId(groupId);
    if (userId === undefined) return [];
    const user = assertUserId(userId);
    const scope = `group:${group}:user:${user}`, epoch = await this.epoch(group);
    type Row = { id: string; time: string; question: string; answer: string; delivery: string | null; outcome: string | null };
    const rows = await uncovered(
      () => this.sql.prepare(STORE_SQL.load).bind(scope, epoch, D1_RECENT_TURNS).all<Row>(),
      () => this.sql.prepare(STORE_SQL.loadAll).bind(scope, epoch, D1_RECENT_TURNS).all<Row>());
    // No budget here (#1151): the rows are read whole anyway, and memoryText applies the one window rule (memory-window.ts).
    return rows.filter(row => row.outcome === null || row.outcome === "answer").reverse()
      .map(row => ({ id: row.id, at: row.time, question: row.question, answer: row.answer, provider: "", model: "", fallback: false, tools: [], phase: "done", userId: user, ...(row.delivery === "uncertain" ? { delivery: "uncertain" as const } : {}) }));
  }

  async retainedCount(groupId: string, userId: string): Promise<number> {
    const group = assertGroupId(groupId), user = assertUserId(userId);
    const scope = `group:${group}:user:${user}`, epoch = await this.epoch(group);
    const row = await uncovered(
      () => this.sql.prepare(STORE_SQL.count).bind(scope, epoch).first<{ n: number }>(),
      () => this.sql.prepare(STORE_SQL.countAll).bind(scope, epoch).first<{ n: number }>());
    return Number(row?.n ?? 0);
  }

  async find(groupId: string, turnId: string): Promise<StoredTurn | undefined> {
    const group = assertGroupId(groupId);
    const id = assertTurnId(turnId);
    const done = await this.sql.prepare("SELECT scope, time, question, answer FROM conversation_turns WHERE scope >= ? AND scope < ? AND id=?")
      .bind(`group:${group}:user:`, `group:${group}:user;`, id).first<{ scope: string; time: string; question: string; answer: string }>();
    if (done) return { id, at: done.time, question: done.question, answer: done.answer, provider: "", model: "", fallback: false, tools: [], phase: "done", userId: done.scope.slice(`group:${group}:user:`.length) };
    const claim = await this.sql.prepare("SELECT time FROM conversation_claims WHERE chat=? AND message=?").bind(`group:${group}`, id).first<{ time: string }>();
    // Claimed but not stored: still running, or it failed or was not delivered. Either way it is not run again.
    return claim ? { id, at: claim.time, question: "", answer: "", provider: "", model: "", fallback: false, tools: [], phase: "running" } : undefined;
  }

  async claim(groupId: string, turn: Pick<StoredTurn, "id" | "at" | "question" | "userId">): Promise<boolean> {
    const group = assertGroupId(groupId);
    const id = assertTurnId(turn.id);
    if (!Number.isFinite(Date.parse(turn.at))) throw new Error("Invalid turn time");
    const question = turn.question.trim();
    if (!question || question.length > QUESTION_MAX) throw new Error("Invalid question");
    const userId = turn.userId === undefined ? undefined : assertUserId(turn.userId);
    const at = new Date(turn.at).toISOString();
    const { changes } = await this.sql.prepare("INSERT INTO conversation_claims(chat, message, time) VALUES (?, ?, ?) ON CONFLICT(chat, message) DO NOTHING")
      .bind(`group:${group}`, id, at).run();
    if (changes === 0) return false;
    this.pending.set(`${group}:${id}`, { at, question, ...(userId ? { userId } : {}) });
    return true;
  }

  async finish(groupId: string, turnId: string, patch: FinishPatch): Promise<void> {
    const group = assertGroupId(groupId);
    const id = assertTurnId(turnId);
    const held = this.pending.get(`${group}:${id}`);
    this.pending.delete(`${group}:${id}`);
    if (!held?.userId || !patch.answer.trim() || patch.failure || patch.delivery === "failed" || patch.delivery === undefined) return;
    const epoch = await this.epoch(group);
    await this.sql.prepare(`INSERT INTO conversation_turns(scope, id, time, question, answer, epoch, private_knowledge, shadow_eligible, shadow_unsafe, shadow_derived, delivery, outcome)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, 'answer') ON CONFLICT(scope, id) DO NOTHING`)
      .bind(`group:${group}:user:${held.userId}`, id, held.at, durableText(held.question), durableText(patch.answer), epoch, patch.privateKnowledge || privateKnowledgeTurn(patch.tools) ? 1 : 0, patch.delivery === "uncertain" ? "uncertain" : null).run();
  }
}

/** #1769: retain deduplication claims for 30 days (aligned with TRACE_DAYS / SEAL_DAYS), then purge in bounded batches. */
export const CONVERSATION_CLAIMS_RETENTION_DAYS = 30;
export const CONVERSATION_CLAIMS_PURGE_LIMIT = 500;

/** Bounded indexed cleanup of expired conversation_claims rows using conversation_claims_time(time). Recent rows stay untouched. */
export async function purgeExpiredConversationClaims(
  sql: SqlDb,
  now = Date.now(),
  options: { retentionDays?: number; limit?: number } = {},
): Promise<number> {
  const retentionDays = options.retentionDays ?? CONVERSATION_CLAIMS_RETENTION_DAYS;
  const limit = options.limit ?? CONVERSATION_CLAIMS_PURGE_LIMIT;
  const cutoff = new Date(now - retentionDays * 86_400_000).toISOString();
  try {
    const res = await sql.prepare(
      "DELETE FROM conversation_claims WHERE rowid IN (SELECT rowid FROM conversation_claims WHERE time < ? LIMIT ?)",
    ).bind(cutoff, limit).run();
    return res.changes;
  } catch (error) {
    if (/no such table/i.test(String((error as Error)?.message ?? error))) return 0;
    throw error;
  }
}

export interface ConversationClaimsPurgeEnv {
  DB?: D1Like;
  CLOUD_GROUPS?: string;
  GROUP_TURN_LOG?: string;
}

type ClaimsPurgeLog = (event: string, data: Record<string, unknown>) => void;
const defaultClaimsPurgeLog: ClaimsPurgeLog = (event, data) => console.log(JSON.stringify({ event, ...data }));

/** Daily SEAL_CRON wrapper (#1769): runs only when cloud groups or turn logging are active, avoiding touching DB when disabled. */
export async function runConversationClaimsPurge(
  env: ConversationClaimsPurgeEnv,
  now = Date.now(),
  log: ClaimsPurgeLog = defaultClaimsPurgeLog,
): Promise<number | undefined> {
  if (!env.CLOUD_GROUPS?.trim() && env.GROUP_TURN_LOG?.trim() !== "on") return undefined;
  const db = env.DB;
  if (!db) return undefined;
  try {
    const deleted = await purgeExpiredConversationClaims(d1Sql(db), now);
    log("conversation_claims_purge", { deleted });
    return deleted;
  } catch (error) {
    log("conversation_claims_purge_failed", { message: String((error as Error)?.message ?? error).slice(0, 200) });
    return 0;
  }
}
