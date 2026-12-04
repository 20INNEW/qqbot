// Isolate-memory cache for values derived from the whole D1 projection (#335).
// The key is projection_revisions.n (per domain in 0092), bumped explicitly in the writer's batch().
// Do not cache a response body here: presentation depends on the viewer.

export const PROJECTION_DOMAINS = ["messages", "entries", "topics", "reports", "meta"];
export const BUMP_PROJECTION_REVISION_SQL =
  "INSERT INTO projection_revisions(domain, n, updated_at) VALUES (?, 1, ?) ON CONFLICT(domain) DO UPDATE SET n = n + 1, updated_at = excluded.updated_at";

/** Explicit 1-statement domain revision bump for Worker runBatch(env.DB, [...stmts, bumpProjectionRevisionStmt(domain)]). */
export function bumpProjectionRevisionStmt(domain, now = new Date().toISOString()) {
  return { sql: BUMP_PROJECTION_REVISION_SQL, params: [domain, now] };
}

/** Prepared 1-statement bump for SqlDb.batch([...stmts, bumpProjectionRevision(sql, domain)]). */
export function bumpProjectionRevision(sql, domain, now = new Date().toISOString()) {
  return sql.prepare(BUMP_PROJECTION_REVISION_SQL).bind(domain, now);
}

/** Without the revision table (0014/0092 not applied) a value lives this long. */
export const NO_REVISION_TTL_MS = 15_000;
/** Even with a revision, rebuild at least this often, in case a writer bypassed revision bumps. */
export const MAX_AGE_MS = 5 * 60_000;

/**
 * How long a caller waits for an in-flight load. A load started by a request that was then canceled
 * never settles, and Workers cannot finish it from another request (#1319).
 */
export const LOAD_TIMEOUT_MS = 10_000;

// Per database wrapper (sqlOf returns one per binding), then per name.
let slots = new WeakMap();

function slotsOf(sql) {
  let named = slots.get(sql);
  if (!named) {
    named = new Map();
    slots.set(sql, named);
  }
  return named;
}

/**
 * The current revision as a string, or undefined when the table is missing or empty.
 * Reads `projection_revisions` by primary key (`domain` string or list of domains) in one indexed statement.
 */
export async function projectionRevision(sql, domain = PROJECTION_DOMAINS) {
  try {
    if (typeof domain === "string") {
      const row = await sql.prepare("SELECT n FROM projection_revisions WHERE domain = ?").bind(domain).first();
      if (row && row.n != null) return String(row.n);
    } else if (Array.isArray(domain) && domain.length > 0) {
      const marks = domain.map(() => "?").join(", ");
      const row = await sql.prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(n), 0) AS n FROM projection_revisions WHERE domain IN (${marks})`).bind(...domain).first();
      if (row && row.n != null && row.c !== 0) return String(row.n);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function fresh(slot, revision, now) {
  return !!slot && slot.revision === revision && now - slot.at < (revision === undefined ? NO_REVISION_TTL_MS : MAX_AGE_MS);
}

/** The value cached under `name` for this revision, or undefined. Never builds. */
export function peek(sql, name, revision, now = Date.now()) {
  const slot = slotsOf(sql).get(name);
  return fresh(slot, revision, now) ? slot.value : undefined;
}

/**
 * Like peek(), but only a load that has already finished. A pending promise is not returned, since
 * waiting on it from inside another slot's build nests the wait: that promise may belong to a canceled
 * request and never settle (#1319). For code running inside a build; the caller reads D1 itself on undefined.
 */
export function peekSettled(sql, name, revision, now = Date.now()) {
  const slot = slotsOf(sql).get(name);
  return fresh(slot, revision, now) && slot.settled ? slot.value : undefined;
}

/** First of the two to fulfil; rejects only when both reject. */
function firstOk(a, b) {
  return new Promise((resolve, reject) => {
    let failures = 0;
    const fail = (e) => { if (++failures === 2) reject(e); };
    a.then(resolve, fail);
    b.then(resolve, fail);
  });
}

/**
 * Resolves with `slot.value`. After LOAD_TIMEOUT_MS the slot is not given up on: one more build starts,
 * and the slot's value is whichever of the old and the new load comes back first. A slow build still
 * answers its waiters; a canceled one is covered by the rebuild. Waiting never ends in an error of its own.
 */
function waitFor(named, name, slot, build, now) {
  if (slot.settled) return slot.value;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        resolve(waitFor(named, name, rebuild(named, name, slot, build, now), build, now));
      } catch (e) { reject(e); }
    }, LOAD_TIMEOUT_MS);
    slot.value.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

function track(named, name, slot) {
  slot.value.then(() => { slot.settled = true; }, () => { slot.settled = true; if (named.get(name) === slot) named.delete(name); });
}

/** The slot that replaces `slot`, built once however many callers time out. It also settles with `slot`. */
function rebuild(named, name, slot, build, now) {
  if (slot.next) return slot.next;
  const next = { revision: slot.revision, at: now, value: firstOk(Promise.resolve().then(build), slot.value), settled: false };
  slot.next = next;
  if (named.get(name) === slot) named.set(name, next);
  track(named, name, next);
  return next;
}

/**
 * The value cached under `name` for this revision, or a fresh `build()`. Concurrent callers in one
 * isolate share one build. A failed build is not kept. A build still pending after LOAD_TIMEOUT_MS
 * gets a second, parallel build and the first to finish answers every waiter, since the original may
 * belong to a canceled request and never settle (#1319).
 * A build must not call `cached()` itself: an inner slot that hangs would hang the outer one too.
 */
export function cached(sql, name, revision, build, now = Date.now()) {
  const named = slotsOf(sql);
  let slot = named.get(name);
  if (!fresh(slot, revision, now)) {
    slot = { revision, at: now, value: Promise.resolve().then(build), settled: false };
    named.set(name, slot);
    track(named, name, slot);
  }
  return waitFor(named, name, slot, build, now);
}

/** Tests only: a fresh isolate. */
export function clearProjectionCache() {
  slots = new WeakMap();
}
