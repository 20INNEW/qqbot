// #1579: the Worker notices when the deployed code is ahead of the D1 schema. Synthetic databases only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker/index.js";
import { MIGRATIONS } from "../lib/migrations.js";
import { checkMigrations, missingMigrations } from "../worker/migrations-check.js";
import { migrationFiles, migrationListSource } from "../scripts/sync-migration-list.mjs";

/** A D1 stand-in that answers the d1_migrations read and tolerates #1769's scheduled TTL purge statements. `applied: null` behaves like a database without the table. */
function db(applied) {
  return {
    prepare(sql) {
      if (/^DELETE FROM (?:user_sessions|github_repo_cache)\b/.test(sql)) {
        return { bind: () => ({ run: async () => ({ meta: { changes: 0 } }) }) };
      }
      assert.equal(sql, "SELECT name FROM d1_migrations");
      return { all: async () => { if (applied === null) throw new Error("D1_ERROR: no such table: d1_migrations: SQLITE_ERROR"); return { results: applied.map((name) => ({ name })) }; } };
    },
  };
}

function captureErrors(t) {
  const lines = [];
  t.mock.method(console, "error", (line) => { lines.push(line); });
  return lines;
}

test("lib/migrations.js lists exactly the files in migrations/ (run node scripts/sync-migration-list.mjs)", () => {
  assert.deepEqual([...MIGRATIONS], migrationFiles());
  assert.equal(readFileSync(new URL("../lib/migrations.js", import.meta.url), "utf8"), migrationListSource(migrationFiles()));
});

test("a schema that is behind lists the missing migrations; one that is current lists none", async () => {
  const last = MIGRATIONS.at(-1);
  const behind = await missingMigrations({ DB: db(MIGRATIONS.slice(0, -3)) }, { fresh: true });
  assert.deepEqual(behind, { expected: MIGRATIONS.length, missing: MIGRATIONS.slice(-3) });
  // Extra rows (a renumbered migration applied under its old name) are not a problem; only repo files missing from D1 are.
  const current = await missingMigrations({ DB: db([...MIGRATIONS, "0072_old_name.sql"]) }, { fresh: true });
  assert.deepEqual(current, { expected: MIGRATIONS.length, missing: [] });
  assert.ok(last);
});

test("no database or no d1_migrations table is unknown, not behind, and not an error line", async (t) => {
  const errors = captureErrors(t);
  assert.equal(await missingMigrations({}, { fresh: true }), null);
  assert.equal(await missingMigrations({ DB: db(null) }, { fresh: true }), null);
  assert.deepEqual(errors, []);
});

test("the scheduled run logs d1_migrations_behind while migrations are missing, and nothing once they are applied", async (t) => {
  const errors = captureErrors(t);
  await worker.scheduled({ cron: "*/10 * * * *" }, { DB: db(MIGRATIONS.slice(0, -2)) }, { waitUntil() {} });
  const behind = errors.filter((line) => line?.event === "d1_migrations_behind");
  assert.equal(behind.length, 1);
  assert.equal(behind[0].count, 2);
  assert.deepEqual(behind[0].missing, MIGRATIONS.slice(-2));
  errors.length = 0;
  await worker.scheduled({ cron: "*/10 * * * *" }, { DB: db([...MIGRATIONS]) }, { waitUntil() {} });
  assert.deepEqual(errors.filter((line) => line?.event === "d1_migrations_behind"), []);
});

test("/api/version says how many migrations are missing when it has a database, and only the count", async () => {
  const get = (env) => worker.fetch(new Request("https://qq.example/api/version"), env, { waitUntil() {} });
  await checkMigrations({ DB: db(MIGRATIONS.slice(0, -1)) });
  const body = await (await get({ DB: db(MIGRATIONS.slice(0, -1)) })).json();
  assert.deepEqual(body.migrations, { expected: MIGRATIONS.length, missing: 1 });
  assert.ok(!JSON.stringify(body).includes(".sql"), "no migration names in a public answer");
  // Without a database the answer keeps its old shape.
  assert.equal("migrations" in (await (await get({})).json()), false);
});
