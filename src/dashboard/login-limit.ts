/**
 * Password-login failures (#105, #335). Counted per source IP and once globally.
 * The per-IP table is capped: the least recently failed address is dropped.
 * The whole table is not cleared, so one burst cannot pardon every other address.
 * The Worker admin login and the origin use this same table.
 */

export const LOGIN_IP_CAP = 10_000;

interface Bucket {
  failures: number;
  blockedUntil: number;
  lastFailure: number;
}

const perIp = new Map<string, Bucket>();
const globalBucket: Bucket = { failures: 0, blockedUntil: 0, lastFailure: 0 };
const IP_FREE_FAILURES = 5;
const GLOBAL_FREE_FAILURES = 30;
const RESET_AFTER_MS = 60 * 60 * 1000;

function blockMs(failures: number, free: number): number {
  const over = failures - free;
  if (over < 0) return 0;
  return Math.min(60 * 60 * 1000, 30_000 * 2 ** over);
}

function touch(b: Bucket, now: number): void {
  if (now - b.lastFailure > RESET_AFTER_MS) {
    b.failures = 0;
    b.blockedUntil = 0;
  }
}

/** Drop the least recently failed addresses until the table is within the cap. */
export function evictLoginBuckets(table: Map<string, Bucket> = perIp, cap = LOGIN_IP_CAP): void {
  while (table.size > cap) {
    let oldestKey: string | undefined;
    let oldest = Infinity;
    for (const [key, bucket] of table) {
      if (bucket.lastFailure < oldest) { oldest = bucket.lastFailure; oldestKey = key; }
    }
    if (oldestKey === undefined) return;
    table.delete(oldestKey);
  }
}

/** Seconds to wait before another attempt. 0 means the attempt may proceed. */
export function loginRetryAfterSec(ip: string, now = Date.now()): number {
  const b = perIp.get(ip);
  if (b) touch(b, now);
  touch(globalBucket, now);
  const until = Math.max(b?.blockedUntil ?? 0, globalBucket.blockedUntil);
  return until > now ? Math.ceil((until - now) / 1000) : 0;
}

export function recordLoginFailure(ip: string, now = Date.now()): void {
  const b = perIp.get(ip) ?? { failures: 0, blockedUntil: 0, lastFailure: 0 };
  touch(b, now);
  b.failures++;
  b.lastFailure = now;
  b.blockedUntil = now + blockMs(b.failures, IP_FREE_FAILURES);
  perIp.set(ip, b);
  evictLoginBuckets(perIp);
  touch(globalBucket, now);
  globalBucket.failures++;
  globalBucket.lastFailure = now;
  globalBucket.blockedUntil = now + blockMs(globalBucket.failures, GLOBAL_FREE_FAILURES);
}

export function recordLoginSuccess(ip: string): void {
  perIp.delete(ip);
}

/** Tests only. */
export function clearLoginLimits(): void {
  perIp.clear();
  globalBucket.failures = 0;
  globalBucket.blockedUntil = 0;
  globalBucket.lastFailure = 0;
}
