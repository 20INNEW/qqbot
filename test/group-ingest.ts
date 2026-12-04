import assert from "node:assert/strict";
import test from "node:test";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { d1Sql, nodeSql, type SqlDb, type SqlStatement, type SqlValue } from "../src/db/sql.js";
import { fakeD1 } from "./fake-d1.js";
import { desensitizeText } from "../src/dashboard/desensitize.js";
import { messageIdAsync, messageIdMaterial, pseudonymHashAsync } from "../src/dashboard/message-rules.js";
import { GroupIngest, botEntry, d1Pseudonym, entriesFromEvent, groupList, ingestFailureLog, type CloudSessionEntry } from "../src/group-agent/ingest.js";
import { CloudDocumentStore } from "../src/group-agent/documents.js";
import { GroupAgent } from "../src/group-agent/object.js";
import { MemorySegmentBucket } from "./helpers/memory-bucket.js";
import { cloudGroupPrefix, prefixedSegmentBucket, r2SegmentBucket, readDayBytes } from "../src/sessions/r2-segments.js";
import type { SessionEntry } from "../src/session-types.js";

const SECRET = "synthetic-pseudonym-secret-0123456789";
const PUBLIC = 20002;
const ASKER = 30003, OTHER = 30004;

function migrated(withTurns = false): DatabaseSync {
  const raw = new DatabaseSync(":memory:");
  for (const file of fs.readdirSync("gateway/migrations").filter(f => f.endsWith(".sql")).sort()) {
    raw.exec(fs.readFileSync(path.join("gateway/migrations", file), "utf8"));
  }
  if (!withTurns) raw.exec("DROP TABLE IF EXISTS conversation_turns;");
  return raw;
}

/** A Workers R2 binding over a Map: put honours onlyIf etagDoesNotMatch "*", list pages two keys at a time. */
function fakeR2() {
  const objects = new Map<string, { bytes: Uint8Array; meta: Record<string, string> }>();
  return {
    objects,
    async head(key: string) { const o = objects.get(key); return o ? { size: o.bytes.byteLength, customMetadata: o.meta } : null; },
    async put(key: string, value: Uint8Array, options?: any) {
      if (options?.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) return null;
      objects.set(key, { bytes: Uint8Array.from(value), meta: options?.customMetadata ?? {} });
      return {};
    },
    async get(key: string) { const o = objects.get(key); return o ? { arrayBuffer: async () => o.bytes.slice().buffer } : null; },
    async list({ prefix, cursor }: { prefix: string; cursor?: string }) {
      const keys = [...objects.keys()].filter(k => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const page = keys.slice(start, start + 2);
      const truncated = start + 2 < keys.length;
      return { objects: page.map(key => ({ key })), truncated, ...(truncated ? { cursor: String(start + 2) } : {}) };
    },
  };
}

const groupMsg = (id: number, text: string, over: Record<string, unknown> = {}) => ({
  post_type: "message", message_type: "group", self_id: 10001, group_id: PUBLIC, user_id: ASKER, message_id: id,
  sender: { nickname: "昵称甲" }, message: [{ type: "text", data: { text } }], ...over,
});
const WHEN = Date.parse("2026-10-15T03:04:05.678Z");

const FIXTURES: SessionEntry[] = [
  { t: "2026-10-15T03:04:05.678Z", kind: "group", role: "user", groupId: PUBLIC, userId: ASKER, text: "我的QQ号是 123456789，手机 13812345678，邮箱 someone@real-mail.net" },
  { t: "2026-10-15T03:04:06.000Z", kind: "group", role: "user", groupId: PUBLIC, userId: OTHER, text: "看 https://example.com/a/b?token=abc&id=42 和 /Users/me/x" },
  { t: "2026-10-15T03:04:07.000Z", kind: "group", role: "bot", groupId: PUBLIC, userId: ASKER, text: "回答：订单 98765432 已处理" },
  { t: "2026-10-15T03:04:08.000Z", kind: "group", role: "user", groupId: PUBLIC, userId: ASKER, text: "第二句，同一个人" },
  { t: "2026-10-15T03:04:09.000Z", kind: "group", role: "user", groupId: PUBLIC, userId: OTHER, text: "Jev判一判 这条不进" },
  { t: "2026-10-15T03:04:10.000Z", kind: "group", role: "bot", groupId: PUBLIC, userId: ASKER, text: "结果不明的回答", delivery: "uncertain" },
  { t: "2026-10-15T03:04:11.000Z", kind: "group", role: "user", groupId: PUBLIC, userId: ASKER, text: "学习：私有内容", privateKnowledge: true },
];

test("id and pseudonym hash: the bot's node:crypto and the Worker's crypto.subtle agree, and the rule is unchanged", async () => {
  for (const e of FIXTURES) {
    const legacy = crypto.createHash("sha256").update(`${e.t}|${e.role}|${e.userId}|${e.groupId ?? ""}|${e.text}`).digest("hex").slice(0, 24);
    assert.equal(messageIdMaterial(e), `${e.t}|${e.role}|${e.userId}|${e.groupId ?? ""}|${e.text}`);
    assert.equal(await messageIdAsync(e), legacy);
  }
  assert.equal(await messageIdAsync({ t: "x", role: "user", userId: 5, text: "no group" }), crypto.createHash("sha256").update("x|user|5||no group").digest("hex").slice(0, 24));
  for (const user of [ASKER, OTHER, 10000, 999999999999]) {
    const legacy = crypto.createHmac("sha256", SECRET).update(String(user)).digest("hex").slice(0, 16);
    assert.equal(await pseudonymHashAsync(SECRET, user), legacy);
  }
});

test("Worker stores desensitized dashboard rows and skips JEV, uncertain and private entries", async () => {
  const raw = migrated();
  const ingest = new GroupIngest({ sql: nodeSql(raw), bucket: new MemorySegmentBucket(), secret: SECRET, dashboardGroups: [PUBLIC] });
  for (const e of FIXTURES) await ingest.ingest([e as CloudSessionEntry]);
  const cloud = raw.prepare("SELECT id, t, role, speaker, text, group_id FROM dashboard_messages ORDER BY t").all().map(r => ({ ...r }));
  assert.equal(cloud.length, 4, "JEV, uncertain and private rows are not kept");
  const dump = JSON.stringify(cloud) + JSON.stringify(raw.prepare("SELECT * FROM dashboard_pseudonyms").all());
  for (const secret of [String(ASKER), String(OTHER), "123456789", "13812345678", "someone@real-mail.net", "token=abc"]) assert.equal(dump.includes(secret), false, "no QQ number, phone, email or token in D1");
  assert.equal(cloud[0].text, desensitizeText(FIXTURES[0].text));
});

test("rows from an event follow the bot's logging: text, image placeholder, flags, no interview commands", () => {
  const rows = entriesFromEvent(groupMsg(7, "  hello  ", { message: [{ type: "text", data: { text: "  hello " } }, { type: "image", data: { url: "https://example.invalid/i" } }] }), WHEN);
  assert.deepEqual(rows, [
    { t: "2026-10-15T03:04:05.678Z", kind: "group", role: "user", groupId: PUBLIC, userId: ASKER, nick: "昵称甲", text: "hello", turnId: "7", privateKnowledge: false },
    { t: "2026-10-15T03:04:05.678Z", kind: "group", role: "user", groupId: PUBLIC, userId: ASKER, nick: "昵称甲", text: "[发送了一张图片]", turnId: "7" },
  ]);
  assert.equal(JSON.stringify(rows).includes("example.invalid"), false);
  assert.equal(entriesFromEvent(groupMsg(8, "收录：这段"), WHEN)[0].privateKnowledge, true);
  assert.equal(entriesFromEvent(groupMsg(9, "SOA 怎么报名"), WHEN)[0].privateKnowledge, true);
  assert.deepEqual(entriesFromEvent(groupMsg(10, "投稿公开面经：正文"), WHEN), []);
  assert.deepEqual(entriesFromEvent(groupMsg(11, "自己发的", { user_id: 10001 }), WHEN), []);
  assert.deepEqual(entriesFromEvent({ ...groupMsg(12, "私信"), message_type: "private" }, WHEN), []);
  assert.deepEqual(groupList(" 20002, x, 11 ,0"), [20002, 11]);
  assert.equal(botEntry({ groupId: "20002", userId: "30003", turnId: "5", text: "答", at: "2026-10-15T00:00:00Z", uncertain: true })?.commitTurn, "5");
});

function agent(env: Record<string, unknown>, logs: unknown[][] = []) {
  return new GroupAgent({}, env as any, { log: (...args) => logs.push(args) });
}
const ingestReq = (event: unknown, receivedAt = WHEN) => new Request("https://group-agent/ingest", { method: "POST", body: JSON.stringify({ receivedAt, event }) });

test("/ingest is idempotent: a resend stores no second segment and no second row", async () => {
  const raw = migrated();
  const r2 = fakeR2();
  const logs: unknown[][] = [];
  const env = { DB: fakeD1(raw), SESSION_BUCKET: r2, DASHBOARD_PSEUDONYM_SECRET: SECRET, DASHBOARD_GROUPS: `${PUBLIC}` };
  const object = agent(env, logs);
  const event = groupMsg(21, "普通聊天，没有 @");
  for (let i = 0; i < 3; i++) assert.equal((await object.fetch(ingestReq(event))).status, 200);
  // A fresh object (eviction) sees the same objects and rows.
  assert.equal((await agent(env).fetch(ingestReq(event))).status, 200);
  assert.equal(r2.objects.size, 1);
  const [key] = r2.objects.keys();
  assert.match(key, new RegExp(`^cloud-groups/${PUBLIC}/sessions/2026-10-15/part-1-[0-9a-f]{64}\\.jsonl$`));
  assert.equal(raw.prepare("SELECT count(*) AS n FROM dashboard_messages").get()!.n, 1);
  const archive = prefixedSegmentBucket(r2SegmentBucket(r2), cloudGroupPrefix(PUBLIC));
  const lines = new TextDecoder().decode(await readDayBytes(archive, "2026-10-15")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(lines.map(l => [l.role, l.userId, l.text]), [["user", ASKER, "普通聊天，没有 @"]], "the raw row keeps the real id, only in R2");
  assert.deepEqual(await r2SegmentBucket(r2).list("sessions/"), [], "the bot's archive prefix is untouched");

  await object.fetch(ingestReq(groupMsg(22, "第二条")));
  await object.fetch(ingestReq(groupMsg(23, "第三条", { user_id: OTHER })));
  assert.deepEqual([...r2.objects.keys()].map(k => k.split("/").at(-1)!.split("-")[1]), ["1", "2", "3"]);
  assert.deepEqual(raw.prepare("SELECT speaker FROM dashboard_messages ORDER BY t, speaker").all().map(r => r.speaker).sort(), ["群友1", "群友1", "群友2"]);
  assert.equal(JSON.stringify(logs).includes(String(ASKER)), false, "logs carry counts only");
  assert.equal(JSON.stringify(logs).includes("第二条"), false);
});

test("/ingest refuses with 503 until the bucket, D1 and the secret are there; a non-public group needs only R2", async () => {
  const event = groupMsg(31, "hi");
  assert.equal((await agent({}).fetch(ingestReq(event))).status, 503);
  assert.equal((await agent({ SESSION_BUCKET: fakeR2(), DB: fakeD1(migrated()), DASHBOARD_GROUPS: `${PUBLIC}` }).fetch(ingestReq(event))).status, 503, "no secret");
  assert.equal((await agent({ SESSION_BUCKET: fakeR2(), DASHBOARD_PSEUDONYM_SECRET: "short" , DB: fakeD1(migrated()), DASHBOARD_GROUPS: `${PUBLIC}` }).fetch(ingestReq(event))).status, 503, "a short secret is no secret");
  const r2 = fakeR2();
  assert.equal((await agent({ SESSION_BUCKET: r2 }).fetch(ingestReq(event))).status, 200, "not a dashboard group: raw only");
  assert.equal(r2.objects.size, 1);
  assert.equal((await agent({ SESSION_BUCKET: r2 }).fetch(ingestReq(groupMsg(32, "投稿公开面经：x")))).status, 200, "nothing to store is stored");
  assert.equal((await agent({}).fetch(new Request("https://group-agent/ingest", { method: "POST", body: "{}" }))).status, 400);
});

test("a delivered answer is ingested as a bot row; an uncertain one stays raw and audit-only", async () => {
  const { createFauxCore, fauxAssistantMessage, fauxText } = await import("@earendil-works/pi-ai/providers/faux");
  for (const [code, rows] of [["OK", 1], ["TIMEOUT", 0]] as const) {
    const faux = createFauxCore({ models: [{ id: "scripted", contextWindow: 128_000 }] });
    faux.setResponses([fauxAssistantMessage(fauxText("这是回答"))]);
    const raw = migrated(true);
    const r2 = fakeR2();
    const works: Promise<unknown>[] = [];
    const object = new GroupAgent({ waitUntil: p => { works.push(p); } }, { DB: fakeD1(raw), SESSION_BUCKET: r2, DASHBOARD_PSEUDONYM_SECRET: SECRET, DASHBOARD_GROUPS: `${PUBLIC}` } as any, {
      streamFn: faux.streamSimple, secrets: { get: () => "k" },
      deliver: async () => (code === "OK" ? "sent" : "uncertain"),
    });
    const res = await object.fetch(new Request("https://group-agent/turn", { method: "POST", body: JSON.stringify({ groupId: String(PUBLIC), turnId: "41", question: "问题", userId: String(ASKER) }) }));
    assert.equal(res.status, 202);
    await Promise.all(works);
    assert.equal(raw.prepare("SELECT count(*) AS n FROM dashboard_messages WHERE role = 'bot' AND speaker = 'bot'").get()!.n, rows);
    assert.equal(r2.objects.size, 1, "the bot row is in the raw archive either way");
    const line = JSON.parse(new TextDecoder().decode([...r2.objects.values()][0].bytes));
    assert.equal(line.role, "bot");
    assert.equal(line.text, "这是回答");
    assert.equal(code === "OK" ? line.turnId : line.commitTurn, "41");
  }
});

/** Every statement waits a macrotask, so concurrent callers interleave between their read and their insert. */
function interleaved(sql: SqlDb): SqlDb {
  const pause = () => new Promise(resolve => setImmediate(resolve));
  const wrap = (s: SqlStatement): SqlStatement => ({
    bind: (...v: SqlValue[]) => wrap(s.bind(...v)),
    first: async () => { await pause(); return s.first(); },
    all: async () => { await pause(); return s.all(); },
    run: async () => { await pause(); return s.run(); },
  }) as SqlStatement;
  return { prepare: text => wrap(sql.prepare(text)), batch: statements => sql.batch(statements) };
}

test("pseudonyms: concurrent new users never share a 群友N, the same user gets one, and the floor is honoured", async () => {
  const raw = migrated();
  const sql = interleaved(nodeSql(raw));
  const users = Array.from({ length: 24 }, (_, i) => 40000 + i);
  const labels = await Promise.all([...users, ...users].map(user => d1Pseudonym(sql, SECRET, user)));
  const first = labels.slice(0, users.length);
  assert.deepEqual(labels.slice(users.length), first, "the same user got the same label from both writers");
  assert.deepEqual(first.map(l => Number(l.slice(2))).sort((a, b) => a - b), users.map((_, i) => i + 1));

  raw.prepare("INSERT INTO kv_state (namespace, key, value, updated_at) VALUES ('dashboard_pseudonym', 'next_seq_floor', '100', '2026-10-14T00:00:00.000Z')").run();
  assert.equal(await d1Pseudonym(sql, SECRET, 50000), "群友100");
  assert.equal(await d1Pseudonym(sql, SECRET, 50001), "群友101");
  assert.throws(() => raw.prepare("INSERT INTO dashboard_pseudonyms (hash, seq) VALUES ('0123456789abcdef', 101)").run(), /UNIQUE/);
});

type Plan = { sql: string; steps: string[] };
function recorder(sql: SqlDb, db: DatabaseSync, plans: Map<string, Plan>): SqlDb {
  const record = (text: string, values: SqlValue[]) => {
    if (!plans.has(text)) plans.set(text, { sql: text, steps: (db.prepare(`EXPLAIN QUERY PLAN ${text}`).all(...values) as { detail: string }[]).map(r => r.detail) });
  };
  type Rec = SqlStatement & { inner: SqlStatement; text: string; values: SqlValue[] };
  const wrap = (inner: SqlStatement, text: string, values: SqlValue[] = []): Rec => {
    const s = {
      inner, text, values,
      bind: (...v: SqlValue[]) => wrap(inner.bind(...v), text, v),
      first: () => { record(text, values); return inner.first(); },
      all: () => { record(text, values); return inner.all(); },
      run: () => { record(text, values); return inner.run(); },
    } as Rec;
    return s;
  };
  return {
    prepare: text => wrap(sql.prepare(text), text),
    batch: statements => { for (const s of statements) record((s as Rec).text, (s as Rec).values); return sql.batch(statements.map(s => (s as Rec).inner)); },
  };
}

test("query plans: every ingest statement uses an index", async () => {
  const raw = migrated();
  const plans = new Map<string, Plan>();
  const sql = recorder(d1Sql(fakeD1(raw)), raw, plans);
  const ingest = new GroupIngest({ sql, bucket: new MemorySegmentBucket(), secret: SECRET, dashboardGroups: [PUBLIC] });
  await ingest.ingest(entriesFromEvent(groupMsg(61, "计划"), WHEN));
  await ingest.ingest(entriesFromEvent(groupMsg(62, "新人", { user_id: 70007 }), WHEN));
  await ingest.ingest([botEntry({ groupId: String(PUBLIC), userId: String(ASKER), turnId: "62", text: "答", at: "2026-10-15T03:05:00Z", uncertain: false })!]);
  if (process.env.PRINT_PLANS) for (const p of plans.values()) console.log(`${p.sql}\n  ${p.steps.join("\n  ")}\n`);
  assert.ok(plans.size >= 3);
  const scans = [...plans.values()].flatMap(p => p.steps.filter(s => /^SCAN /.test(s) && !/^SCAN CONSTANT ROW/.test(s) && !/^SCAN \d+-ROW VALUES CLAUSE$/.test(s)).map(s => ({ sql: p.sql, step: s })));
  assert.deepEqual(scans, []);
});

test("group_ingest_failed carries stage, name and code, and not the message (#1018)", async () => {
  const logs: unknown[][] = [];
  const missing = agent({}, logs);
  assert.equal((await missing.fetch(ingestReq(groupMsg(71, "这段原文不能出现")))).status, 503);
  assert.deepEqual(logs.filter(line => line[0] === "group_ingest_failed").map(line => line[1]), [
    { role: "user", stage: "validate", name: "IngestUnavailable", code: "SESSION_BUCKET" },
  ]);

  const segment = fakeR2();
  segment.list = async () => { throw Object.assign(new Error("checksum for 30003 and 这段原文不能出现"), { name: "SessionObjectError", code: "checksum-mismatch" }); };
  const segmentLogs: unknown[][] = [];
  const object = agent({ DB: fakeD1(migrated()), SESSION_BUCKET: segment, DASHBOARD_PSEUDONYM_SECRET: SECRET, DASHBOARD_GROUPS: `${PUBLIC}` }, segmentLogs);
  assert.equal((await object.fetch(ingestReq(groupMsg(72, "这段原文不能出现")))).status, 503);
  const listed = segmentLogs.filter(line => line[0] === "group_ingest_failed").map(line => line[1]);
  assert.deepEqual(listed, [{ role: "user", stage: "segment", name: "SessionObjectError", code: "checksum-mismatch" }]);

  const entryLogs: unknown[][] = [];
  assert.equal((await agent({ SESSION_BUCKET: fakeR2() }, entryLogs).fetch(ingestReq(groupMsg(73, "时间坏了"), 8_640_000_000_000_001))).status, 503);
  assert.deepEqual(entryLogs.filter(line => line[0] === "group_ingest_failed").map(line => line[1]), [
    { role: "user", stage: "entries", name: "RangeError", code: "unexpected" },
  ]);

  const docLogs: unknown[][] = [];
  const docSql: SqlDb = {
    prepare: () => {
      const statement = {
        bind: () => statement,
        first: async () => null,
        all: async () => [],
        run: async () => { throw Object.assign(new Error("notes.txt 30003"), { name: "D1Error", code: "D1_ERROR" }); },
      } as SqlStatement;
      return statement;
    },
    batch: async () => [],
  };
  const withDocs = new GroupAgent({}, { SESSION_BUCKET: fakeR2(), DASHBOARD_GROUPS: `${PUBLIC}` } as any, {
    log: (...args) => docLogs.push(args),
    documents: { store: new CloudDocumentStore(docSql), act: async () => ({}), parsePdf: async () => [] },
  });
  const file = groupMsg(74, "正文", { message: [{ type: "file", data: { file: "notes.txt", file_id: "f1", file_size: 12 } }] });
  assert.equal((await withDocs.fetch(ingestReq(file))).status, 503);
  assert.deepEqual(docLogs.filter(line => line[0] === "group_ingest_failed").map(line => line[1]), [
    { role: "user", stage: "documents", name: "D1Error", code: "D1_ERROR" },
  ]);

  const row = entriesFromEvent(groupMsg(75, "正文不要进日志"), WHEN)[0];
  const reject = async (stage: "pseudonym" | "dashboard") => {
    const sql: SqlDb = {
      prepare: (text: string) => {
        const statement = {
          bind: () => statement,
          first: async () => {
            if (stage === "pseudonym") throw Object.assign(new Error("hash and 30003"), { code: "SQLITE_ERROR" });
            return { seq: 1 };
          },
          all: async () => [],
          run: async () => {
            if (stage === "dashboard" && text.startsWith("INSERT INTO dashboard_messages")) throw Object.assign(new Error("row text 30003"), { code: "SQLITE_CONSTRAINT" });
            return { changes: 1 };
          },
        } as SqlStatement;
        return statement;
      },
      batch: async () => [],
    };
    const ingest = new GroupIngest({ sql, bucket: new MemorySegmentBucket(), secret: SECRET, dashboardGroups: [PUBLIC] });
    await assert.rejects(ingest.ingest([row]), (error: unknown) => {
      const fields = ingestFailureLog(error, "user");
      assert.equal(fields.stage, stage);
      assert.equal(fields.code, stage === "pseudonym" ? "SQLITE_ERROR" : "SQLITE_CONSTRAINT");
      return true;
    });
  };
  await reject("pseudonym");
  await reject("dashboard");

  const dumped = JSON.stringify({ logs, segmentLogs, entryLogs, docLogs });
  for (const secret of ["这段原文不能出现", "正文不要进日志", "notes.txt", "30003", String(PUBLIC), String(ASKER)]) {
    assert.equal(dumped.includes(secret), false, secret);
  }
});

test("a failed bot archive is logged with stage and code and the answer still finishes (#1018)", async () => {
  const { createFauxCore, fauxAssistantMessage, fauxText } = await import("@earendil-works/pi-ai/providers/faux");
  const faux = createFauxCore({ models: [{ id: "scripted", contextWindow: 128_000 }] });
  faux.setResponses([fauxAssistantMessage(fauxText("这是回答"))]);
  const logs: unknown[][] = [];
  const works: Promise<unknown>[] = [];
  const object = new GroupAgent({ waitUntil: p => { works.push(p); } }, { DB: fakeD1(migrated(true)), DASHBOARD_PSEUDONYM_SECRET: SECRET, DASHBOARD_GROUPS: `${PUBLIC}` } as any, {
    streamFn: faux.streamSimple, secrets: { get: () => "k" },
    deliver: async () => "sent",
    log: (...args) => logs.push(args),
    sessionBucket: {
      head: async () => null,
      putIfAbsent: async () => "stored" as const,
      get: async () => null,
      list: async () => { throw Object.assign(new Error("30003 in the archive error"), { name: "SessionObjectError", code: "checksum-mismatch" }); },
    },
  });
  const res = await object.fetch(new Request("https://group-agent/turn", { method: "POST", body: JSON.stringify({ groupId: String(PUBLIC), turnId: "81", question: "问题", userId: String(ASKER) }) }));
  assert.equal(res.status, 202);
  await Promise.all(works);
  const failed = logs.filter(line => line[0] === "group_ingest_failed").map(line => line[1]);
  assert.deepEqual(failed, [{ role: "bot", stage: "segment", name: "SessionObjectError", code: "checksum-mismatch" }]);
  assert.equal(JSON.stringify(failed).includes(String(ASKER)), false);
  assert.equal(JSON.stringify(failed).includes("30003"), false);
  assert.ok(logs.some(line => line[0] === "group_delivery"));
});
