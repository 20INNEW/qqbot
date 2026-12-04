import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { nodeSql, type SqlDb } from "../src/db/sql.js";
import { fakeD1 } from "./fake-d1.js";
import { applyDreamRun, listDreamPersonaVersions, readDreamPersona, readDreamRunPersonas } from "../src/dream/store.js";
import { runDreamCycle } from "../src/dream/engine.js";
import { handleDreamRun } from "../src/group-agent/dream-job.js";

const OWNER = 10001;
const GROUP = 20002;
const NOW = Date.parse("2026-11-14T19:35:00.000Z");
const MIGRATIONS = "gateway/migrations";
const VERSIONS_MIGRATION = "0102_dream_persona_versions.sql";

function migratedDb(upTo?: string): { raw: DatabaseSync; sql: SqlDb } {
  const raw = new DatabaseSync(":memory:");
  for (const f of fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    if (upTo && f >= upTo) break;
    raw.exec(fs.readFileSync(path.join(MIGRATIONS, f), "utf8"));
  }
  return { raw, sql: nodeSql(raw) };
}

const persona = (tag: string) => ({ mindset: `${tag}思维`, focus: `${tag}重心`, voiceSamples: `${tag}样本` });
const base = { day: "2026-11-13", episodes: 1, inputChars: 10, takes: [], consolidatedCorrectionIds: [], summary: "s" } as const;

async function post(raw: DatabaseSync, body: unknown): Promise<{ status: number; json: any }> {
  const res = await handleDreamRun(new Request("https://group-jobs/dream/run", { method: "POST", body: JSON.stringify(body) }), { DB: fakeD1(raw) });
  return { status: res.status, json: await res.json() };
}

test("dream persona versions: every change is appended with run, cycle, day range and model; readers see the latest", async () => {
  const { raw, sql } = migratedDb();
  await sql.prepare("INSERT INTO kv_state(namespace, key, value, updated_at) VALUES ('group_prompt', 'policy', ?, '2026-11-14T00:00:00.000Z')")
    .bind(JSON.stringify({ admins: [OWNER], groups: [GROUP], groupAdmins: {} })).run();
  await sql.prepare(
    "INSERT INTO group_messages(group_id, id, at, day, role, user_id, nick, text, truncated, images, private_knowledge, audit_only, jev, epoch, source, ingested_at) VALUES (?, ?, '2026-11-13T05:00:00.000Z', '2026-11-13', 'user', ?, 'Joye', '并行开三个 agent', 0, 0, 0, 0, 0, 0, 'ingest', '2026-11-13T05:00:01.000Z')",
  ).bind(GROUP, "b".repeat(24), OWNER).run();

  const out = await runDreamCycle({
    sql,
    groups: [GROUP],
    now: () => NOW,
    generate: async () => ({
      model: "google-ai-studio/gemini-4-hydrogen",
      text: JSON.stringify({
        updatePersona: true,
        persona: persona("第一版"),
        takes: [{ op: "add", topic: "agent 并发", stance: "起码并行开三个。" }],
        summary: "第一版",
      }),
    }),
  }, { fromDay: "2026-11-12", toDay: "2026-11-13", skipBlogSync: true });
  assert.equal(out.applied?.personaUpdated, true);

  const run = raw.prepare("SELECT id, cycle_id, from_day, day, model FROM dream_runs").get() as Record<string, unknown>;
  assert.match(String(run.cycle_id), /^dream-\d+-[0-9a-z]+$/);
  assert.deepEqual({ from: run.from_day, to: run.day }, { from: "2026-11-12", to: "2026-11-13" });
  const take = raw.prepare("SELECT run_id FROM dream_takes").get() as { run_id: number };
  assert.equal(take.run_id, run.id, "each take names the run that wrote it");

  const [v1] = await listDreamPersonaVersions(sql);
  assert.deepEqual(
    { run: v1!.run_id, cycle: v1!.cycle_id, kind: v1!.kind, from: v1!.from_day, to: v1!.day, model: v1!.model, restored: v1!.restored_from },
    { run: run.id, cycle: run.cycle_id, kind: "weekly", from: "2026-11-12", to: "2026-11-13", model: "google-ai-studio/gemini-4-hydrogen", restored: null },
  );
  assert.ok(v1!.persona_chars > 0);

  // A second change appends; the first stays readable in full.
  await applyDreamRun(sql, { ...base, kind: "manual", model: "test/second", persona: persona("第二版"), now: NOW + 1000, cycleId: "c2" });
  // No change to the persona: a run row, but not a version.
  await applyDreamRun(sql, { ...base, kind: "manual", model: "test/same", persona: persona("第二版"), now: NOW + 2000 });
  await applyDreamRun(sql, { ...base, kind: "manual", model: "test/none", persona: null, now: NOW + 3000 });
  assert.equal((raw.prepare("SELECT count(*) AS n FROM dream_runs").get() as { n: number }).n, 4);

  const versions = await listDreamPersonaVersions(sql);
  assert.deepEqual(versions.map((v) => [v.model, v.cycle_id]), [
    ["test/second", "c2"],
    ["google-ai-studio/gemini-4-hydrogen", run.cycle_id],
  ]);
  assert.equal((await readDreamPersona(sql))?.mindset, "第二版思维", "readers keep reading the latest");
  const first = await readDreamRunPersonas(sql, v1!.run_id);
  assert.equal(first?.before, null);
  assert.deepEqual(first?.after, persona("第一版"));
  assert.deepEqual((await readDreamRunPersonas(sql, versions[0]!.run_id))?.before?.mindset, "第一版思维");

  // Rollback to version 1 appends a rollback run; version 2 is still there.
  const rb = await post(raw, { action: "rollback", versionId: v1!.run_id });
  assert.equal(rb.status, 200);
  assert.equal(rb.json.restoredFromRun, v1!.run_id);
  assert.equal((await readDreamPersona(sql))?.mindset, "第一版思维");
  const afterRb = await listDreamPersonaVersions(sql);
  assert.deepEqual(afterRb.map((v) => [v.model, v.restored_from]), [["rollback", v1!.run_id], ["test/second", null], ["google-ai-studio/gemini-4-hydrogen", null]]);
  assert.equal(rb.json.runId, afterRb[0]!.run_id);
  assert.equal((await readDreamRunPersonas(sql, rb.json.runId))?.before?.mindset, "第二版思维", "the rolled-back version is kept");

  // Default rollback restores what the latest dream pass replaced, and repeating it does not undo itself.
  for (let i = 0; i < 2; i++) {
    const res = await post(raw, { action: "rollback" });
    assert.equal(res.status, 200);
    assert.equal(res.json.restoredFromRun, versions[0]!.run_id);
    assert.equal((await readDreamPersona(sql))?.mindset, "第一版思维");
  }

  // History over the endpoint: paged list without text, one run with both personas.
  const page1 = await post(raw, { action: "versions", limit: 2 });
  assert.equal(page1.status, 200);
  assert.equal(page1.json.versions.length, 2);
  assert.equal("after_persona" in page1.json.versions[0], false);
  const page2 = await post(raw, { action: "versions", limit: 10, beforeId: page1.json.versions[1].run_id });
  assert.deepEqual(page2.json.versions.map((v: { model: string }) => v.model), ["rollback", "test/second", "google-ai-studio/gemini-4-hydrogen"]);
  const one = await post(raw, { action: "run", runId: v1!.run_id });
  assert.equal(one.json.run.after.voiceSamples, "第一版样本");
  assert.equal((await post(raw, { action: "run", runId: 99999 })).status, 404);
  assert.equal((await post(raw, { action: "rollback", versionId: 99999 })).status, 404);
});

test("dream persona versions: a pass that lost its lease writes neither the active persona nor a version", async () => {
  const { raw, sql } = migratedDb();
  await sql.prepare("INSERT INTO job_leases(job_name, owner, lease_until, updated_at) VALUES ('dream_persona', 'holder-a', ?, ?)")
    .bind(NOW + 60_000, new Date(NOW).toISOString()).run();
  await applyDreamRun(sql, { ...base, kind: "manual", model: "m", persona: persona("错租约"), now: NOW, leaseOwner: "holder-b" });
  assert.equal(await readDreamPersona(sql), undefined);
  assert.deepEqual({ ...raw.prepare("SELECT persona_updated, after_persona FROM dream_runs").get() }, { persona_updated: 0, after_persona: null });
  await applyDreamRun(sql, { ...base, kind: "manual", model: "m", persona: persona("对租约"), now: NOW, leaseOwner: "holder-a" });
  assert.equal((await listDreamPersonaVersions(sql)).length, 1);
});

test("0102 keeps existing dream_runs rows readable: their before_persona is still each replaced version", () => {
  const { raw } = migratedDb(VERSIONS_MIGRATION);
  raw.prepare("INSERT INTO dream_runs (at, kind, day, persona_updated, model, before_persona, summary) VALUES ('2026-11-11T19:35:00.000Z', 'nightly', '2026-11-11', 1, 'm', ?, '')")
    .run(JSON.stringify({ ...persona("旧一"), version: 1, lastDay: "2026-11-10" }));
  raw.exec(fs.readFileSync(path.join(MIGRATIONS, VERSIONS_MIGRATION), "utf8"));
  const row = raw.prepare("SELECT before_persona, after_persona, cycle_id, restored_from FROM dream_runs").get() as Record<string, string | null>;
  assert.equal(JSON.parse(row.before_persona!).mindset, "旧一思维");
  assert.deepEqual([row.after_persona, row.cycle_id, row.restored_from], [null, null, null]);
});

test("dream runs keep what else they changed: which run ended each take, and the corrections they absorbed and deleted", async () => {
  const { raw, sql } = migratedDb();
  const take = (id: string, expiresAt: string | null) =>
    raw.prepare(
      "INSERT INTO dream_takes (id, topic, stance, confidence, status, observed_at, expires_at, locked, source_kind, created_at, updated_at) VALUES (?, '话题', '观点', 'established', 'active', '2026-11-01T00:00:00.000Z', ?, 0, 'chat', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')",
    ).run(id, expiresAt);
  take("dt_supersede_me", null);
  take("dt_expire_me_op", null);
  take("dt_past_expiry", "2026-11-10T00:00:00.000Z");
  take("dt_stays_active", null);
  const corr = (id: string, text: string) =>
    raw.prepare("INSERT INTO group_corrections (id, t, text, kind) VALUES (?, '2026-11-13T10:00:00.000Z', ?, 'rule')").run(id, text);
  corr("a".repeat(32), "别劝人单开一个 agent");
  corr("b".repeat(32), "留在收件箱");

  await applyDreamRun(sql, {
    ...base, kind: "manual", model: "m", persona: null, now: NOW,
    takes: [
      { op: "supersede", targetId: "dt_supersede_me", topic: "新话题", stance: "新观点" },
      { op: "expire", targetId: "dt_expire_me_op" },
    ],
    consolidatedCorrectionIds: ["a".repeat(32), "c".repeat(32)],
  });

  const run = raw.prepare("SELECT id, cleared_corrections FROM dream_runs").get() as { id: number; cleared_corrections: string };
  const ended = Object.fromEntries(
    (raw.prepare("SELECT id, status, ended_by_run, run_id FROM dream_takes").all() as { id: string; status: string; ended_by_run: number | null; run_id: number | null }[])
      .map((r) => [r.id, [r.status, r.ended_by_run]]),
  );
  assert.deepEqual(ended.dt_supersede_me, ["superseded", run.id]);
  assert.deepEqual(ended.dt_expire_me_op, ["expired", run.id]);
  assert.deepEqual(ended.dt_past_expiry, ["expired", run.id], "the expiry sweep is attributed to the run too");
  assert.deepEqual(ended.dt_stays_active, ["active", null]);

  assert.deepEqual(JSON.parse(run.cleared_corrections), [{ id: "a".repeat(32), t: "2026-11-13T10:00:00.000Z", text: "别劝人单开一个 agent" }]);
  assert.deepEqual((raw.prepare("SELECT id FROM group_corrections").all() as { id: string }[]).map((r) => r.id), ["b".repeat(32)]);

  const detail = await post(raw, { action: "run", runId: run.id });
  assert.deepEqual(detail.json.run.clearedCorrections.map((c: { text: string }) => c.text), ["别劝人单开一个 agent"]);
  assert.deepEqual(detail.json.run.takesEnded, ["dt_expire_me_op", "dt_past_expiry", "dt_supersede_me"]);
  assert.equal(detail.json.run.takesAdded.length, 1);
  const plan = (raw.prepare("EXPLAIN QUERY PLAN SELECT id, run_id, ended_by_run FROM dream_takes WHERE run_id = ? UNION SELECT id, run_id, ended_by_run FROM dream_takes WHERE ended_by_run = ? ORDER BY id").all(1, 1) as { detail: string }[]).map((r) => r.detail).join("\n");
  assert.doesNotMatch(plan, /SCAN dream_takes\b/, plan);

  await applyDreamRun(sql, { ...base, kind: "manual", model: "m", persona: null, now: NOW + 1000 });
  assert.equal((raw.prepare("SELECT cleared_corrections FROM dream_runs ORDER BY id DESC LIMIT 1").get() as { cleared_corrections: string | null }).cleared_corrections, null);
});
