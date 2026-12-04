// #1579: is the deployed code ahead of the D1 schema? Workers Builds deploys main to staging automatically, but migrations
// stay manual. On 2026-11-02 three
// The scheduled run compares the bundled list with d1_migrations and logs `d1_migrations_behind`;
// /api/version reports the count. Read-only: nothing is applied here.
import { MIGRATIONS } from "../lib/migrations.js";

const TTL_MS = 10 * 60 * 1000;
let cached = null;

/**
 * missingMigrations(env) → { expected, missing: string[] } | null.
 * null when there is no database or no d1_migrations table (local fakes, a database never migrated by wrangler):
 * unknown is not reported as behind. Cached per isolate for ten minutes, so /api/version does not read D1 each time.
 */
export async function missingMigrations(env, { now = Date.now(), fresh = false } = {}) {
  if (!env?.DB) return null;
  if (!fresh && cached && cached.db === env.DB && now - cached.at < TTL_MS) return cached.value;
  let value;
  try {
    const { results } = await env.DB.prepare("SELECT name FROM d1_migrations").all();
    const applied = new Set(results.map((row) => row.name));
    value = { expected: MIGRATIONS.length, missing: MIGRATIONS.filter((name) => !applied.has(name)) };
  } catch (error) {
    if (!/no such table/i.test(String(error?.message ?? error))) console.error({ event: "d1_migrations_check_failed", reason: String(error?.name || "Error") });
    value = null;
  }
  cached = { at: now, db: env.DB, value };
  return value;
}

/** The scheduled check: one log line while the schema is behind, so the alert fires until the migrations are applied. */
export async function checkMigrations(env, options) {
  const state = await missingMigrations(env, { ...options, fresh: true });
  if (state?.missing.length) console.error({ event: "d1_migrations_behind", count: state.missing.length, missing: state.missing.slice(0, 10) });
  return state;
}
