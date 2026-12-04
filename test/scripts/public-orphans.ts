// #1042: public and review rows whose source message is gone. Synthetic ids and text only.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { COMPOUND_TERMS, DELETE_ORDER, MAX_READ_CHARS, SHELL_CHARS, OrphanRefused, applyOrphans, deleteSql, discoverySql, parseIdList, planOrphans, type OrphanD1 } from "../../src/dashboard/public-orphans.js";
import { parseArgs } from "../../scripts/public-orphans.js";

const MIGRATIONS = fs.readdirSync("gateway/migrations").filter(f => f.endsWith(".sql")).sort();
const id = (name: string) => Buffer.from(name).toString("hex").padEnd(24, "0").slice(0, 24);
const hash = (name: string) => Buffer.from(name).toString("hex").padEnd(64, "0").slice(0, 64);
const uuid = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;

// B* still have a dashboard_messages row; G* and H* are gone. H1 → B3 and B4 → H2 are Q&A with one side gone.
const B1 = id("b1"), B2 = id("b2"), B3 = id("b3"), B4 = id("b4");
const G1 = id("g1"), G2 = id("g2"), G3 = id("g3"), H1 = id("h1"), H2 = id("h2");
const K1 = uuid(1), K2 = uuid(2);
const ALL = [B1, B2, B3, B4, G1, G2, G3, H1, H2];
const T: Record<string, string> = { [B1]: "2026-10-18T01:00:00.000Z", [B2]: "2026-10-18T01:00:30.000Z", [B3]: "2026-10-19T01:00:30.000Z", [B4]: "2026-10-19T02:00:00.000Z", [G1]: "2026-10-19T03:00:00.000Z", [G2]: "2026-10-19T03:00:30.000Z", [G3]: "2026-10-20T04:00:00.000Z", [H1]: "2026-10-19T01:00:00.000Z", [H2]: "2026-10-19T02:00:30.000Z" };
const ROLE: Record<string, string> = { [B2]: "bot", [B3]: "bot", [G2]: "bot", [H2]: "bot" };

function database(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const file of MIGRATIONS) db.exec(fs.readFileSync(path.join("gateway/migrations", file), "utf8"));
  const run = (sql: string, ...v: (string | number | null)[]) => db.prepare(sql).run(...v);
  for (const m of [B1, B2, B3, B4]) run("INSERT INTO dashboard_messages (id, t, role, speaker, text, group_id) VALUES (?, ?, ?, '群友1', '合成', 1)", m, T[m], ROLE[m] ?? "user");
  for (const m of ALL) {
    run("INSERT INTO public_messages (id, t, role, speaker, text) VALUES (?, ?, ?, '群友1', ?)", m, T[m], ROLE[m] ?? "user", `合成正文 ${m}`);
    run("INSERT INTO review_candidates (kind, id, payload, approved) VALUES ('message', ?, ?, 1)", m, JSON.stringify({ id: m, t: T[m], role: ROLE[m] ?? "user", speaker: "群友1", text: "合成" }));
  }
  for (const [q, a] of [[B1, B2], [G1, G2], [H1, B3], [B4, H2]]) {
    run("INSERT INTO public_turns (question_id, answer_id, linked_by) VALUES (?, ?, 'recorded')", q, a);
    run("UPDATE dashboard_messages SET qa_code = ? WHERE id = ?", q.slice(0, 8), q);
    run("INSERT INTO public_qa (id, question, answer, asked_on, url, visitor) VALUES (?, ?, '合成回答', ?, NULL, 1)", q, `合成问题 ${q}`, T[q].slice(0, 10));
    run("INSERT INTO public_qa_fts (qa_id, body) VALUES (?, ?)", q, `合成问题 ${q} 合成回答`);
  }
  for (const [k, sources] of [[K1, [G3, B1]], [K2, [B1]]] as const) {
    run("INSERT INTO public_knowledge (id, created_at, kind, topic, summary, confidence, source_ids) VALUES (?, '2026-10-20T05:00:00.000Z', 'discussion', '合成', '合成摘要', 'high', ?)", k, JSON.stringify(sources));
    run("INSERT INTO review_candidates (kind, id, payload, approved) VALUES ('knowledge', ?, ?, 1)", k, JSON.stringify({ id: k, sourceIds: sources }));
    run("INSERT INTO dashboard_knowledge_items (id, created_at, kind, topic, summary, confidence, source_refs, dedupe_key) VALUES (?, '2026-10-20T05:00:00.000Z', 'discussion', '合成', '合成摘要', 'high', ?, ?)", k, JSON.stringify(sources.map(s => ({ id: s, t: T[s], speaker: "群友1" }))), k === K1 ? "a".repeat(16) : "b".repeat(16));
    for (const s of sources) run("INSERT INTO dashboard_knowledge_sources (message_id, item_id) VALUES (?, ?)", s, k);
  }
  run("INSERT INTO topic_nodes (id, name, position, created_at, updated_at) VALUES ('f1', '合成', 0, 'x', 'x')");
  for (const [kind, c, source] of [["qa", B1, "human"], ["qa", G1, "human"], ["qa", B4, "model"], ["knowledge", K1, "model"]] as const) {
    run(
      "INSERT INTO topic_labels (kind, content_id, topic_id, status, source, model, confidence, locked, updated_at) VALUES (?, ?, 'f1', 'applied', ?, ?, ?, ?, 'x')",
      kind, c, source, source === "model" ? "m" : null, source === "model" ? 0.9 : null, source === "human" ? 1 : 0,
    );
  }
  for (const [kind, c, status] of [["qa", B1, "seen"], ["qa", G1, "pending"], ["qa", B4, "seen"], ["discussion", G3, "seen"], ["knowledge", K1, "seen"], ["knowledge", K2, "seen"]] as const) {
    run("INSERT INTO topic_classify_queue (kind, content_id, status, attempts, updated_at) VALUES (?, ?, ?, 0, 'x')", kind, c, status);
  }
  for (const [unit, h] of [[`qa:${B1}`, "d1"], [`qa:${G1}`, "d2"], [`standalone:${G3}`, "d3"], [`qa:${B4}`, "d4"], [`knowledge:${K1}`, "d5"], [`knowledge:${K2}`, "d6"], [`qa:${H1}`, "d7"], ["report:daily:2026-10-19", "d8"]]) {
    run("INSERT INTO dashboard_review_decisions (hash, unit_id, policy, decision, reason, provider, model, at) VALUES (?, ?, 'p', 'accept', '合成', 'x', 'm', 'x')", hash(h), unit);
  }
  run("INSERT INTO dashboard_review_decisions (hash, unit_id, policy, invalid_attempts, last_failed_at) VALUES (?, ?, 'p', 1, 'x')", hash("f1"), `standalone:${G3}`);
  run("INSERT INTO review_overrides (kind, id, approved, source, updated_at) VALUES ('message', ?, 1, 'approval', 'x')", B1);
  run("INSERT INTO review_overrides (kind, id, approved, source, updated_at) VALUES ('message', ?, 1, 'override', 'x')", G1);
  run("INSERT INTO review_overrides (kind, id, approved, source, updated_at) VALUES ('message', ?, 0, 'override', 'x')", G3);
  run("INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('dashboard_review', 'revision', 'before', 'x')");
  run("INSERT INTO review_audit (at, action, unit_id, detail) VALUES ('x', 'approve', ?, '')", `message:${G1}`);
  return db;
}

/** The D1 side over node:sqlite. `write` runs statement by statement, like a file import, and records them. */
function d1Of(db: DatabaseSync, opts: { failAfter?: number } = {}): OrphanD1 & { reads: string[]; written: string[] } {
  const reads: string[] = [], written: string[] = [];
  return {
    reads, written,
    async select(sql) { reads.push(sql); return db.prepare(sql).all().map(r => ({ ...r })); },
    async write(sql) {
      for (const statement of sql.split("\n").filter(Boolean)) {
        if (opts.failAfter !== undefined && written.length >= opts.failAfter) throw new Error("synthetic failure");
        db.exec(statement);
        written.push(statement);
      }
    },
  };
}

function dump(db: DatabaseSync): string {
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts_%' ORDER BY name").all() as { name: string }[]).map(r => r.name);
  return JSON.stringify(tables.map(t => [t, db.prepare(`SELECT * FROM ${t}`).all().map(r => JSON.stringify(r)).sort()]));
}
const ids = (db: DatabaseSync, sql: string) => (db.prepare(sql).all() as Record<string, string>[]).map(r => Object.values(r).join(":")).sort();

test("dry run reads only and reports every derived table", async () => {
  const db = database();
  const before = dump(db);
  const d1 = d1Of(db);
  const plan = await planOrphans(d1);
  assert.equal(dump(db), before, "a dry run writes nothing");
  assert.deepEqual(d1.written, []);
  assert.equal(plan.messages, 5);
  assert.equal(plan.knowledge, 1);
  assert.equal(plan.questionKept, 1);
  assert.equal(plan.answerKept, 1);
  assert.deepEqual(Object.fromEntries(Object.entries(plan.counts).filter(([, n]) => n)), {
    public_qa_fts: 3, public_qa: 3, public_messages: 5, public_turns: 3, public_knowledge: 1,
    topic_labels: 3, topic_classify_queue: 4,
    review_candidates: 6, dashboard_review_decisions: 6, review_overrides: 1,
    dashboard_knowledge_sources: 1, dashboard_knowledge_items: 1,
  });
  assert.match(plan.code, /^[0-9a-f]{12}$/);
});

test("apply removes only rows of gone messages, in order, and keeps FTS and revisions consistent", async () => {
  const db = database();
  const d1 = d1Of(db);
  const plan = await planOrphans(d1);
  const rev = (domain: string) => (db.prepare("SELECT n FROM projection_revisions WHERE domain = ?").get(domain) as { n: number }).n;
  const msgRev = rev("messages"), topicRev = rev("topics");
  const { after } = await applyOrphans(d1, {}, plan.code);
  assert.ok(DELETE_ORDER.every(t => after.counts[t] === 0), "nothing left to delete");

  assert.deepEqual(ids(db, "SELECT id FROM public_messages"), [B1, B2, B3, B4].sort(), "backed messages stay, the backed half of a split Q&A too");
  assert.deepEqual(ids(db, "SELECT question_id FROM public_turns"), [B1]);
  assert.deepEqual(ids(db, "SELECT id FROM dashboard_messages WHERE qa_code IS NOT NULL"), [B1, B4].sort(), "a backed question keeps its short code");
  assert.deepEqual(ids(db, "SELECT id FROM public_qa"), [B1]);
  assert.deepEqual(ids(db, "SELECT qa_id FROM public_qa_fts"), ids(db, "SELECT id FROM public_qa"), "every search row has its base row and back");
  assert.deepEqual(ids(db, `SELECT qa_id FROM public_qa_fts WHERE public_qa_fts MATCH '${B1.slice(0, 6)}'`), [B1], "the index still answers");
  assert.deepEqual(ids(db, "SELECT kind, id FROM review_candidates"), [`knowledge:${K2}`, ...[B1, B2, B3, B4].map(m => `message:${m}`)].sort());
  assert.deepEqual(ids(db, "SELECT id FROM public_knowledge"), [K2], "a 精华 citing a gone message goes whole");
  assert.deepEqual(ids(db, "SELECT id FROM dashboard_knowledge_items"), [K2]);
  assert.deepEqual(ids(db, "SELECT message_id, item_id FROM dashboard_knowledge_sources"), [`${B1}:${K2}`]);
  assert.deepEqual(ids(db, "SELECT id FROM dashboard_knowledge_items WHERE dedupe_key IS NOT NULL"), [K2]);
  assert.deepEqual(ids(db, "SELECT kind, content_id FROM topic_labels"), [`qa:${B1}`]);
  assert.deepEqual(ids(db, "SELECT kind, content_id FROM topic_classify_queue"), [`knowledge:${K2}`, `qa:${B1}`]);
  assert.deepEqual(ids(db, "SELECT unit_id FROM dashboard_review_decisions"), [`knowledge:${K2}`, `qa:${B1}`, "report:daily:2026-10-19"]);
  assert.deepEqual(ids(db, "SELECT id, approved FROM review_overrides"), [`${B1}:1`, `${G3}:0`].sort(), "a hide stays, in case the message comes back");
  assert.equal(ids(db, "SELECT unit_id FROM review_audit").length, 1, "the audit trail is not rewritten");
  assert.deepEqual(ids(db, "SELECT id FROM dashboard_messages"), [B1, B2, B3, B4].sort(), "the store is never written");

  assert.ok(rev("messages") > msgRev && rev("topics") > topicRev, "the site cache domain revisions moved");
  assert.match((db.prepare("SELECT value FROM kv_state WHERE namespace = 'dashboard_review' AND key = 'revision'").get() as { value: string }).value, /^orphans:/, "the review job rebuilds next run");

  // Dependency order: tables appear in DELETE_ORDER, FTS before its base row, the revision bumps last.
  const order = d1.written.map(s => /^DELETE FROM (\w+)/.exec(s)?.[1] ?? (s.includes("projection_revisions") ? "projection_revisions" : "kv_state"));
  const seen = [...new Set(order)];
  assert.deepEqual(seen, [...DELETE_ORDER.filter(t => plan.counts[t]), "projection_revisions", "kv_state"]);
  assert.ok(order.indexOf("public_qa_fts") < order.indexOf("public_qa"));
  assert.ok(order.indexOf("public_messages") < order.indexOf("review_candidates"), "public rows go before the review state");

  // A second run finds nothing and writes nothing.
  const again = d1Of(db);
  const plan2 = await planOrphans(again);
  assert.equal(plan2.messages, 0);
  assert.equal(deleteSql(plan2), "");
  await applyOrphans(again, {}, plan2.code);
  assert.deepEqual(again.written, []);
});

test("a stale code is refused and a write that stops halfway is finished by the next run", async () => {
  const db = database();
  const plan = await planOrphans(d1Of(db));
  db.prepare("DELETE FROM dashboard_messages WHERE id = ?").run(B4);
  const before = dump(db);
  await assert.rejects(applyOrphans(d1Of(db), {}, plan.code), OrphanRefused, "the data changed after the dry run");
  assert.equal(dump(db), before);
  db.prepare("INSERT INTO dashboard_messages (id, t, role, speaker, text, group_id) VALUES (?, ?, 'user', '群友1', '合成', 1)").run(B4, T[B4]);

  await assert.rejects(applyOrphans(d1Of(db, { failAfter: 4 }), {}, plan.code), /synthetic failure/);
  const rest = await planOrphans(d1Of(db));
  assert.ok(rest.messages > 0 && rest.code !== plan.code, "the rows still left are found again");
  const { after } = await applyOrphans(d1Of(db), {}, rest.code);
  assert.ok(DELETE_ORDER.every(t => after.counts[t] === 0));
  assert.deepEqual(ids(db, "SELECT id FROM public_messages"), [B1, B2, B3, B4].sort());
  assert.deepEqual(ids(db, "SELECT qa_id FROM public_qa_fts"), ids(db, "SELECT id FROM public_qa"));
});

test("an id list or a day range narrows what goes; backed ids in the list are never touched", async () => {
  const db = database();
  const listed = await planOrphans(d1Of(db), { ids: new Set([G3, B1]) });
  assert.equal(listed.messages, 1);
  assert.equal(listed.notOrphans, 1, "B1 is still backed");
  assert.equal(listed.knowledge, 1, "K1 cites G3");
  assert.deepEqual(listed.keys.public_messages, [[G3]]);
  assert.equal(listed.counts.public_turns, 0);
  await applyOrphans(d1Of(db), { ids: new Set([G3, B1]) }, listed.code);
  assert.deepEqual(ids(db, "SELECT id FROM public_messages"), ALL.filter(m => m !== G3).sort());
  assert.deepEqual(ids(db, "SELECT id FROM public_knowledge"), [K2]);

  const day = await planOrphans(d1Of(database()), { from: "2026-10-20", to: "2026-10-20" });
  assert.equal(day.messages, 1);
  assert.equal(day.outOfRange, 4);
  assert.deepEqual(day.keys.public_messages, [[G3]]);
});

test("production needs --production and an id list; apply needs the code", () => {
  assert.deepEqual(parseArgs([]), { production: false, apply: false, idsFiles: [] });
  assert.equal(parseArgs(["--ids", "a.json", "--ids", "b.json"]).idsFiles.length, 2, "several lists add up");
  assert.throws(() => parseArgs(["--production"]), OrphanRefused);
  assert.throws(() => parseArgs(["--production", "--apply", "--confirm", "abc"]), OrphanRefused);
  assert.equal(parseArgs(["--production", "--ids", "ids.json"]).production, true);
  assert.throws(() => parseArgs(["--apply"]), OrphanRefused);
  assert.throws(() => parseArgs(["--confirm", "abc"]), OrphanRefused);
  assert.throws(() => parseArgs(["--env", "production"]), OrphanRefused);
});

test("reads fit a command line and refuse odd ids", async () => {
  const db = database();
  const d1 = d1Of(db);
  await planOrphans(d1);
  for (const sql of d1.reads) {
    assert.ok(!SHELL_CHARS.test(sql), sql);
    assert.ok(sql.length <= MAX_READ_CHARS, `${sql.length}`);
    assert.ok(sql.split(" UNION ALL ").length <= COMPOUND_TERMS, "D1 refuses longer compound selects");
    for (const term of sql.split(" UNION ALL ")) if (term.startsWith("SELECT '")) assert.match(term, /^SELECT '\w+' AS s, .+ AS a, .+ AS b, .+ AS c, .+ AS d FROM /, "every term names its columns: any may open a read");
  }
  assert.deepEqual(discoverySql(new Set(["dashboard_messages", "public_messages"])).map(s => s.slice(0, 11)), ["SELECT 'pm'"], "missing tables are left out");
  assert.throws(() => discoverySql(new Set(["public_messages"])), OrphanRefused, "without the store nothing can be judged");
  const odd = new DatabaseSync(":memory:");
  for (const file of MIGRATIONS) odd.exec(fs.readFileSync(path.join("gateway/migrations", file), "utf8"));
  odd.exec("INSERT INTO topic_nodes (id, name, position, created_at, updated_at) VALUES ('f1', '合成', 0, 'x', 'x')");
  odd.exec(`INSERT INTO topic_labels (kind, content_id, topic_id, tags, status, source, model, confidence, locked, updated_at) VALUES ('qa', 'x'' OR 1=1 --', 'f1', '[]', 'applied', 'model', 'm', 0.9, 0, 'x')`);
  await assert.rejects(planOrphans(d1Of(odd)), OrphanRefused, "an id of another shape stops the run");
});

test("id lists: JSON array, a copy manifest, or one per line", () => {
  assert.deepEqual([...parseIdList(JSON.stringify([G1, G2]))], [G1, G2]);
  assert.deepEqual([...parseIdList(JSON.stringify({ r2: [], d1Ids: [G1] }))], [G1]);
  assert.deepEqual([...parseIdList(`${G1}\n${G2}\n`)], [G1, G2]);
  assert.throws(() => parseIdList(JSON.stringify(["nope"])), OrphanRefused);
  assert.throws(() => parseIdList("[]"), OrphanRefused);
});
