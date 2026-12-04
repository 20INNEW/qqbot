import crypto from 'node:crypto';
import type { AccountDb } from './account-db.js';
import { incrementCounterStmt, purgeWindowBeforeStmt } from '../db/rate-counters.js';

/**
 * Email login with one-time codes (#212). All storage goes through the D1-shaped `store.sql` (#324),
 * which has no interactive transactions: every "check, then spend" is one conditional statement
 * (`UPDATE … WHERE used=0 AND attempts < max …`) whose affected rows decide, so two concurrent
 * requests can never both use one code. The send counters are read, then incremented in one batch;
 * under concurrency they may let one or two extra sends through, never fewer.
 * Responses never depend on whether an account exists for the email.
 */
export interface LoginLimits {
  codeTtlMs: number; cooldownMs: number; maxAttempts: number;
  perEmailDaily: number; perIpDaily: number; globalDaily: number;
  sessionTtlMs: number; slideAfterMs: number;
}
export const DEFAULT_LIMITS: LoginLimits = {
  codeTtlMs: 10 * 60_000, cooldownMs: 60_000, maxAttempts: 5,
  perEmailDaily: 10, perIpDaily: 30, globalDaily: 300,
  sessionTtlMs: 30 * 24 * 3600_000, slideAfterMs: 24 * 3600_000,
};
export const LOGIN_COUNTER_RETENTION_DAYS = 2;
/** Sends one login code, with the one-time link when a public site is configured. Resolves true when accepted. */
export type SendCode = (to: string, code: string, link?: string) => Promise<boolean>;

export type StartResult = { status: 'sent' } | { status: 'invalid_email' } | { status: 'unavailable' } | { status: 'limited'; retryAfterSec: number } | { status: 'send_failed' };
/** Analytics reasons for a code that did not log in (#477). A link failure stays a plain `invalid`:
 * it has no agreed reason, and the value is never an address. */
export const CODE_FAIL_REASONS = ['code_wrong', 'code_expired'] as const;
export type CodeFailReason = (typeof CODE_FAIL_REASONS)[number];
export type VerifyResult = { status: 'ok'; token: string; userId: string; created: boolean } | { status: 'invalid'; reason?: CodeFailReason };
export interface UserSession { userId: string; email: string; expiresAt: string }

const EMAIL = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[a-z]{2,}$/;
/** Trim and lowercase only; `+tag` addresses stay distinct. */
export function normalizeEmail(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const email = raw.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : undefined;
}
/** `r***@example.org`: enough for the owner to recognise, not enough to collect. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const iso = (ms: number) => new Date(ms).toISOString();
const day = (ms: number) => iso(ms).slice(0, 10);
const COUNT = '(SELECT count FROM rate_counters WHERE namespace=? AND subject=? AND window=?)';
const LOGIN_RETENTION_MS = 3 * 24 * 3600_000;

export class LoginService {
  constructor(
    readonly store: AccountDb,
    private readonly secret: string,
    /** Looked up per request, so a provider configured later takes effect without a restart. */
    private readonly sender: () => SendCode | undefined,
    private readonly limits: LoginLimits = DEFAULT_LIMITS,
    private readonly now: () => number = Date.now,
    private readonly randomCode: () => string = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'),
    /** #260: the login page URL for a link token; undefined means the email carries the code only. */
    private readonly linkFor: (token: string) => string | undefined = () => undefined,
  ) {
    if (secret.length < 32) throw new Error('account secret too short');
  }
  private hmac(purpose: string, value: string) { return crypto.createHmac('sha256', this.secret).update(`${purpose}\0${value}`).digest('hex'); }
  /** Keyed hash for counters outside login (#270), in its own namespace: never stores the raw value. */
  keyedHash(purpose: string, value: string) { return this.hmac(`ext:${purpose}`, value); }

  async start(rawEmail: unknown, ip: string): Promise<StartResult> {
    const email = normalizeEmail(rawEmail);
    if (!email) return { status: 'invalid_email' };
    const send = this.sender();
    if (!send) return { status: 'unavailable' };
    const now = this.now(), today = day(now), sql = this.store.sql, l = this.limits;
    const code = this.randomCode(), codeHash = this.hmac('code', `${email}\0${code}`);
    const linkToken = crypto.randomBytes(32).toString('base64url'), link = this.linkFor(linkToken);
    const counters: [string, string, number][] = [['login:email', this.hmac('email', email), l.perEmailDaily], ['login:ip', this.hmac('ip', ip), l.perIpDaily], ['login:global', '-', l.globalDaily]];
    // The cooldown and all three counters in one read: one round trip when the store is remote.
    const seen = await sql.prepare(`SELECT (SELECT created_at FROM email_codes WHERE email=? AND expires_at >= ?) AS prev, ${COUNT} AS c0, ${COUNT} AS c1, ${COUNT} AS c2`)
      .bind(email, iso(now - 24 * 3600_000), ...counters.flatMap(([ns, key]) => [ns, key, today]))
      .first<{ prev: string | null; c0: number | null; c1: number | null; c2: number | null }>();
    const since = seen?.prev ? now - Date.parse(seen.prev) : Infinity;
    if (since < l.cooldownMs) return { status: 'limited', retryAfterSec: Math.ceil((l.cooldownMs - since) / 1000) };
    const used = [seen?.c0, seen?.c1, seen?.c2];
    if (counters.some(([, , cap], i) => (used[i] ?? 0) >= cap)) return { status: 'limited', retryAfterSec: Math.ceil((Date.parse(`${today}T00:00:00Z`) + 24 * 3600_000 - now) / 1000) };
    const cutoffDay = day(now - LOGIN_COUNTER_RETENTION_DAYS * 24 * 3600_000);
    const expiresAt = now + LOGIN_RETENTION_MS;
    await sql.batch([
      sql.prepare('DELETE FROM email_codes WHERE expires_at < ?').bind(iso(now - 24 * 3600_000)),
      ...counters.map(([namespace]) => purgeWindowBeforeStmt(sql, namespace, cutoffDay)),
      ...counters.map(([namespace, subject]) => incrementCounterStmt(sql, { namespace, subject, window: today, expiresAt })),
      // Code and link share one row: using either consumes both, and they expire together.
      sql.prepare('INSERT INTO email_codes(email,code_hash,created_at,expires_at,attempts,used,link_hash) VALUES (?,?,?,?,0,0,?) ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash, created_at=excluded.created_at, expires_at=excluded.expires_at, attempts=0, used=0, link_hash=excluded.link_hash')
        .bind(email, codeHash, iso(now), iso(now + l.codeTtlMs), link ? sha256(linkToken) : null),
    ]);
    let sent = false;
    try { sent = await send(email, code, link); } catch { sent = false; }
    // A code that never left must not be guessable; counters stay so failures cannot be retried in a loop.
    if (!sent) await sql.prepare('DELETE FROM email_codes WHERE email=? AND code_hash=?').bind(email, codeHash).run();
    return sent ? { status: 'sent' } : { status: 'send_failed' };
  }

  /** Wrong, used, locked or missing codes are `code_wrong`. Only an unused code past its expiry is `code_expired`. */
  private async codeFailure(email: string, now: number): Promise<VerifyResult> {
    const row = await this.store.sql.prepare('SELECT expires_at, used FROM email_codes WHERE email=?')
      .bind(email).first<{ expires_at: string; used: number }>();
    if (row && Number(row.used) === 0 && Date.parse(row.expires_at) <= now) return { status: 'invalid', reason: 'code_expired' };
    return { status: 'invalid', reason: 'code_wrong' };
  }

  async verify(rawEmail: unknown, rawCode: unknown): Promise<VerifyResult> {
    const email = normalizeEmail(rawEmail);
    if (!email || typeof rawCode !== 'string' || !/^\d{6}$/.test(rawCode.trim())) return { status: 'invalid', reason: 'code_wrong' };
    const code = rawCode.trim(), now = this.now(), sql = this.store.sql;
    // Every try spends one attempt first, atomically, so concurrent guesses cannot exceed the limit.
    const row = await sql.prepare('UPDATE email_codes SET attempts=attempts+1 WHERE email=? AND used=0 AND expires_at > ? AND attempts < ? RETURNING code_hash')
      .bind(email, iso(now), this.limits.maxAttempts).first<{ code_hash: string }>();
    if (!row) return this.codeFailure(email, now);
    const expected = Buffer.from(row.code_hash, 'hex'), given = Buffer.from(this.hmac('code', `${email}\0${code}`), 'hex');
    if (!crypto.timingSafeEqual(expected, given)) return { status: 'invalid', reason: 'code_wrong' };
    // Spend it: only the request that flips used from 0 to 1 logs in.
    const spent = await sql.prepare('UPDATE email_codes SET used=1 WHERE email=? AND used=0 AND code_hash=?').bind(email, row.code_hash).run();
    if (spent.changes !== 1) return { status: 'invalid', reason: 'code_wrong' };
    const opened = await this.open(email, now);
    return opened.status === 'ok' ? opened : { status: 'invalid', reason: 'code_wrong' };
  }

  /**
   * #260: log in with the one-time link. The login page calls this with POST, so a mail scanner
   * that fetches the link only loads the page and never spends it.
   */
  async verifyLink(rawToken: unknown): Promise<VerifyResult> {
    if (typeof rawToken !== 'string' || !TOKEN.test(rawToken)) return { status: 'invalid' };
    const now = this.now();
    const row = await this.store.sql.prepare('UPDATE email_codes SET used=1 WHERE link_hash=? AND used=0 AND expires_at > ? RETURNING email')
      .bind(sha256(rawToken), iso(now)).first<{ email: string }>();
    if (!row) return { status: 'invalid' };
    const opened = await this.open(row.email, now);
    // A disabled account is still a plain invalid link: login_fail has no reason for this path.
    return opened.status === 'ok' ? opened : { status: 'invalid' };
  }

  /** After the code row was spent (code and link alike): create the account on first use, open a session. */
  private async open(email: string, now: number): Promise<VerifyResult> {
    const sql = this.store.sql;
    const user = await sql.prepare('SELECT id, status FROM users WHERE email=?').bind(email).first<{ id: string; status: string }>();
    if (user && user.status !== 'active') return { status: 'invalid' };
    const token = crypto.randomBytes(32).toString('base64url'), userId = user?.id ?? crypto.randomUUID();
    const session = sql.prepare('INSERT INTO user_sessions VALUES (?,?,?,?,?)').bind(sha256(token), userId, iso(now), iso(now + this.limits.sessionTtlMs), iso(now));
    if (user) await session.run();
    else await sql.batch([sql.prepare("INSERT INTO users (id, email, created_at, status) VALUES (?,?,?,'active')").bind(userId, email, iso(now)), this.store.eventStatement(userId, 'created', iso(now)), session]);
    return { status: 'ok', token, userId, created: !user };
  }

  /** Sliding expiry, refreshed at most once per `slideAfterMs` to keep writes rare. */
  async session(token: string | undefined): Promise<UserSession | undefined> {
    if (!token || !TOKEN.test(token)) return undefined;
    const now = this.now(), sql = this.store.sql, hash = sha256(token);
    const row = await sql.prepare('SELECT s.user_id, s.expires_at, s.last_seen_at, u.email, u.status FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash=?').bind(hash)
      .first<{ user_id: string; expires_at: string; last_seen_at: string; email: string; status: string }>();
    if (!row) return undefined;
    if (Date.parse(row.expires_at) <= now || row.status !== 'active') {
      await sql.prepare('DELETE FROM user_sessions WHERE token_hash=?').bind(hash).run();
      return undefined;
    }
    let expiresAt = row.expires_at;
    if (now - Date.parse(row.last_seen_at) >= this.limits.slideAfterMs) {
      expiresAt = iso(now + this.limits.sessionTtlMs);
      await sql.prepare('UPDATE user_sessions SET last_seen_at=?, expires_at=? WHERE token_hash=?').bind(iso(now), expiresAt, hash).run();
    }
    return { userId: row.user_id, email: row.email, expiresAt };
  }

  async logout(token: string | undefined): Promise<void> {
    if (token && TOKEN.test(token)) await this.store.sql.prepare('DELETE FROM user_sessions WHERE token_hash=?').bind(sha256(token)).run();
  }
  async logoutAll(userId: string): Promise<number> {
    return (await this.store.sql.prepare('DELETE FROM user_sessions WHERE user_id=?').bind(userId).run()).changes;
  }
}
