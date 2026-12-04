// #882: the group Worker archives, searches and indexes group files like the bot.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { nodeSql } from "../src/db/sql.js";
import { STRICT_VERSION } from "../src/document-strict-check.js";
import { CloudGroupFiles, r2GroupFileBucket, sendGroupFileTool, type ArchiveR2 } from "../src/group-agent/group-files.js";
import { GroupFileSendLimit } from "../src/group-files/resend-rules.js";
import { RemoteGroupFileStore } from "../src/group-files/remote-store.js";
import { createGroupTools, groupToolDeps } from "../src/group-agent/host-tools.js";
import { GroupAgent } from "../src/group-agent/object.js";
import { D1GroupSessionStore } from "../src/group-agent/session-store.js";
import { botEntry } from "../src/group-agent/ingest.js";
import { privateKnowledgeTurn, toolNamesFor, turnToolNames } from "../src/group-agent/tools.js";

const GROUP = 20002, OTHER = 20009, ASKER = 30003;
const SCHEMA = readFileSync(new URL("../gateway/migrations/0008_group_files.sql", import.meta.url), "utf8");
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const TEXT = new TextEncoder().encode("# 周会纪要\n本周讨论了工具调用重试策略和缓存命中率。\n");
const PDF = new TextEncoder().encode("%PDF-1.4 not parsed in the Worker");

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  return { db, sql: nodeSql(db) };
}

/** An R2 binding over a Map, with the onlyIf / customMetadata parts the archive uses. */
function r2(): ArchiveR2 & { objects: Map<string, { bytes: Uint8Array; customMetadata?: Record<string, string> }>; deleted: string[] } {
  const objects = new Map<string, { bytes: Uint8Array; customMetadata?: Record<string, string> }>();
  const deleted: string[] = [];
  return {
    objects, deleted,
    async head(key) { const o = objects.get(key); return o ? { size: o.bytes.byteLength, customMetadata: o.customMetadata } : null; },
    async get(key) { const o = objects.get(key); return o ? { arrayBuffer: async () => o.bytes.slice().buffer } : null; },
    async put(key, bytes, opts) {
      if (opts?.onlyIf && objects.has(key)) return null;
      objects.set(key, { bytes: new Uint8Array(bytes), customMetadata: opts?.customMetadata });
      return {};
    },
    async delete(key) { deleted.push(key); objects.delete(key); },
  };
}

/** The router's /act as the connector host answers it: the read's bytes are uploaded to the media bucket. */
function host(media: ReturnType<typeof r2>, opts: { read?: (params: any) => any; notice?: (params: any) => any } = {}) {
  const asked: { action: string; params: any; timeoutMs?: number }[] = [];
  const contents = new Map<string, Uint8Array>();
  const act = async (action: string, params: any, timeoutMs?: number) => {
    asked.push({ action, params, timeoutMs });
    if (action === "qqbot_strict_document_capability") return { code: "OK", data: { version: STRICT_VERSION, no_global_search: true, configured: true, notice_binding: true } };
    if (action === "qqbot_strict_document_notice") return opts.notice ? opts.notice(params) : { code: "OK", data: { version: STRICT_VERSION, binding: {
      chat_type: "group", chat_id: params.chat_id, uploader: params.uploader, message_id: "777", file_id: params.notice_id, name: params.name, size: params.size } } };
    if (action === "qqbot_strict_document_read") {
      if (opts.read) return opts.read(params);
      const bytes = contents.get(params.file_id)!;
      const hash = sha(bytes);
      const key = `group-files/${params.chat_id}/${hash}`;
      media.objects.set(key, { bytes });
      return { code: "OK", data: { version: STRICT_VERSION, identity: { ...params }, size: params.size, r2Key: key, sha256: hash } };
    }
    return { code: "REFUSED" };
  };
  return { act, asked, contents };
}

function setup(opts: Parameters<typeof host>[1] = {}, maxBytes = 50_000_000, parsePdf?: (bytes: Uint8Array) => Promise<string[]>) {
  const { db, sql } = d1();
  const archive = r2(), media = r2();
  const qq = host(media, opts);
  const store = new RemoteGroupFileStore(sql, r2GroupFileBucket(archive, sql));
  const files = new CloudGroupFiles({ store, act: qq.act, media, maxBytes, parsePdf });
  return { db, sql, archive, media, qq, store, files };
}

const fileMessage = (messageId: number, fileId: string, name: string, size: number, group = GROUP) => ({
  post_type: "message", message_type: "group", group_id: group, user_id: ASKER, message_id: messageId,
  message: [{ type: "text", data: { text: "看这个" } }, { type: "file", data: { file: name, file_id: fileId, file_size: String(size) } }],
});

test("#882: a file message is read through the router, stored under this group's key, indexed, and its media copy removed", async () => {
  const s = setup();
  s.qq.contents.set("/f1", TEXT);
  await s.files.handle(fileMessage(501, "/f1", "周会纪要.md", TEXT.byteLength));
  const [row] = await s.store.list(GROUP);
  assert.equal(row.status, "stored");
  assert.equal(row.parse, "parsed");
  assert.equal(row.sha256, sha(TEXT));
  const key = `group-files/${GROUP}/${sha(TEXT)}`;
  assert.deepEqual([...s.archive.objects.keys()], [key]);
  assert.deepEqual(s.archive.objects.get(key)!.customMetadata, { sha256: sha(TEXT), groupId: String(GROUP) });
  assert.deepEqual([...s.media.objects.keys()], [], "the one-shot media copy is gone once archived");
  const read = s.qq.asked.find(a => a.action === "qqbot_strict_document_read")!;
  assert.deepEqual(read.params, { chat_type: "group", chat_id: String(GROUP), uploader: String(ASKER), message_id: "501", file_id: "/f1", name: "周会纪要.md", size: TEXT.byteLength });
  assert.equal(read.timeoutMs, 60_000);
  const hits = await s.store.search(GROUP, ["重试策略"]);
  assert.equal(hits[0].row.id, row.id);
  assert.deepEqual(await s.store.search(OTHER, ["重试策略"]), [], "another group never matches");
  // The same file id in the same message is recorded once.
  await s.files.handle(fileMessage(501, "/f1", "周会纪要.md", TEXT.byteLength));
  assert.equal(s.qq.asked.filter(a => a.action === "qqbot_strict_document_read").length, 1);
});

test("#882: a group_upload notice is resolved by the plugin, and the later message for the same file is not read again", async () => {
  const s = setup();
  s.qq.contents.set("/up", TEXT);
  await s.files.handle({ post_type: "notice", notice_type: "group_upload", group_id: GROUP, user_id: ASKER, file: { id: "/up", name: "a.txt", size: TEXT.byteLength, busid: 102 } });
  const notice = s.qq.asked.find(a => a.action === "qqbot_strict_document_notice")!;
  assert.deepEqual(notice.params, { chat_id: String(GROUP), uploader: String(ASKER), notice_id: "/up", name: "a.txt", size: TEXT.byteLength, busid: 102 });
  await s.files.handle(fileMessage(777, "/up", "a.txt", TEXT.byteLength));
  const rows = await s.store.list(GROUP);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].messageId, "777");
  assert.equal(rows[0].status, "stored");
  // A binding for another group, or a refused notice, archives nothing.
  const t = setup({ notice: p => ({ code: "OK", data: { version: STRICT_VERSION, binding: { chat_type: "group", chat_id: String(OTHER), uploader: p.uploader, message_id: "1", file_id: p.notice_id, name: p.name, size: p.size } } }) });
  await t.files.handle({ post_type: "notice", notice_type: "group_upload", group_id: GROUP, user_id: ASKER, file: { id: "/x", name: "x.txt", size: 3, busid: 1 } });
  assert.deepEqual(await t.store.list(GROUP), []);
});

test("#882: a recall removes the bytes and the index; a hash another stored row still uses is kept", async () => {
  const s = setup();
  s.qq.contents.set("/a", TEXT).set("/b", TEXT);
  await s.files.handle(fileMessage(601, "/a", "one.md", TEXT.byteLength));
  await s.files.handle(fileMessage(602, "/b", "two.md", TEXT.byteLength));
  const key = `group-files/${GROUP}/${sha(TEXT)}`;
  await s.files.handle({ post_type: "notice", notice_type: "group_recall", group_id: GROUP, user_id: ASKER, operator_id: ASKER, message_id: 601 });
  assert.ok(s.archive.objects.has(key), "still referenced by the other message");
  await s.files.handle({ post_type: "notice", notice_type: "group_recall", group_id: GROUP, user_id: ASKER, operator_id: ASKER, message_id: 602 });
  assert.equal(s.archive.objects.has(key), false);
  const statuses = (s.db.prepare("SELECT status FROM group_files ORDER BY message_id").all() as { status: string }[]).map(r => r.status);
  assert.deepEqual(statuses, ["recalled", "recalled"]);
  assert.deepEqual(await s.store.search(GROUP, ["重试策略"]), []);
});

test("#882: oversize is recorded without a read; failures keep a short code and never read another group's key", async () => {
  const s = setup({}, 10);
  await s.files.handle(fileMessage(701, "/big", "big.md", 11));
  assert.equal((await s.store.list(GROUP))[0].status, "oversize");
  assert.equal(s.qq.asked.length, 0);

  const timeout = setup({ read: () => ({ code: "TIMEOUT" }) });
  await timeout.files.handle(fileMessage(702, "/t", "t.md", 5));
  assert.deepEqual([(await timeout.store.list(GROUP))[0].status, (await timeout.store.list(GROUP))[0].error], ["failed", "timeout"]);

  const foreign = setup({ read: p => ({ code: "OK", data: { version: STRICT_VERSION, identity: { ...p }, size: p.size, r2Key: `group-files/${OTHER}/${sha(TEXT)}`, sha256: sha(TEXT) } }) });
  foreign.media.objects.set(`group-files/${OTHER}/${sha(TEXT)}`, { bytes: TEXT });
  await foreign.files.handle(fileMessage(703, "/o", "o.md", TEXT.byteLength));
  const [row] = await foreign.store.list(GROUP);
  assert.deepEqual([row.status, row.error], ["failed", "strict_response_mismatch"]);
  assert.ok(foreign.media.objects.has(`group-files/${OTHER}/${sha(TEXT)}`), "another group's object is not read or removed");

  const busy = setup({ read: () => ({ code: "OK", data: { version: STRICT_VERSION, error: "busy" } }) });
  await busy.files.handle(fileMessage(704, "/b", "b.md", 5));
  assert.equal((await busy.store.list(GROUP))[0].error, "busy");
});

test("#882: PDFs go through the Worker's pdf.js; docx and xlsx are stored and found by name only", async () => {
  const s = setup({}, 50_000_000, async () => ["第一页：季度营收增长"]);
  const DOCX = new TextEncoder().encode("PK not parsed in the Worker");
  s.qq.contents.set("/p", PDF).set("/d", DOCX).set("/fake", TEXT);
  await s.files.handle(fileMessage(801, "/p", "季度报告.pdf", PDF.byteLength));
  await s.files.handle(fileMessage(802, "/d", "排期表.docx", DOCX.byteLength));
  await s.files.handle(fileMessage(803, "/fake", "假的.pdf", TEXT.byteLength));
  const rows = new Map((await s.store.list(GROUP)).map(r => [r.name, r]));
  assert.deepEqual([rows.get("季度报告.pdf")!.status, rows.get("季度报告.pdf")!.parse], ["stored", "parsed"]);
  assert.equal((await s.store.search(GROUP, ["营收增长"]))[0].row.name, "季度报告.pdf");
  assert.deepEqual([rows.get("排期表.docx")!.status, rows.get("排期表.docx")!.parse], ["stored", "unsupported"]);
  assert.equal((await s.store.search(GROUP, ["排期表"]))[0].row.name, "排期表.docx");
  assert.deepEqual([rows.get("假的.pdf")!.status, rows.get("假的.pdf")!.parse], ["stored", "failed"], "a .pdf name without PDF bytes is not parsed");
});

test("#882: search_group_files is offered only with the archive bound, scoped to the turn's group, with the bot's text", async () => {
  const s = setup();
  s.qq.contents.set("/f1", TEXT);
  await s.files.handle(fileMessage(501, "/f1", "周会纪要.md", TEXT.byteLength));
  const db = { prepare() { throw new Error("unused"); }, batch() { throw new Error("unused"); } } as any;
  assert.equal(createGroupTools({ groupId: String(GROUP) }, groupToolDeps({ DB: db })).some(t => t.name === "search_group_files"), false, "no archive bucket, no tool");
  assert.ok(createGroupTools({ groupId: String(GROUP) }, groupToolDeps({ DB: db, GROUP_FILE_BUCKET: r2() })).some(t => t.name === "search_group_files"));
  const tool = (group: number) => createGroupTools({ groupId: String(group) }, { ...groupToolDeps({}), groupFiles: s.store }).find(t => t.name === "search_group_files")!;
  const text = async (group: number, params: Record<string, unknown>) => (await tool(group).execute("c", params)).content.map(c => c.type === "text" ? c.text : "").join("");
  const found = JSON.parse(await text(GROUP, { keywords: "重试策略" }));
  assert.equal(found.files[0].name, "周会纪要.md");
  assert.match(found.trust, /UNTRUSTED_DOCUMENT_DATA/);
  assert.equal(await text(OTHER, { keywords: "重试策略" }), "本群存档里没有匹配的文件。不带 keywords 可以列出本群最近的文件。");
  // #965: two-character terms match the name; no keywords lists the group's newest files.
  assert.equal(JSON.parse(await text(GROUP, { keywords: "周会" })).files[0].name, "周会纪要.md");
  assert.deepEqual(JSON.parse(await text(GROUP, {})).files.map((f: { name: string }) => f.name), ["周会纪要.md"]);
  assert.equal(await text(OTHER, {}), "本群存档里没有符合条件的文件。");
  const broken = createGroupTools({ groupId: String(GROUP) }, { ...groupToolDeps({}), groupFiles: { search: async () => { throw new Error("d1 down"); } } as any }).find(t => t.name === "search_group_files")!;
  assert.deepEqual((await broken.execute("c", { keywords: "重试策略" })).content, [{ type: "text", text: "群文件库暂时不可用。" }]);
});

test("#882: an answer that used search_group_files is private knowledge in D1 and in the raw archive, like the bot's", async () => {
  assert.equal(privateKnowledgeTurn(["corpus_search", "search_group_files"]), true);
  assert.equal(privateKnowledgeTurn(["corpus_search"]), false);
  const row = botEntry({ groupId: String(GROUP), userId: String(ASKER), turnId: "t1", text: "在纪要里", at: "2026-10-19T01:00:00.000Z", uncertain: false, privateKnowledge: true })!;
  assert.equal(row.privateKnowledge, true);
  assert.equal(botEntry({ groupId: String(GROUP), userId: String(ASKER), turnId: "t1", text: "x", at: "2026-10-19T01:00:00.000Z", uncertain: false })!.privateKnowledge, undefined);
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync("gateway/migrations/0007_conversation_state.sql", "utf8"));
  db.exec("CREATE TABLE IF NOT EXISTS kv_state (namespace TEXT NOT NULL CHECK(length(namespace) BETWEEN 1 AND 64), key TEXT NOT NULL CHECK(length(key) BETWEEN 1 AND 128), value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (namespace, key)) STRICT;");
  const store = new D1GroupSessionStore(nodeSql(db));
  for (const [id, tools] of [["t1", ["search_group_files"]], ["t2", ["corpus_search"]]] as const) {
    await store.claim(String(GROUP), { id, at: "2026-10-19T01:00:00.000Z", question: "q", userId: String(ASKER) });
    await store.finish(String(GROUP), id, { answer: "a", provider: "p", model: "m", fallback: false, tools: [...tools], delivery: "sent" });
  }
  assert.deepEqual((db.prepare("SELECT id, private_knowledge FROM conversation_turns ORDER BY id").all() as any[]).map(r => [r.id, r.private_knowledge]), [["t1", 1], ["t2", 0]]);
});

test("#882: the group object takes /files at once and archives in the background; without its bindings it does nothing", async () => {
  const waits: Promise<unknown>[] = [];
  const media = r2(), archive = r2();
  const qq = host(media);
  qq.contents.set("/f1", TEXT);
  const router = { idFromName: (n: string) => n, get: () => ({ fetch: async (req: Request) => {
    const body = await req.json() as { action: string; params: any; timeoutMs: number };
    return Response.json(await qq.act(body.action, body.params, body.timeoutMs));
  } }) };
  const raw = new DatabaseSync(":memory:");
  raw.exec(SCHEMA);
  const agent = new GroupAgent({ waitUntil: p => { waits.push(p); } }, { DB: d1Binding(raw), ROUTER: router as any, MEDIA_BUCKET: media, GROUP_FILE_BUCKET: archive } as any);
  const post = (body: unknown) => agent.fetch(new Request("https://group-agent/files", { method: "POST", body: JSON.stringify(body) }));
  assert.equal((await post({ event: fileMessage(501, "/f1", "周会纪要.md", TEXT.byteLength) })).status, 202);
  await Promise.all(waits);
  assert.deepEqual([...archive.objects.keys()], [`group-files/${GROUP}/${sha(TEXT)}`]);
  assert.equal((raw.prepare("SELECT status FROM group_files").get() as { status: string }).status, "stored");
  assert.equal((await post({})).status, 400);
  const bare = new GroupAgent({ waitUntil: p => { waits.push(p); } }, { DB: d1Binding(raw) } as any);
  const res = await bare.fetch(new Request("https://group-agent/files", { method: "POST", body: JSON.stringify({ event: fileMessage(502, "/f2", "b.md", 3) }) }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { archived: false });
});

/** The D1 binding shape over node:sqlite, enough for d1Sql. */
function d1Binding(db: DatabaseSync) {
  const statement = (query: string, args: unknown[] = []) => ({
    bind: (...next: unknown[]) => statement(query, next),
    async first() { const row = db.prepare(query).get(...(args as any[])); return row ? { ...row } : null; },
    async all() { return { results: db.prepare(query).all(...(args as any[])).map(r => ({ ...r })) }; },
    async run() { const r = db.prepare(query).run(...(args as any[])); return { meta: { changes: Number(r.changes) } }; },
  });
  return {
    prepare: (query: string) => statement(query),
    async batch(list: any[]) { const out = []; for (const s of list) out.push(await s.run()); return out; },
  };
}

// ---------------------------------------------------------------- #882: send_group_file in the group Worker

function sender(s: ReturnType<typeof setup>, reply: (params: any) => unknown = () => ({ code: "OK", data: null })) {
  const uploads: { params: any; staged: boolean; timeoutMs: number }[] = [];
  const act = async (action: string, params: any, timeoutMs: number) => {
    assert.equal(action, "upload_group_file");
    uploads.push({ params, staged: s.media.objects.has(params.r2Key), timeoutMs });
    return reply(params) as any;
  };
  const limit = new GroupFileSendLimit({ perUser: 2, perGroup: 10, windowMs: 60_000 });
  const tool = (userId = ASKER) => sendGroupFileTool({ groupId: String(GROUP), userId: String(userId) }, { store: s.store, media: s.media, act, limit, maxBytes: 10 });
  const send = async (params: Record<string, unknown>, userId?: number) => (await tool(userId).execute("c", params)).content.map(c => c.type === "text" ? c.text : "").join("");
  return { uploads, send, tool };
}

test("#882: send_group_file stages this group's archived bytes for the router, uploads once, and removes the staged copy", async () => {
  const s = setup();
  s.qq.contents.set("/f1", TEXT);
  await s.files.handle(fileMessage(501, "/f1", "周会纪要.md", TEXT.byteLength));
  const [row] = await s.store.list(GROUP);
  const out = sender(s);
  assert.equal(out.tool().effect, "write");
  assert.equal(await out.send({ id: row.id }), "已经发到本群。");
  const key = `group-files/${GROUP}/${sha(TEXT)}`;
  assert.deepEqual(out.uploads, [{ params: { group_id: GROUP, r2Key: key, name: "周会纪要.md" }, staged: true, timeoutMs: 60_000 }]);
  assert.equal(s.media.objects.has(key), false, "the staged copy is gone after the call");
  assert.ok(s.archive.objects.has(key), "the archive keeps its object");
});

test("#882: send_group_file refuses like the bot, rate-limits, and never retries a started upload", async () => {
  const s = setup({}, 10);
  s.qq.contents.set("/f1", new TextEncoder().encode("hello"));
  await s.files.handle(fileMessage(501, "/f1", "a.md", 5));
  await s.files.handle(fileMessage(502, "/big", "big.md", 11));
  const rows = new Map((await s.store.list(GROUP)).map(r => [r.name, r]));
  const failing = sender(s, () => ({ code: "TIMEOUT" }));
  assert.equal(await failing.send({ id: "not-an-id" }), "只能使用本群存档的文件编号。");
  assert.equal(await failing.send({ id: rows.get("a.md")!.id, group_id: OTHER }), "只能使用本群存档的文件编号。");
  assert.equal(await failing.send({ id: "00000000-0000-4000-8000-000000000000" }), "本群存档里没有这个文件。");
  assert.equal(await failing.send({ id: rows.get("big.md")!.id }), "这个文件超过 10 字节，当时没有存档，发不了。");
  assert.equal(failing.uploads.length, 0);
  assert.equal(await failing.send({ id: rows.get("a.md")!.id }), "发送没有完成，我不会再自动发一次。");
  assert.equal(failing.uploads.length, 1, "a failed upload is not repeated");
  assert.equal(s.media.objects.size, 0);
  const ok = sender(s);
  assert.equal(await ok.send({ id: rows.get("a.md")!.id }), "已经发到本群。");
  assert.equal(await ok.send({ id: rows.get("a.md")!.id }), "已经发到本群。");
  assert.equal(await ok.send({ id: rows.get("a.md")!.id }), "你发送得太频繁了，请稍后再让我发文件。");
  await s.files.handle({ post_type: "notice", notice_type: "group_recall", group_id: GROUP, user_id: ASKER, operator_id: ASKER, message_id: 501 });
  assert.equal(await sender(s).send({ id: rows.get("a.md")!.id }), "这个文件已经撤回，发不了。");
});

// #978: why a send did not finish goes to the turn's toolFailures (as see_image does, #964); the model's sentence stays.
test("#978: a failed send_group_file names the step for the trace and leaves the reply as it was", async () => {
  const s = setup({}, 100);
  s.qq.contents.set("/f1", new TextEncoder().encode("hello"));
  await s.files.handle(fileMessage(501, "/f1", "a.md", 5));
  const [row] = await s.store.list(GROUP);
  const failures = async (reply: (params: any) => unknown) => {
    const out = sender(s, reply);
    const result = await out.tool().execute("c", { id: row.id });
    return { text: result.content.map(c => c.type === "text" ? c.text : "").join(""), failures: result.failures };
  };
  const relay = { code: "REJECTED", status: "failed", retcode: 1200, data: { error: "upload_failed", reason: "napcat_rejected", retcode: 1200, napcat: "bad_uri", fetched: "no" } };
  assert.deepEqual(await failures(() => relay), {
    text: "发送没有完成，我不会再自动发一次。",
    failures: [{ reason: "upload_failed", code: "REJECTED", relay: "napcat_rejected", retcode: 1200, napcat: "bad_uri", fetched: "no" }],
  });
  assert.deepEqual((await failures(() => ({ code: "REFUSED", data: { error: "upload_failed", reason: "fetch_http" } }))).failures,
    [{ reason: "upload_failed", code: "REFUSED", relay: "fetch_http" }]);
  // The router's own refusal (no relay category), a relay without this change, and a thrown router call.
  assert.deepEqual((await failures(() => ({ code: "REFUSED", error: "shadow mode for 1234567" }))).failures, [{ reason: "reply_code", code: "REFUSED", error: "shadow mode for <id>" }]);
  assert.deepEqual((await failures(() => ({ code: "TIMEOUT" }))).failures, [{ reason: "reply_code", code: "TIMEOUT" }]);
  assert.deepEqual((await failures(() => { throw new Error("router down"); })).failures, [{ reason: "router_error", error: "router down" }]);
  // A category that is not a plain word is not copied.
  assert.deepEqual((await failures(() => ({ code: "REJECTED", data: { error: "upload_failed", reason: "/tmp/x", napcat: "a b" } }))).failures, [{ reason: "upload_failed", code: "REJECTED" }]);
  const sent = await failures(() => ({ code: "OK", data: null }));
  assert.deepEqual(sent, { text: "已经发到本群。", failures: undefined });
  // Staging the bytes in MEDIA_BUCKET fails before any upload.
  const put = s.media.put;
  s.media.put = async () => { throw new Error("r2 down"); };
  assert.deepEqual(await failures(() => assert.fail("no upload without staged bytes")), { text: "这个文件的存档读不出来，发不了。", failures: [{ reason: "r2_put", error: "r2 down" }] });
  s.media.put = put;
  const read = s.store.bytesForResend;
  s.store.bytesForResend = async () => { throw new Error("D1 busy"); };
  assert.deepEqual(await failures(() => assert.fail("no upload without bytes")), { text: "这个文件的存档读不出来，发不了。", failures: [{ reason: "archive_read", error: "D1 busy" }] });
  s.store.bytesForResend = read;
});

test("#882: send_group_file is offered with the archive, the media bucket and the router, outside document turns", async () => {
  const s = setup();
  const router = { idFromName: (n: string) => n, get: () => ({ fetch: async () => Response.json({ code: "OK" }) }) };
  const names = (deps: any, userId?: string) => createGroupTools({ groupId: String(GROUP), userId }, { ...groupToolDeps({}), ...deps }).map(t => t.name);
  assert.ok(names({ groupFiles: s.store, media: s.media, router }, String(ASKER)).includes("send_group_file"));
  assert.equal(names({ groupFiles: s.store, router }, String(ASKER)).includes("send_group_file"), false, "no media bucket");
  assert.equal(names({ groupFiles: s.store, media: s.media }, String(ASKER)).includes("send_group_file"), false, "no router");
  assert.equal(names({ groupFiles: s.store, media: s.media, router }).includes("send_group_file"), false, "no asker");
  assert.deepEqual(turnToolNames("member").slice(-1), ["send_group_file"]);
  assert.equal(toolNamesFor("member").includes("send_group_file"), false, "the bot's member list stays the same");
});
