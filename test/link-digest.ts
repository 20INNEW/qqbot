// #1333: a link is read once. Normalizing, the 30-day store, web_fetch answering from it, the digest and the report line.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { nodeSql } from "../src/db/sql.js";
import { digestKey, isDigestListingUrl, linkDigestKey, normalizeLinkUrl } from "../src/link-digest/normalize.js";
import { LINK_DIGEST_TTL_MS, LinkDigestStore, REDACTED, publicSnippet } from "../src/link-digest/store.js";
import { createGroupTools, groupToolDeps } from "../src/group-agent/host-tools.js";
import { readingLine } from "../src/link-digest/report-line.js";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { GroupAgent } from "../src/group-agent/object.js";
import { MemoryGroupSessionStore } from "../src/group-agent/session-store.js";
import { turnToolNames } from "../src/group-agent/tools.js";

const GROUP = "20002", OTHER = "20009";
const T0 = Date.parse("2026-10-20T04:00:00.000Z");
const SITE = "https://example.org";
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map(b => b.text ?? "").join("");

function database() {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  raw.exec(readFileSync("gateway/migrations/0075_link_digests.sql", "utf8"));
  raw.exec(`CREATE TABLE IF NOT EXISTS rate_counters (
    namespace TEXT NOT NULL CHECK(length(namespace) BETWEEN 1 AND 48),
    subject TEXT NOT NULL CHECK(length(subject) BETWEEN 1 AND 160),
    window TEXT NOT NULL CHECK(length(window) BETWEEN 1 AND 32),
    count INTEGER NOT NULL DEFAULT 0 CHECK(count >= 0),
    meta TEXT,
    expires_at INTEGER NOT NULL CHECK(expires_at >= 0),
    PRIMARY KEY (namespace, subject, window)
  ) STRICT;`);
  return raw;
}

/** A fetch that counts calls to the fetch service and answers a fixed page. */
function fetcher(page = { title: "初级工程师怎么成长", text: "正文第一段。\n正文第二段。" }) {
  const calls: string[] = [];
  const impl = (async (_url: string, init?: RequestInit) => {
    calls.push(String(JSON.parse(String(init?.body)).urls[0]));
    return new Response(JSON.stringify({ results: [page] }), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

function harness(raw: DatabaseSync, clock: { now: number }, impl: typeof fetch, question = "这篇讲了什么", group = GROUP) {
  const deps = { ...groupToolDeps({ TINYFISH_API_KEY: "tf", REPORT_SITE_URL: SITE }), sql: nodeSql(raw), fetch: impl, now: () => clock.now };
  const tools = createGroupTools({ groupId: group, userId: "30003", question }, deps);
  const tool = (name: string) => tools.find(t => t.name === name)!;
  const fetchUrl = async (url: string) => textOf(await tool("web_fetch").execute("1", { url }, undefined as never) as never);
  return { tool, fetchUrl };
}

test("#1333: spellings of one link normalize to one address; different pages stay apart", () => {
  const same = [
    "https://Example.com/Blog/post/",
    "https://www.example.com/Blog/post?utm_source=x&utm_medium=y#top",
    "HTTPS://EXAMPLE.COM:443/Blog/post?fbclid=abc",
    "http://example.com/Blog/post//",
  ].map(normalizeLinkUrl);
  assert.equal(new Set(same).size, 1);
  assert.equal(same[0], "https://example.com/Blog/post");
  // Query order does not matter; a query that selects the page does.
  assert.equal(normalizeLinkUrl("https://a.example/p?b=2&a=1"), normalizeLinkUrl("https://a.example/p?a=1&b=2"));
  assert.notEqual(normalizeLinkUrl("https://a.example/p?id=1"), normalizeLinkUrl("https://a.example/p?id=2"));
  assert.notEqual(normalizeLinkUrl("https://a.example/Post"), normalizeLinkUrl("https://a.example/post"), "the path is case sensitive");
  // X posts: twitter.com and x.com, mobile, and the share parameters are one post.
  assert.equal(normalizeLinkUrl("https://twitter.com/someone/status/1?s=20&t=abc"), "https://x.com/someone/status/1");
  assert.equal(normalizeLinkUrl("https://mobile.x.com/someone/status/1"), "https://x.com/someone/status/1");
  assert.equal(normalizeLinkUrl("https://github.com/o/r?t=1"), "https://github.com/o/r?t=1", "t is only a share parameter on X");
  // Never cached: not http(s), credentials, local or numeric hosts.
  for (const bad of ["ftp://example.com/a", "javascript:alert(1)", "https://user:pw@example.com/a", "http://localhost/a", "http://192.168.1.2/a", "http://[::1]/a", "not a url", "https://intranet/a"]) {
    assert.equal(normalizeLinkUrl(bad), undefined, bad);
  }
});

test("#1333: the key is stable, 24 hex, and a function of the normalized address only", async () => {
  const a = await linkDigestKey(normalizeLinkUrl("https://Example.com/x/?utm_source=1")!);
  assert.match(a, /^[0-9a-f]{24}$/);
  assert.equal(a, await linkDigestKey(normalizeLinkUrl("https://example.com/x")!));
  assert.notEqual(a, await linkDigestKey("https://example.com/y"));
});

test("#1333: the same link hits one stored row, expires after 30 days, and is refreshed with the old summary dropped", async () => {
  const raw = database(), clock = { now: T0 };
  const store = new LinkDigestStore(nodeSql(raw), () => clock.now);
  assert.equal(await store.fresh(GROUP, "https://example.com/post"), undefined);
  const saved = await store.save(GROUP, "https://example.com/post?utm_source=a", { title: "T", text: "body" });
  assert.ok(saved);
  assert.equal((await store.fresh(GROUP, "https://www.example.com/post/"))?.key, saved.key, "another spelling is the same row");
  assert.equal(await store.saveDigest(GROUP, "https://example.com/post", "一段话", ["要点一", "要点二"]), true);
  clock.now = T0 + LINK_DIGEST_TTL_MS - 1;
  assert.ok(await store.fresh(GROUP, "https://example.com/post"), "still fresh just before 30 days");
  clock.now = T0 + LINK_DIGEST_TTL_MS;
  assert.equal(await store.fresh(GROUP, "https://example.com/post"), undefined, "expired at 30 days");
  const again = await store.save(GROUP, "https://example.com/post", { title: "T2", text: "body2" });
  assert.equal(again?.key, saved.key);
  assert.equal(again?.title, "T2");
  assert.equal(again?.summary, "", "a refetch drops the old summary: it described the old text");
  assert.deepEqual(again?.points, []);
  assert.equal(again?.firstFetchedAt, T0);
  assert.equal(again?.expiresAt, clock.now + LINK_DIGEST_TTL_MS);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM link_digests").get()!.n, 1);
  assert.equal(await store.save(GROUP, "https://example.com/empty", { title: "", text: "" }), undefined, "an empty page is not stored");
  assert.equal(await store.saveDigest(GROUP, "https://example.com/never-fetched", "x", []), false);
});

test("#1333: the first ask fetches and stores; the second does not fetch and says it was asked before, with the digest page link", async () => {
  const raw = database(), clock = { now: T0 }, f = fetcher();
  const first = harness(raw, clock, f.impl, "这篇讲了什么");
  const fresh = await first.fetchUrl("https://example.com/post?utm_source=a");
  assert.equal(f.calls.length, 1);
  assert.match(fresh, /正文第一段/);
  assert.match(fresh, /save_link_digest/, "the model is asked to file its digest");
  assert.equal(textOf(await first.tool("save_link_digest").execute("2", { url: "https://example.com/post", summary: "讲初级工程师成长。", points: ["多写", "多问"] }, undefined as never) as never), "（已保存解读）");

  clock.now = T0 + 3_600_000;
  const second = harness(raw, clock, f.impl, "对新人有什么建议");
  const hit = await second.fetchUrl("https://www.example.com/post/#comments");
  assert.equal(f.calls.length, 1, "no second fetch");
  const key = await digestKey(GROUP, "https://example.com/post");
  assert.match(hit, /这篇之前有群友问过/);
  assert.match(hit, new RegExp(`${SITE}/digest/${key}`));
  assert.match(hit, /只针对这位提问人的具体问题补充，不要把整篇再讲一遍/);
  assert.match(hit, /讲初级工程师成长。/);
  assert.match(hit, /正文第二段/, "the stored text is what the model answers from");
  assert.doesNotMatch(hit, /save_link_digest/);

  const asks = raw.prepare("SELECT hit FROM link_digest_asks ORDER BY id").all().map(r => r.hit);
  assert.deepEqual(asks, [0, 1]);
});

test("#1333: after 30 days the link is fetched again; a failed or empty fetch stores nothing; a store failure still answers", async () => {
  const raw = database(), clock = { now: T0 }, f = fetcher();
  const h = () => harness(raw, clock, f.impl);
  await h().fetchUrl("https://example.com/post");
  clock.now = T0 + LINK_DIGEST_TTL_MS + 1;
  await h().fetchUrl("https://example.com/post");
  assert.equal(f.calls.length, 2, "expired: fetched again");

  const empty = fetcher({ title: "", text: "" });
  const e = harness(raw, clock, empty.impl);
  assert.match(await e.fetchUrl("https://example.com/empty"), /抓不到正文/);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM link_digests WHERE url LIKE '%empty'").get()!.n, 0);

  const failing = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
  assert.match(await harness(raw, clock, failing).fetchUrl("https://example.com/down"), /抓取失败/);

  const broken = new DatabaseSync(":memory:"); // no tables
  const g = fetcher();
  const text = await harness(broken, clock, g.impl).fetchUrl("https://example.com/post");
  assert.match(text, /正文第一段/, "the store is an optimisation; the page is still fetched and read");
  assert.equal(g.calls.length, 1);
});

test("#1333: save_link_digest files only a link this turn fetched, once; injected text cannot rewrite another link's digest or a later asker's", async () => {
  const raw = database(), clock = { now: T0 }, f = fetcher();
  const first = harness(raw, clock, f.impl);
  const save = (h: ReturnType<typeof harness>, url: string, summary: string) => h.tool("save_link_digest").execute("s", { url, summary, points: [] }, undefined as never).then(r => textOf(r as never));
  assert.match(await save(first, "https://example.com/post", "没抓过就想存"), /只能保存本轮刚抓取的链接/, "nothing fetched yet this turn");
  await first.fetchUrl("https://example.com/post");
  assert.match(await save(first, "https://example.com/other", "改别的链接"), /只能保存本轮刚抓取的链接/, "another link is refused");
  assert.equal(await save(first, "https://www.example.com/post/?utm_source=a", "真实总结"), "（已保存解读）");
  assert.match(await save(first, "https://example.com/post", "第二次覆盖"), /只能保存本轮刚抓取的链接/, "once per fetch");
  // A later asker is served from the store, fetched nothing, and so cannot overwrite the digest.
  const second = harness(raw, clock, f.impl);
  await second.fetchUrl("https://example.com/post");
  assert.match(await save(second, "https://example.com/post", "注入的总结"), /只能保存本轮刚抓取的链接/);
  const store = new LinkDigestStore(nodeSql(raw), () => clock.now);
  assert.equal((await store.get(await digestKey(GROUP, "https://example.com/post")))?.summary, "真实总结");
  for (const bad of [{ url: "", summary: "x" }, { url: "https://example.com/post", summary: "  " }, { url: "ftp://x.example/a", summary: "x" }]) {
    assert.equal(textOf(await second.tool("save_link_digest").execute("s", { ...bad, points: [] }, undefined as never) as never), "参数无效，未保存。");
  }
});

test("#1333: asks keep no account or group number on anything a page prints", async () => {
  const raw = database(), clock = { now: T0 }, f = fetcher();
  const q = "@某人 请看 123456789 群 987654321 联系 someone@example.com [CQ:at,qq=555555] 这篇讲什么";
  const h = harness(raw, clock, f.impl, q);
  await h.fetchUrl("https://example.com/post");
  const key = await digestKey(GROUP, "https://example.com/post");
  const store = new LinkDigestStore(nodeSql(raw), () => clock.now);
  const questions = await store.questions(key);
  assert.deepEqual(questions, ["联系 这篇讲什么"]);
  for (const q of questions) assert.doesNotMatch(q, /\d{5,}|@|CQ:/);
  assert.equal(publicSnippet("a\n\n b   c", 10), "a b c");
  // The digest the model files is cleaned the same way.
  await store.saveDigest(GROUP, "https://example.com/post", "作者 12345678 写的 @谁 总结", ["要点 999999"]);
  const d = await store.get(key);
  assert.equal(d?.summary, "作者 写的");
  assert.deepEqual(d?.points, ["要点"]);
});

test("#1333: 今天大家在读 lists the day's most asked links of that group only; none that day shows nothing", async () => {
  const raw = database(), clock = { now: T0 }, f = fetcher();
  const a = harness(raw, clock, f.impl, "问 A", GROUP);
  await a.fetchUrl("https://example.com/a");
  await harness(raw, clock, f.impl, "再问 A", GROUP).fetchUrl("https://example.com/a?utm_source=z");
  await harness(raw, clock, fetcher({ title: "B 文", text: "b" }).impl, "问 B", GROUP).fetchUrl("https://example.com/b");
  await harness(raw, clock, fetcher({ title: "别群的", text: "c" }).impl, "别群", OTHER).fetchUrl("https://example.com/other");
  const sql = nodeSql(raw);
  const line = await readingLine(sql, GROUP, "2026-10-20");
  assert.ok(line);
  assert.match(line, /^今天大家在读：/);
  assert.match(line, /初级工程师怎么成长（2 次）/);
  assert.match(line, /B 文/);
  assert.doesNotMatch(line, /别群的|other/, "another group's links never appear");
  assert.ok(line.indexOf("初级工程师") < line.indexOf("B 文"), "most asked first");
  assert.equal(await readingLine(sql, GROUP, "2026-10-21"), undefined, "a day without links has no line");
  assert.equal(await readingLine({ prepare() { throw new Error("no table"); } } as never, GROUP, "2026-10-20"), undefined, "a read failure never blocks the report");
});

test("#1333: the numbers to watch are countable: asks, fetches, cache hits, new pages, views", async () => {
  const raw = database(), clock = { now: T0 }, f = fetcher();
  await harness(raw, clock, f.impl).fetchUrl("https://example.com/a");
  await harness(raw, clock, f.impl).fetchUrl("https://example.com/a");
  await harness(raw, clock, f.impl).fetchUrl("https://example.com/a");
  const store = new LinkDigestStore(nodeSql(raw), () => clock.now);
  const key = await digestKey(GROUP, "https://example.com/a");
  await store.recordView(key, "2026-10-20");
  await store.recordView(key, "2026-10-20");
  assert.deepEqual(await store.stats("2026-10-20", "2026-10-26"), { asks: 3, fetches: 1, cacheHits: 2, newPages: 1, views: 2 });
  assert.deepEqual(await store.stats("2026-10-27", "2026-11-02"), { asks: 0, fetches: 0, cacheHits: 0, newPages: 0, views: 0 });
});

test("#1333 end to end: two members ask about the same link through the group agent; the page is fetched once, the second answer is told it was asked before", async () => {
  const raw = database(), f = fetcher();
  const key = await digestKey(GROUP, "https://example.com/post");
  const pageLink = `${SITE}/digest/${key}`;
  const seen: string[] = [];
  const faux = createFauxCore({ models: [{ id: "scripted", contextWindow: 128_000 }] });
  faux.setResponses([
    // Turn 1: fetch, then file the digest, then answer.
    fauxAssistantMessage(fauxToolCall("web_fetch", { url: "https://Example.com/post/?utm_source=a" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("save_link_digest", { url: "https://example.com/post", summary: "讲初级工程师成长。", points: ["多写", "多问"] }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxText("这篇讲初级工程师怎么成长。")),
    // Turn 2: fetch the same link spelled differently; the tool result decides the answer.
    fauxAssistantMessage(fauxToolCall("web_fetch", { url: "https://www.example.com/post#top" }), { stopReason: "toolUse" }),
    (context) => { seen.push(JSON.stringify(context.messages)); return fauxAssistantMessage(fauxText("这篇之前有群友问过，完整解读在这里。")); },
  ]);
  const toolDeps = { ...groupToolDeps({ TINYFISH_API_KEY: "tf", REPORT_SITE_URL: SITE }), sql: nodeSql(raw), fetch: f.impl };
  const agent = new GroupAgent({}, {}, { store: new MemoryGroupSessionStore(), streamFn: faux.streamSimple, secrets: { get: () => "synthetic-key" }, toolDeps });
  const one = await agent.turn({ groupId: GROUP, turnId: "t1", question: "这篇讲了什么", userId: "30003", at: "2026-10-20T04:00:00.000Z" });
  assert.deepEqual(one.tools, ["web_fetch", "save_link_digest"]);
  assert.equal(f.calls.length, 1);
  const two = await agent.turn({ groupId: GROUP, turnId: "t2", question: "对新人有什么建议", userId: "30004", at: "2026-10-20T05:00:00.000Z" });
  assert.deepEqual(two.tools, ["web_fetch"]);
  assert.equal(f.calls.length, 1, "the second ask did not fetch the page");
  assert.match(seen[0], /这篇之前有群友问过/);
  assert.ok(seen[0].includes(pageLink), "the tool result carries the digest page link");
  assert.match(two.text, /之前有群友问过/);
  assert.ok(turnToolNames("member").includes("save_link_digest"));
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM link_digest_asks WHERE hit = 1").get()!.n, 1);
});

test("#1333 round 3: a link that carries a token is never cached, keyed, shown or searched; the page is fetched every time", async () => {
  const dirty = "https://docs.example.com/share/abc?token=SECRET123&sig=XYZ789&utm_source=x";
  const names = ["token", "key", "signature", "access_token", "auth", "code", "X-Amz-Signature", "api_key", "refresh_token", "authToken", "pw", "pass", "pwd", "password"];
  for (const name of names) assert.equal(normalizeLinkUrl(`https://a.example/p?${name}=SECRET&id=7`), undefined, name);
  // A token nested in a link= value, and a credential-shaped value under an innocent name.
  assert.equal(normalizeLinkUrl("https://a.example/go?link=" + encodeURIComponent("https://b.example/doc?authToken=SECRET&id=1")), undefined);
  assert.equal(normalizeLinkUrl("https://a.example/go?link=" + encodeURIComponent("https://user:pw@b.example/doc")), undefined);
  assert.equal(normalizeLinkUrl("https://a.example/p?x=eyJhbGciOi.eyJzdWIiOi.abc"), undefined);
  assert.equal(normalizeLinkUrl("https://a.example/go?link=" + encodeURIComponent("https://b.example/doc?id=1")), "https://a.example/go?link=https%3A%2F%2Fb.example%2Fdoc%3Fid%3D1", "a plain nested link stays");
  assert.equal(normalizeLinkUrl("https://a.example/p?keyword=cat&page=2&passage=3"), "https://a.example/p?keyword=cat&page=2&passage=3", "ordinary parameters stay");

  const raw = database(), clock = { now: T0 }, f = fetcher();
  const h = harness(raw, clock, f.impl);
  const first = await h.fetchUrl(dirty);
  const second = await h.fetchUrl(dirty);
  assert.equal(f.calls.length, 2, "fetched both times: the gated page is not answered from a cache");
  assert.doesNotMatch(first + second, /解读页|不用再抓|save_link_digest/);
  for (const t of ["link_digests", "link_digest_asks"]) assert.equal(raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()!.n, 0, t);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM rate_counters WHERE namespace = 'link_digest_views'").get()!.n, 0, "link_digest_views");
  // The same page without a token is a different, cacheable link and never serves the tokened ask.
  await h.fetchUrl("https://docs.example.com/share/abc");
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM link_digests").get()!.n, 1);
  const store = new LinkDigestStore(nodeSql(raw), () => clock.now);
  assert.equal(await store.fresh(GROUP, dirty), undefined);
  assert.equal(await store.save(GROUP, dirty, { title: "gated", text: "gated body" }), undefined);
  assert.equal(await store.saveDigest(GROUP, dirty, "摘要", ["a"]), false);
  assert.equal((await store.search([GROUP], "gated", 10)).length, 0);
  assert.doesNotMatch(JSON.stringify(raw.prepare("SELECT * FROM link_digests").all()), /SECRET123|XYZ789|gated/);
});

test("#1333: a block or challenge page is not stored, so the next ask fetches again", async () => {
  const pages = [
    { title: "Just a moment...", text: "Checking your browser before accessing the site. Enable JavaScript and cookies to continue." },
    { title: "", text: "403 Forbidden" },
    { title: "安全验证", text: "请完成安全验证后继续访问。" },
    { title: "Example", text: "Too many requests. Please slow down." },
    { title: "Pardon Our Interruption", text: "Request unsuccessful. Incapsula incident ID: 123-456" },
    { title: "Access to this page has been denied", text: "Press & Hold to confirm you are a human (and not a bot). Powered by PerimeterX" },
    { title: "", text: "<script src=\"https://geo.captcha-delivery.com/captcha/?initialCid=x\"></script> datadome" },
    { title: "", text: "当前环境异常，完成验证后即可继续访问。" },
    { title: "环境异常", text: "去验证" },
  ];
  for (const page of pages) {
    const raw = database(), clock = { now: T0 }, f = fetcher(page);
    const out = await harness(raw, clock, f.impl).fetchUrl("https://example.com/blocked");
    assert.match(out, /拦截页或验证页/);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM link_digests").get()!.n, 0, page.title || page.text);
    assert.doesNotMatch(out, /解读页|不用再抓/);
    await harness(raw, clock, f.impl).fetchUrl("https://example.com/blocked");
    assert.equal(f.calls.length, 2, "fetched again, not answered from a cache");
  }
  // A long real article that merely mentions a captcha is stored.
  const raw = database(), f = fetcher({ title: "How captcha works", text: "captcha ".repeat(10) + "正文。".repeat(600) });
  await harness(raw, { now: T0 }, f.impl).fetchUrl("https://example.com/captcha-article");
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM link_digests").get()!.n, 1);
});

const PNG_GROUP_ROWS = (raw: DatabaseSync) => raw.prepare("SELECT key, group_id, body, summary, points FROM link_digests ORDER BY group_id").all() as { key: string; group_id: string; body: string; summary: string; points: string }[];

test("#1333 round 2: the cache is per group; two groups asking the same link get two rows and neither is served the other's", async () => {
  const raw = database(), clock = { now: T0 }, f = fetcher();
  await harness(raw, clock, f.impl, "A 群问", GROUP).fetchUrl("https://example.com/post");
  const other = await harness(raw, clock, f.impl, "B 群问", OTHER).fetchUrl("https://example.com/post");
  assert.equal(f.calls.length, 2, "another group does not hit this group's cache");
  assert.doesNotMatch(other, /这篇之前有群友问过/);
  assert.match(await harness(raw, clock, f.impl, "A 群又问", GROUP).fetchUrl("https://example.com/post"), /这篇之前有群友问过/);
  assert.equal(f.calls.length, 2, "its own group does");
  const rows = PNG_GROUP_ROWS(raw);
  assert.deepEqual(rows.map(r => r.group_id), [GROUP, OTHER]);
  assert.notEqual(rows[0].key, rows[1].key);
  assert.equal(rows[0].key, await digestKey(GROUP, "https://example.com/post"));
  // A digest filed in one group is not written to the other's row.
  const store = new LinkDigestStore(nodeSql(raw), () => clock.now);
  assert.equal(await store.saveDigest(GROUP, "https://example.com/post", "A 的总结", []), true);
  assert.equal((await store.fresh(OTHER, "https://example.com/post"))?.summary, "");
  assert.equal(await store.fresh("20777", "https://example.com/post"), undefined);
});

test("#1333 round 2: a failed, empty or blocked refetch of an expired link clears the old text and summary; a fresh row is untouched", async () => {
  for (const [name, impl] of [
    ["failed", (async () => new Response("no", { status: 500 })) as unknown as typeof fetch],
    ["empty", fetcher({ title: "", text: "" }).impl],
    ["blocked", fetcher({ title: "Just a moment...", text: "Checking your browser before accessing. Enable JavaScript and cookies to continue" }).impl],
  ] as const) {
    const raw = database(), clock = { now: T0 }, f = fetcher();
    const store = new LinkDigestStore(nodeSql(raw), () => clock.now);
    await harness(raw, clock, f.impl).fetchUrl("https://example.com/post");
    await store.saveDigest(GROUP, "https://example.com/post", "旧总结", ["旧要点"]);
    // Still fresh: a failing fetch is never reached, and nothing is cleared.
    await harness(raw, clock, impl).fetchUrl("https://example.com/post");
    assert.equal(PNG_GROUP_ROWS(raw)[0].summary, "旧总结", `${name}: fresh row untouched`);
    clock.now = T0 + LINK_DIGEST_TTL_MS + 1;
    await harness(raw, clock, impl).fetchUrl("https://example.com/post");
    const [row] = PNG_GROUP_ROWS(raw);
    assert.deepEqual([row.body, row.summary, row.points], ["", "", "[]"], `${name}: old content is gone`);
    assert.equal(await store.fresh(GROUP, "https://example.com/post"), undefined);
    assert.equal((await store.search([GROUP], "", 10)).length, 0, `${name}: not searchable`);
  }
});

test("#1333 round 2: redaction catches numbers split by dashes", () => {
  for (const [input, expected] of [
    ["我的号 123-456-789 谢谢", "我的号 谢谢"],
    ["群 12345–6789 里", "群 里"],
    ["电话 138-0013-8000 呢", "电话 呢"],
    ["１２３４５６７", ""],
    ["1234-5 也算", "也算"],
  ]) assert.equal(publicSnippet(input, 80), expected, input);
  assert.equal(publicSnippet("版本 1.2.3 和 12-34 还在", 80), "版本 1.2.3 和 12-34 还在", "short numbers and versions stay");
});

test("#1333 round 2: a credential is replaced whole, with no readable fragment left", () => {
  const secrets = [
    "sk-proj-abcDEF123456ghiJKL789",
    "ghp_abcdefghij1234567890ABCDEFGH",
    "AKIAIOSFODNN7EXAMPLE",
    "xoxb-1234567890-abcdefghij",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123_-xyz",
    "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  ];
  for (const secret of secrets) {
    const out = publicSnippet(`请看 ${secret} 这个`, 200);
    assert.equal(out, `请看 ${REDACTED} 这个`, secret);
  }
  assert.equal(publicSnippet("Authorization: Bearer abc.def-123 结束", 200), `${REDACTED} 结束`, "header form");
  assert.equal(publicSnippet("api_key = 'hunter2hunter2' 和 password: p@ss", 200), `${REDACTED} 和 ${REDACTED}`);
  const pem = publicSnippet("-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\nabc123456789\n-----END PRIVATE KEY----- 后文", 200);
  assert.equal(pem, `${REDACTED} 后文`);
  assert.equal(publicSnippet("这是一个很长的普通中文句子 https://example.com/a/very-long-readable-path-name-here", 200), "这是一个很长的普通中文句子 https://example.com/a/very-long-readable-path-name-here", "ordinary text and links stay");
  // The same applies to what is stored: asks and the model's digest.
  const raw = database(), clock = { now: T0 }, f = fetcher();
  return harness(raw, clock, f.impl, "密钥 sk-proj-abcDEF123456ghiJKL789 怎么用").fetchUrl("https://example.com/post").then(async () => {
    const stored = raw.prepare("SELECT question FROM link_digest_asks").get() as { question: string };
    assert.equal(stored.question, `密钥 ${REDACTED} 怎么用`);
    const store = new LinkDigestStore(nodeSql(raw), () => clock.now);
    await store.saveDigest(GROUP, "https://example.com/post", "作者贴了 ghp_abcdefghij1234567890ABCDEFGH", ["token=abcd1234efgh5678"]);
    const d = await store.get(await digestKey(GROUP, "https://example.com/post"));
    assert.equal(d?.summary, `作者贴了 ${REDACTED}`);
    assert.deepEqual(d?.points, [REDACTED]);
  });
});

test("#1333 privacy (c): a nickname with spaces after @ does not survive redaction", () => {
  for (const [input, leak] of [["@小 明 同学 帮我读下这篇", /小|明|同学/], ["＠Big Bob Smith 看看", /Big|Bob|Smith/], ["请问 @张 三，这篇讲什么", /[张三]/]] as const) {
    const out = publicSnippet(input, 200);
    assert.doesNotMatch(out, leak, input);
  }
  assert.equal(publicSnippet("请问 @张 三，这篇讲什么", 200), "请问 ，这篇讲什么", "stops at punctuation");
  assert.match(publicSnippet("@小 明 https://example.com/a 讲什么", 200), /https:\/\/example\.com\/a 讲什么/, "stops at a link");
});

test("#1333 follow-up (e): concurrent asks for one link fetch the page once and share one row; only the fetcher files the digest", async () => {
  const raw = database(), clock = { now: T0 };
  let calls = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const slow = (async (...args: Parameters<typeof fetch>) => {
    calls++;
    await gate;
    return fetcher().impl(...args);
  }) as typeof fetch;
  const a = harness(raw, clock, slow, "问题甲"), b = harness(raw, clock, slow, "问题乙"), c = harness(raw, clock, slow, "问题丙");
  const all = Promise.all([a.fetchUrl("https://example.com/post?utm_source=x"), b.fetchUrl("https://www.example.com/post"), c.fetchUrl("https://example.com/post#top")]);
  await new Promise(r => setTimeout(r, 20));
  release();
  const [ra, rb, rc] = await all;
  assert.equal(calls, 1, "one request for three concurrent asks");
  for (const r of [ra, rb, rc]) assert.match(r, /正文第一段/);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM link_digests").get()!.n, 1);
  assert.deepEqual(raw.prepare("SELECT hit FROM link_digest_asks ORDER BY hit").all().map(r => r.hit), [0, 1, 1], "one fetch, two shared");
  assert.equal([ra, rb, rc].filter(r => /save_link_digest/.test(r)).length, 1, "only the asker who fetched is asked to file the digest");
  // The in-flight entry is gone afterwards; a different link or group is not held back, and a later ask is a normal cache hit.
  const d = harness(raw, clock, fetcher().impl, "问题丁");
  assert.match(await d.fetchUrl("https://example.com/post"), /这篇之前有群友问过/);
});

test("#1333 follow-up (e): a failed shared fetch fails every waiting ask and does not poison the next one", async () => {
  const raw = database(), clock = { now: T0 };
  let calls = 0;
  const failing = (async () => { calls++; await new Promise(r => setTimeout(r, 10)); throw new Error("boom"); }) as unknown as typeof fetch;
  const results = await Promise.all([harness(raw, clock, failing, "甲").fetchUrl("https://example.com/post"), harness(raw, clock, failing, "乙").fetchUrl("https://example.com/post")]);
  assert.equal(calls, 1);
  for (const r of results) assert.match(r, /抓取失败/);
  const f = fetcher();
  assert.match(await harness(raw, clock, f.impl, "丙").fetchUrl("https://example.com/post"), /正文第一段/);
  assert.equal(f.calls.length, 1);
});

test("#1566 P3 (a)(f): a long or bracketed nickname leaves no tail; an @ in a title does not swallow the words after it", () => {
  const long = publicSnippet("看 @一二三四五六七八九十甲乙丙丁 怎么说", 120);
  assert.doesNotMatch(long, /丙|丁|甲|十/, "the tail of a 14-character nickname is gone");
  assert.match(long, /^看/);
  for (const q of ["@张三(小张) 怎么看", "@张三（小张同学） 怎么看", "问 @一二三四五六七八九十甲乙丙丁(别名很长的别名) 的"]) assert.doesNotMatch(publicSnippet(q, 120), /张|三|小|别名|丙|丁/, q);
  assert.equal(publicSnippet("@dataclass 入门", 120), "入门", "the 12 characters after the @ are not eaten");
  assert.equal(publicSnippet("Python @dataclass 入门教程", 120), "Python 入门教程");
  assert.doesNotMatch(publicSnippet("@Alice Bob Carol Dave what is this", 120), /Alice|Bob|Carol|Dave/, "a spaced display name leaves no tail");
  assert.equal(publicSnippet("@user.name 的看法", 120), "的看法", "a dot inside a handle stays part of it");
});

test("#1566 P3 (e): when the asker who ran the shared fetch is stopped, the waiters fetch for themselves instead of failing", async () => {
  const raw = database(), clock = { now: T0 };
  let calls = 0;
  const controller = new AbortController();
  const impl = (async (_url: string, init?: RequestInit) => {
    calls++;
    if (calls === 1) {
      await new Promise<void>((_, reject) => { init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))); controller.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))); });
    }
    return fetcher().impl(_url, init);
  }) as unknown as typeof fetch;
  const deps = { ...groupToolDeps({ TINYFISH_API_KEY: "tf", REPORT_SITE_URL: SITE }), sql: nodeSql(raw), fetch: impl, now: () => clock.now };
  const run = (question: string, signal?: AbortSignal) => createGroupTools({ groupId: GROUP, userId: "30003", question }, deps).find(t => t.name === "web_fetch")!.execute("1", { url: "https://example.com/post" }, signal as never).then(textOf as never) as Promise<string>;
  const leader = run("甲", controller.signal);
  await new Promise(r => setTimeout(r, 10));
  const waiter = run("乙");
  await new Promise(r => setTimeout(r, 10));
  controller.abort();
  const [a, b] = await Promise.all([leader, waiter]);
  assert.match(a, /抓取失败/, "the stopped asker itself gets the failure");
  assert.match(b, /正文第一段/, "the waiter was not failed by the leader's interruption");
  assert.equal(calls, 2, "the waiter ran its own request");
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM link_digests").get()!.n, 1);
});

test("#1788: home, /blog, /notes, pages and tags are listings; a single post is not", () => {
  const listings = [
    "https://blog.example.com/",
    "https://www.blog.example.com/blog/",
    "https://Blog.Example.com/notes",
    "https://www.blog.example.com/blog/2",
    "https://blog.example.com/notes/2/",
    "https://www.blog.example.com/blog/page/2",
    "https://blog.example.com/notes/page",
    "https://www.blog.example.com/notes/tags",
    "https://blog.example.com/notes/tags/agent/",
    "https://www.blog.example.com/blog/tag/weekly",
    "https://example.com/tags/x",
    "https://www.blog.example.com/en/blog",
    "https://blog.example.com/en/notes/2",
    "https://www.blog.example.com/en",
  ];
  for (const url of listings) assert.equal(isDigestListingUrl(url), true, url);
  const articles = [
    "https://www.blog.example.com/notes/1126-antigravity-multi-agent-guide",
    "https://blog.example.com/blog/20261011---alwaysonagents/post",
    "https://www.blog.example.com/en/notes/1126-antigravity-multi-agent-guide/",
    "https://example.com/post",
    "https://example.com/blog/my-article",
    "https://blog.example.com/notes/tag-roundup",
  ];
  for (const url of articles) assert.equal(isDigestListingUrl(url), false, url);
  // www and a trailing slash are the same listing the store already keyed.
  assert.equal(normalizeLinkUrl("https://www.blog.example.com/blog/"), normalizeLinkUrl("https://blog.example.com/blog"));
});

test("#1788: an unexpired /blog or /notes row is not a hit and is not written back for 30 days; an article still is", async () => {
  const raw = database(), clock = { now: T0 }, group = "20178";
  const expiresAt = T0 + LINK_DIGEST_TTL_MS - 1_000;
  const planted: { url: string; key: string }[] = [];
  for (const url of ["https://www.blog.example.com/blog/", "https://blog.example.com/notes", "https://www.blog.example.com/blog/2", "https://blog.example.com/notes/tags/agent"]) {
    const normalized = normalizeLinkUrl(url)!;
    const key = await digestKey(group, normalized);
    raw.prepare(
      "INSERT INTO link_digests (key, group_id, url, host, title, body, first_fetched_at, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(key, group, normalized, new URL(normalized).hostname, "旧标题", "旧列表停在九月", T0, T0, expiresAt);
    planted.push({ url: normalized, key });
  }
  const store = new LinkDigestStore(nodeSql(raw), () => clock.now);
  for (const row of planted) {
    assert.equal(await store.fresh(group, row.url), undefined, row.url);
    assert.equal(await store.save(group, row.url, { title: "新列表", text: "共 21 条" }), undefined, row.url);
    const kept = raw.prepare("SELECT body, expires_at, title FROM link_digests WHERE key = ?").get(row.key) as { body: string; expires_at: number; title: string };
    assert.equal(kept.body, "旧列表停在九月");
    assert.equal(kept.title, "旧标题");
    assert.equal(kept.expires_at, expiresAt, "the 30-day expiry is not refreshed");
  }
  assert.equal(await store.saveDigest(group, "https://blog.example.com/notes", "不要写回列表摘要", ["要点"]), false);

  const f = fetcher({ title: "笔记", text: "共 21 条，最新是 11 月 26 日。" });
  const read = (url: string) => harness(raw, clock, f.impl, "最新笔记是哪篇", group).fetchUrl(url);
  const blog = await read("https://www.blog.example.com/blog/");
  const notes = await read("https://blog.example.com/notes");
  assert.match(blog, /共 21 条/);
  assert.match(notes, /11 月 26 日/);
  assert.doesNotMatch(blog + notes, /之前有群友问过|已存下 30 天/);
  assert.equal(f.calls.length, 2, "both listings were fetched live");
  assert.deepEqual(f.calls, ["https://www.blog.example.com/blog/", "https://blog.example.com/notes"]);
  for (const row of planted) {
    const kept = raw.prepare("SELECT body, expires_at FROM link_digests WHERE key = ?").get(row.key) as { body: string; expires_at: number };
    assert.equal(kept.body, "旧列表停在九月");
    assert.equal(kept.expires_at, expiresAt);
  }
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM link_digest_asks").get()!.n, 0, "a listing fetch is not filed as a digest ask");
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM link_digests").get()!.n, planted.length, "a listing fetch inserts no row");

  const home = await read("https://blog.example.com/");
  assert.match(home, /共 21 条/);
  assert.equal(f.calls.length, 3);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM link_digests WHERE url = ?").get(normalizeLinkUrl("https://blog.example.com/")!)!.n, 0);

  const article = "https://www.blog.example.com/notes/1126-antigravity-multi-agent-guide";
  const post = "https://blog.example.com/blog/20261011---alwaysonagents/post/";
  const first = await read(article);
  assert.match(first, /共 21 条/);
  assert.match(first, /save_link_digest/);
  assert.equal(f.calls.length, 4);
  const again = await read(article);
  assert.match(again, /之前有群友问过/);
  assert.equal(f.calls.length, 4, "the article is answered from the 30-day row");
  await read(post);
  await read("https://www.blog.example.com/blog/20261011---alwaysonagents/post");
  assert.equal(f.calls.length, 5, "a blog post is fetched once");
  const storedArticle = await store.fresh(group, article);
  assert.ok(storedArticle);
  assert.equal(storedArticle.expiresAt, clock.now + LINK_DIGEST_TTL_MS);
});
