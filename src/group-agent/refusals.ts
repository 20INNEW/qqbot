/**
 * Who a cloud group does not answer (#878), in D1 `reply_blocks` (0032): the admin's global manual list (scope
 * 'global') and each refusal group's three-refusal state (scope 'group:<id>'). The bot's rules and texts
 * (src/refusal-rules.ts); the refusal groups and the auto-penalty switch come from the bot config in the policy row.
 */
import type { SqlDb } from "../db/sql.js";
import {
  MANUAL_REPLY_HELP, MANUAL_REPLY_UNCONFIRMED, REFUSAL_RESET, REFUSAL_UNAVAILABLE, REFUSAL_USAGE,
  manualReplyReceipt, parseManualReplyCommand, parseRefusalCommand, refusalLayerText, refusalStatusText,
} from "../refusal-rules.js";
import type { GroupRole } from "./tools.js";

export interface RefusalPolicy {
  /** groupRuntime.protected on the bot: the groups with three refusals. */
  groups: readonly number[];
  /** groupRefusalAutoPenaltyEnabled on the bot (default on). Off: nothing is counted, blocks and resets still apply. */
  autoPenalty: boolean;
}

export const NO_REFUSAL: RefusalPolicy = { groups: [], autoPenalty: false };
const groupScope = (groupId: number) => `group:${groupId}`;
const UPSERT = `INSERT INTO reply_blocks (scope, user_id, count, blocked, updated_at) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(scope, user_id) DO UPDATE SET count = excluded.count, blocked = excluded.blocked, updated_at = excluded.updated_at`;

interface Row { scope: string; count: number; blocked: number }

async function rows(sql: SqlDb, groupId: number, userId: number): Promise<{ global?: Row; group?: Row }> {
  const found = await sql.prepare("SELECT scope, count, blocked FROM reply_blocks WHERE user_id = ? AND scope IN ('global', ?)").bind(userId, groupScope(groupId)).all<Row>();
  return { global: found.find(r => r.scope === "global"), group: found.find(r => r.scope !== "global") };
}

/**
 * Whether this asker gets no answer here. A D1 error throws: the caller holds the turn, like the bot's group-wide
 * hold on unreadable state.
 */
export async function askerBlocked(sql: SqlDb, policy: RefusalPolicy, groupId: number, userId: number): Promise<boolean> {
  if (!Number.isSafeInteger(userId) || userId <= 0) return false;
  const found = await rows(sql, groupId, userId);
  return found.global?.blocked === 1 || (policy.groups.includes(groupId) && found.group?.blocked === 1);
}

/** One delivered 不予回答 in a refusal group: counted once per question message, blocked at the third. */
export async function recordRefusal(sql: SqlDb, policy: RefusalPolicy, groupId: number, userId: number, messageId: string, now: number): Promise<boolean> {
  if (!policy.autoPenalty || !policy.groups.includes(groupId) || !Number.isSafeInteger(userId) || userId <= 0) return false;
  const at = new Date(now).toISOString();
  const { changes } = await sql.prepare("INSERT INTO refusal_hits (group_id, message_id, user_id, at) VALUES (?, ?, ?, ?) ON CONFLICT(group_id, message_id) DO NOTHING").bind(groupId, messageId, userId, at).run();
  if (!changes) return false;
  // Not in one batch with the hit: a crash between the two misses a count, never adds one.
  await sql.prepare(`INSERT INTO reply_blocks (scope, user_id, count, blocked, updated_at) VALUES (?, ?, 1, 0, ?)
    ON CONFLICT(scope, user_id) DO UPDATE SET count = MIN(3, count + 1), blocked = CASE WHEN count + 1 >= 3 THEN 1 ELSE blocked END, updated_at = excluded.updated_at`)
    .bind(groupScope(groupId), userId, at).run();
  return true;
}

/**
 * `/refusal status|reset QQ号`, the bot's refusalControl: only in a refusal group, only an admin or this group's
 * manager. undefined means the command is not for this group or this person: consumed without a reply.
 */
export async function refusalCommand(sql: SqlDb, policy: RefusalPolicy, groupId: number, role: GroupRole, text: string, now: number): Promise<string | undefined> {
  if (!policy.groups.includes(groupId) || role === "member") return undefined;
  const command = parseRefusalCommand(text);
  if (!command) return REFUSAL_USAGE;
  try {
    if (command.action === "reset") {
      // A cleared row stays (blocked 0), so the bot's seed never restores the old count.
      await sql.prepare(UPSERT).bind(groupScope(groupId), command.userId, 0, 0, new Date(now).toISOString()).run();
      return REFUSAL_RESET;
    }
    const row = (await rows(sql, groupId, command.userId)).group;
    return refusalStatusText({ confirmedCount: row?.count ?? 0, uncertainAttempts: 0, blocked: row?.blocked === 1 });
  } catch {
    return REFUSAL_UNAVAILABLE;
  }
}

/** `/reply-blocklist global status|block|unblock QQ号`: global admins only, read back after the write. */
export async function blocklistCommand(sql: SqlDb, policy: RefusalPolicy, groupId: number, role: GroupRole, text: string, now: number): Promise<string | undefined> {
  if (role !== "admin") return undefined;
  const command = parseManualReplyCommand(text);
  if (!command) return MANUAL_REPLY_UNCONFIRMED + MANUAL_REPLY_HELP;
  try {
    const before = (await rows(sql, groupId, command.userId)).global?.blocked === 1;
    const blocked = command.action === "status" ? before : command.action === "block";
    if (blocked !== before) await sql.prepare(UPSERT).bind("global", command.userId, 0, blocked ? 1 : 0, new Date(now).toISOString()).run();
    const after = await rows(sql, groupId, command.userId);
    if ((after.global?.blocked === 1) !== blocked) throw new Error("readback");
    const layer = refusalLayerText(policy.groups.includes(groupId), after.group?.blocked === 1);
    return manualReplyReceipt({ changed: blocked !== before, blocked }, layer);
  } catch {
    return MANUAL_REPLY_UNCONFIRMED + MANUAL_REPLY_HELP;
  }
}
