// One-way D1 table-count ratchet (#993, #1773).
// Counts tables left behind after applying gateway/migrations/*.sql in file-name order:
// every CREATE TABLE / CREATE VIRTUAL TABLE, minus later DROP TABLEs, tracking RENAME TO.

const CREATE = /\bCREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?(\w+)/gi;
const DROP = /\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?["`]?(\w+)/gi;
const RENAME = /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?["`]?(\w+)["`]?\s+RENAME\s+TO\s+["`]?(\w+)/gi;

// One-way D1 table-count ratchet (#1773). Lower this cap alongside every DROP migration;
// do not raise it without explicit maintainer approval (consolidate into kv_state,
// job_leases, rate_counters, or an existing domain table instead).
export const MAX_MIGRATED_TABLES = 94;

/** Tables left after applying the migrations in file-name order. `migrations` is [{ name, sql }]. */
export function migratedTables(migrations) {
  const tables = new Set();
  for (const { sql } of [...migrations].sort((a, b) => a.name.localeCompare(b.name))) {
    const text = sql.replace(/--[^\n]*/g, '');
    const events = [
      ...[...text.matchAll(CREATE)].map(m => ({ at: m.index, op: 'add', name: m[1] })),
      ...[...text.matchAll(DROP)].map(m => ({ at: m.index, op: 'drop', name: m[1] })),
      // A CHECK widen rebuilds the table (0043). RENAME TO is the name that remains.
      ...[...text.matchAll(RENAME)].map(m => ({ at: m.index, op: 'rename', name: m[1], to: m[2] })),
    ].sort((a, b) => a.at - b.at);
    for (const e of events) {
      if (e.op === 'add') tables.add(e.name);
      else if (e.op === 'drop') tables.delete(e.name);
      else if (tables.delete(e.name)) tables.add(e.to);
    }
  }
  return tables;
}

export function registryProblems({ migrations, maxTables = MAX_MIGRATED_TABLES }) {
  const problems = [];
  const tables = migratedTables(migrations);
  if (tables.size > maxTables) {
    problems.push(
      `gateway/migrations: D1 table count ${tables.size} exceeds MAX_MIGRATED_TABLES (${maxTables}); consolidate into kv_state/job_leases/rate_counters or an existing domain table, or update MAX_MIGRATED_TABLES in scripts/ci/d1-table-registry.mjs only with maintainer approval`,
    );
  }
  return problems;
}
