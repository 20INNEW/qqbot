import crypto from 'node:crypto';
import type { AccountDb } from './account-db.js';
import type { SqlStatement } from '../db/sql.js';
import { maskEmail } from './login.js';
import { membershipStatements, refreshStaleMembers, staleMembers } from './membership.js';
import { BIND_ALPHABET, BIND_REPLIES, STAGING_BIND_PREFIX, bindPrompt, isBindCode, parseBindMessage, type BindEnvironment } from './bind-code.js';

/**
 * QQ binding (#213, #259). The web issues a one-time code; the member sends it (bare or as "绑定 <码>") to the bot
 * by private message; the bot checks group membership and asks the member to confirm the target
 * account; "确认" completes it.
 *
 * Why the QQ-side confirmation matters: web chat and QQ private chat share memory (#215), so a
 * wrong binding could expose someone's private conversation. The code proves the web side, the
 * private message proves the QQ side, and the masked email lets the member see what they bind.
 *
 * Binding messages are handled before `admit`: they never reach the model, memory or session log.
 *
 * Storage is the D1-shaped `store.sql` (#324): no interactive transactions. A confirmation is claimed
 * by deleting its row (only one "确认" can win), and the unique indexes on live bindings keep one
 * binding per account and per QQ id even when two requests race.
 */
export const CODE_TTL_MS = 10 * 60_000;
export const CONFIRM_TTL_MS = 5 * 60_000;
// The code format and the reply texts are shared with the routing DO and the host relay (#852): src/accounts/bind-code.js.
export { STAGING_BIND_PREFIX, type BindEnvironment };

export type IsMember = (qqId: number) => Promise<boolean>;
/**
 * More writes for an unbind (#1303: revoke the account's MCP keys). They run in the unbind's batch, before the binding
 * row changes, so each can require "still bound" and nothing happens when there is no binding. Only the Worker passes
 * one: the MCP tables live in its D1, not in the origin's local store. List the writes in migration order, oldest table
 * first: when a table is missing, unbind drops writes from the end until the rest succeeds.
 */
export type OnUnbind = (userId: string, at: string) => SqlStatement[];
export const BINDING_EVENTS = ['bound', 'unbound', 'membership_lost'] as const;
export type BindingEventType = typeof BINDING_EVENTS[number];
const iso = (ms: number) => new Date(ms).toISOString();

export class BindingService {
  constructor(private readonly store: AccountDb, private readonly secret: string, private readonly isMember: IsMember, private readonly now: () => number = Date.now, private readonly env: BindEnvironment = 'production', private readonly onUnbind: OnUnbind = () => []) {
    if (secret.length < 32) throw new Error('account secret too short');
  }
  private hash(code: string) { return crypto.createHmac('sha256', this.secret).update(`bind\0${code}`).digest('hex'); }
  private get sql() { return this.store.sql; }

  async binding(userId: string): Promise<{ qqId: number; boundAt: string } | undefined> {
    const row = await this.sql.prepare("SELECT qq_id, bound_at FROM qq_bindings WHERE user_id=? AND status='bound'").bind(userId).first<{ qq_id: number; bound_at: string }>();
    return row ? { qqId: row.qq_id, boundAt: row.bound_at } : undefined;
  }

  /** Web side: a fresh code replaces any unused one for this account. */
  async start(userId: string): Promise<{ status: 'ok'; code: string; expiresAt: string } | { status: 'already_bound' }> {
    if (await this.binding(userId)) return { status: 'already_bound' };
    const now = this.now();
    let body: string;
    do body = Array.from(crypto.randomBytes(8), b => BIND_ALPHABET[b % BIND_ALPHABET.length]).join(''); while (!isBindCode(body));
    const code = this.env === 'staging' ? `${STAGING_BIND_PREFIX}${body}` : body;
    await this.sql.batch([
      this.sql.prepare('DELETE FROM binding_codes WHERE user_id=? OR expires_at < ?').bind(userId, iso(now - 24 * 3600_000)),
      this.sql.prepare('INSERT INTO binding_codes(code_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)').bind(this.hash(code), userId, iso(now), iso(now + CODE_TTL_MS)),
    ]);
    return { status: 'ok', code, expiresAt: iso(now + CODE_TTL_MS) };
  }

  /** Web side (#290): 夹夹 took this account's live code from QQ and waits for "确认". A wrong code gets
   * no reply at all (#284), so the bind page uses this to tell "received" from "nothing arrived". */
  async awaitingConfirm(userId: string): Promise<boolean> {
    const now = iso(this.now());
    return !!await this.sql.prepare('SELECT 1 FROM binding_codes WHERE user_id=? AND used=0 AND pending_qq_id IS NOT NULL AND confirm_expires_at > ? AND expires_at > ?').bind(userId, now, now).first();
  }

  /** Web side: unbinding takes effect at once; the next request is served as an email user. */
  async unbind(userId: string): Promise<boolean> {
    const now = iso(this.now());
    // The event and the onUnbind writes happen only while a live binding exists, in the same batch as the change.
    const event = () => this.sql.prepare("INSERT INTO account_events(user_id,type,at) SELECT ?, 'unbound', ? WHERE EXISTS (SELECT 1 FROM qq_bindings WHERE user_id=? AND status='bound')").bind(userId, now, userId);
    const change = () => this.sql.prepare("UPDATE qq_bindings SET status='unbound', unbound_at=? WHERE user_id=? AND status='bound'").bind(now, userId);
    // A table a hook write needs may not be migrated here yet; the batch then rolls back as a whole. Nothing of that kind
    // can exist, so retry without the last hook write, then the one before. Hooks list their writes oldest table first.
    for (let extra = this.onUnbind(userId, now); ; extra = extra.slice(0, -1)) {
      try {
        const results = await this.sql.batch([event(), ...extra, change()]);
        return results[results.length - 1].changes === 1;
      } catch (e: any) {
        if (!extra.length || !/no such table/i.test(String(e?.message ?? e))) throw e;
      }
    }
  }

  private live(code: string, now: number) {
    return this.sql.prepare('SELECT b.code_hash, b.user_id, u.email FROM binding_codes b JOIN users u ON u.id = b.user_id WHERE b.code_hash=? AND b.used=0 AND b.expires_at > ?')
      .bind(this.hash(code), iso(now)).first<{ code_hash: string; user_id: string; email: string }>();
  }

  /**
   * Should this message be handled as this instance's binding? A code (bare or "绑定 <码>") only
   * when it is live here, and "确认" only while this instance has a pending claim. Whether a
   * bind-shaped message may continue into ordinary chat is decided by the caller (#368).
   */
  async intercepts(qqId: number, text: string): Promise<boolean> {
    const parsed = BindingService.parse(text);
    if (!parsed || !Number.isSafeInteger(qqId) || qqId <= 0) return false;
    if (parsed.kind === 'bind') return !!await this.live(parsed.code, this.now());
    return !!await this.sql.prepare('SELECT 1 FROM binding_codes WHERE pending_qq_id=?').bind(qqId).first();
  }

  static parse(text: string): { kind: 'bind'; code: string; source: BindEnvironment } | { kind: 'confirm' } | null {
    return parseBindMessage(text);
  }

  /**
   * QQ side. Returns the reply text, or null when the message is not a binding message (or a
   * "确认" with nothing pending, which is then left to normal handling).
   */
  async handleMessage(qqId: number, text: string): Promise<string | null> {
    const parsed = BindingService.parse(text);
    if (!parsed || !Number.isSafeInteger(qqId) || qqId <= 0) return null;
    const now = this.now();
    if (parsed.kind === 'confirm') return this.confirm(qqId, now);
    const row = await this.live(parsed.code, now);
    // Only reached when the code expired or was used between `intercepts` and here.
    if (!row) return BIND_REPLIES.expired;
    if (await this.sql.prepare("SELECT 1 FROM qq_bindings WHERE qq_id=? AND status='bound'").bind(qqId).first()) return BIND_REPLIES.qqTaken;
    let member = false;
    try { member = await this.isMember(qqId); } catch { return BIND_REPLIES.lookupFailed; }
    await this.setMembership(qqId, member, now);
    if (!member) return BIND_REPLIES.notMember;
    // The latest claim wins: one pending confirmation per code and per QQ id.
    await this.sql.batch([
      this.sql.prepare('UPDATE binding_codes SET pending_qq_id=NULL, confirm_expires_at=NULL WHERE pending_qq_id=?').bind(qqId),
      this.sql.prepare('UPDATE binding_codes SET pending_qq_id=?, confirm_expires_at=? WHERE code_hash=? AND used=0').bind(qqId, iso(now + CONFIRM_TTL_MS), row.code_hash),
    ]);
    return bindPrompt(maskEmail(row.email));
  }

  private async confirm(qqId: number, now: number): Promise<string | null> {
    // Claim the confirmation atomically by clearing pending_qq_id: of two concurrent "确认", only one gets the row.
    // Leave confirm_expires_at in place for RETURNING (SQLite RETURNING emits post-UPDATE values).
    const pending = await this.sql.prepare(
      'UPDATE binding_codes SET pending_qq_id=NULL WHERE pending_qq_id=? RETURNING code_hash, user_id, used, confirm_expires_at',
    ).bind(qqId).first<{ code_hash: string; user_id: string; used: number; confirm_expires_at: string | null }>();
    if (!pending) return null;
    if (pending.used || !pending.confirm_expires_at || Date.parse(pending.confirm_expires_at) <= now) return BIND_REPLIES.confirmTimeout;
    // Both sides may have changed since the code was claimed: check again; the unique indexes catch a race.
    // Two indexed lookups rather than one OR, which would scan every live binding (#324: D1 bills rows scanned).
    if ((await this.sql.prepare("SELECT EXISTS (SELECT 1 FROM qq_bindings WHERE qq_id=? AND status='bound') OR EXISTS (SELECT 1 FROM qq_bindings WHERE user_id=? AND status='bound') AS taken")
      .bind(qqId, pending.user_id).first<{ taken: number }>())?.taken) return BIND_REPLIES.already;
    const at = iso(now);
    try {
      await this.sql.batch([
        this.sql.prepare('UPDATE binding_codes SET used=1, confirm_expires_at=NULL WHERE code_hash=?').bind(pending.code_hash),
        this.sql.prepare("INSERT INTO qq_bindings(user_id,qq_id,status,bound_at) VALUES (?,?,'bound',?)").bind(pending.user_id, qqId, at),
        this.store.eventStatement(pending.user_id, 'bound', at),
      ]);
    } catch (e: any) {
      if (/UNIQUE/i.test(String(e?.message))) return BIND_REPLIES.already;
      throw e;
    }
    return BIND_REPLIES.bound;
  }

  // ── Membership ──
  async setMembership(qqId: number, inGroup: boolean, now = this.now()): Promise<void> {
    // Losing membership is recorded for the bound account (#334: one copy shared with the scheduler Worker).
    await this.sql.batch(membershipStatements(this.sql, qqId, inGroup, now));
  }
  /** `group_decrease` for a bound member: downgrade immediately, no lookup needed. */
  memberLeft(qqId: number): Promise<void> { return this.setMembership(qqId, false); }
  /** The last recorded membership answer and when it was checked (#225); undefined when never checked. */
  async membership(qqId: number): Promise<{ inGroup: boolean; checkedAt: string } | undefined> {
    const row = await this.sql.prepare('SELECT in_group, checked_at FROM group_membership WHERE qq_id=?').bind(qqId).first<{ in_group: number; checked_at: string }>();
    return row ? { inGroup: row.in_group === 1, checkedAt: row.checked_at } : undefined;
  }
  /**
   * The account's binding history (#225), newest first: bound, unbound and "no longer in the group"
   * events. Events never hold a QQ id, so none can be returned.
   */
  async history(userId: string, limit = 50): Promise<{ type: BindingEventType; at: string }[]> {
    const rows = await this.sql.prepare(`SELECT type, at FROM account_events WHERE user_id=? AND type IN (${BINDING_EVENTS.map(() => '?').join(',')}) ORDER BY at DESC, seq DESC LIMIT ?`)
      .bind(userId, ...BINDING_EVENTS, limit).all<{ type: BindingEventType; at: string }>();
    return rows.map(r => ({ type: r.type, at: r.at }));
  }
  /** For the viewer (#214): only a recorded, positive membership counts. */
  inGroup = async (qqId: number): Promise<boolean> => (await this.membership(qqId))?.inGroup === true;
  /**
   * Bound QQ ids whose membership was last checked more than `maxAgeMs` ago, oldest first (#324). Reads
   * along group_membership_checked and stops at `limit`.
   */
  staleMembers(maxAgeMs: number, limit: number): Promise<number[]> {
    return staleMembers(this.sql, this.now(), maxAgeMs, limit);
  }
  /**
   * Refreshes up to `limit` stale memberships, one lookup at a time (#324): with logins at the edge,
   * nobody re-checks at login any more. A failed lookup keeps the old record; returns how many were listed.
   * The loop is shared with the staging scheduler Worker (#334, src/accounts/membership.js).
   */
  async refreshStale(maxAgeMs: number, limit: number, pause: () => Promise<void> = async () => {}): Promise<number> {
    return (await refreshStaleMembers({ sql: this.sql, isMember: this.isMember, now: this.now, maxAgeMs, limit, pause })).listed;
  }
  /** Re-check on login: refreshes the record when the last check is older than `maxAgeMs`. */
  async refreshMembership(qqId: number, maxAgeMs = 3600_000): Promise<boolean> {
    const row = await this.membership(qqId);
    if (row && this.now() - Date.parse(row.checkedAt) < maxAgeMs) return row.inGroup;
    try { const member = await this.isMember(qqId); await this.setMembership(qqId, member); return member; }
    catch { return row?.inGroup === true; }
  }
}
