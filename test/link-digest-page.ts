// #1333 step 2: the digest page is for signed-in accounts only; a visitor gets no content, and no page prints an account or group number.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const { fakeD1 } = await import("./fake-d1.js");
const { d1Sql } = await import("../src/db/sql.js");
const { LinkDigestStore } = await import("../src/link-digest/store.js");
const { digestKey, normalizeLinkUrl } = await import("../src/link-digest/normalize.js");
const { renderDigestPage } = await import("../src/link-digest/page.js");
const { SEARCH_WINDOW } = await import("../src/link-digest/store.js");
const { displayUrl } = await import("../src/link-digest/normalize.js");
const { clearSearchHits } = await import("../gateway/worker/link-digest-route.js");
const { routeModeForPath } = await import("../gateway/worker/route-table.js");
const worker = (await import("../gateway/worker/index.js")).default;

const HOST = "site.example.org";
const SECRET = "s".repeat(43);
const T0 = "2026-10-01T00:00:00.000Z";
const TOKEN = "a".repeat(43), TOKEN_M = "b".repeat(43), TOKEN_N = "c".repeat(43);
const sha = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
const NOW = Date.now() - 3600_000;

async function setup() {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys=ON");
  for (const file of fs.readdirSync("gateway/migrations").filter(n => n.endsWith(".sql")).sort()) raw.exec(fs.readFileSync(path.join("gateway/migrations", file), "utf8"));
  raw.prepare("INSERT INTO users(id, email, created_at, status) VALUES (?,?,?,'active')").run("uA", "reader@example.org", T0);
  raw.prepare("INSERT INTO user_sessions VALUES (?,?,?,?,?)").run(sha(TOKEN), "uA", T0, "2099-01-01T00:00:00.000Z", T0);
  const db = fakeD1(raw);
  const store = new LinkDigestStore(d1Sql(db), () => NOW);
  await store.save("20002", "https://example.com/post", { title: "初级工程师怎么成长 <b>", text: "正文" });
  await store.saveDigest("20002", "https://example.com/post", "这篇讲了初级工程师成长的三件事。", ["多写代码", "多问问题", "<script>alert(1)</script>"]);
  const key = await digestKey("20002", "https://example.com/post");
  await store.recordAsk(key, "20002", "对新人有什么建议 qq 12345678", true, "2026-10-20");
  await store.recordAsk(key, "20002", "怎么落地", false, "2026-10-20");
  // A bound member who has spoken in group 20002; another who only spoke in group 20009; an email-tier account (uA) with no binding.
  for (const [user, qq, token, group] of [["uM", 41001, TOKEN_M, 20002], ["uN", 41002, TOKEN_N, 20009]] as const) {
    raw.prepare("INSERT INTO users(id, email, created_at, status) VALUES (?,?,?,'active')").run(user, `${user}@example.org`, T0);
    raw.prepare("INSERT INTO user_sessions VALUES (?,?,?,?,?)").run(sha(token), user, T0, "2099-01-01T00:00:00.000Z", T0);
    raw.prepare("INSERT INTO qq_bindings(user_id,qq_id,status,bound_at) VALUES (?,?,'bound',?)").run(user, qq, T0);
    raw.prepare("INSERT INTO group_membership(qq_id,in_group,checked_at) VALUES (?,1,?)").run(qq, T0);
    raw.prepare("INSERT INTO group_messages (group_id,id,at,day,role,user_id,text,source,ingested_at) VALUES (?,?,?,?,'user',?,'hi','ingest',?)")
      .run(group, sha(user).slice(0, 24), T0, "2026-10-01", qq, T0);
  }
  const env = { DB: db, ALLOWED_HOSTS: HOST, ACCOUNT_SECRET: SECRET, ACCOUNTS_AT_EDGE: "1", EDGE_ROUTES: "link-digests", ASSETS: { fetch: async () => new Response("x", { status: 404 }) } } as any;
  return { raw, env, key, store };
}

const get = (env: any, pathname: string, token?: string, method = "GET") =>
  worker.fetch(new Request(`https://${HOST}${pathname}`, { method, headers: token ? { cookie: `qb_user=${token}` } : {} }), env);

test("#1333: a visitor gets 401 and no content from the page or the search; a signed-in account gets the page", async () => {
  const { env, key } = await setup();
  const visitor = await get(env, `/digest/${key}`);
  assert.equal(visitor.status, 401);
  const visitorText = await visitor.text();
  assert.match(visitorText, /请先登录/);
  assert.doesNotMatch(visitorText, /初级工程师|三件事|多写代码/, "nothing of the digest reaches a visitor");
  assert.equal((await get(env, `/digest/${key}`, "z".repeat(43))).status, 401, "an unknown session is a visitor");
  const search = await get(env, "/api/workspace/link-digests?q=初级");
  assert.equal(search.status, 401);
  assert.doesNotMatch(await search.text(), /初级/);

  const member = await get(env, `/digest/${key}`, TOKEN_M);
  assert.equal(member.status, 200);
  assert.match(member.headers.get("content-type")!, /text\/html/);
  assert.match(member.headers.get("x-robots-tag")!, /noindex/);
  assert.equal(member.headers.get("cache-control"), "private, no-store");
  const page = await member.text();
  for (const part of ["初级工程师怎么成长", "来源：", "example.com", "一段话总结", "这篇讲了初级工程师成长的三件事。", "要点", "多写代码", "群友追问过的问题", "怎么落地", "对新人有什么建议"]) assert.match(page, new RegExp(part), part);
});

test("#1333: the page holds no account or group number, and escapes what the model and the page title carried", async () => {
  const { env, key } = await setup();
  const page = await (await get(env, `/digest/${key}`, TOKEN_M)).text();
  assert.doesNotMatch(page, /20002|12345678|reader@example\.org|uA/, "no group number, QQ number, e-mail or account id");
  assert.doesNotMatch(page, /<script>alert|<b>/);
  assert.match(page, /&lt;b&gt;/);
});

test("#1333: an unknown or expired digest is 404 for a signed-in account; a bad key never reaches the store", async () => {
  const { env, key, raw } = await setup();
  assert.equal((await get(env, `/digest/${"0".repeat(24)}`, TOKEN)).status, 404);
  assert.equal((await get(env, `/digest/${key.toUpperCase()}`, TOKEN)).status, 404, "only lower-case 24-hex keys are pages");
  raw.prepare("UPDATE link_digests SET expires_at = 1").run();
  for (const token of [TOKEN, TOKEN_M]) {
    const gone = await get(env, `/digest/${key}`, token);
    assert.equal(gone.status, 404);
    assert.doesNotMatch(await gone.text(), /初级工程师/);
  }
});

test("#1333: the search finds digests by title or summary for a signed-in account; views are counted per day", async () => {
  const { env, key, raw, store } = await setup();
  const hit = await (await get(env, "/api/workspace/link-digests?q=初级工程师", TOKEN_M)).json() as any;
  assert.deepEqual(hit.items.map((i: any) => i.key), [key]);
  assert.deepEqual(Object.keys(hit.items[0]).sort(), ["fetchedAt", "host", "key", "summary", "title"], "no body, no asks, no group");
  assert.deepEqual((await (await get(env, "/api/workspace/link-digests?q=没有这个词", TOKEN_M)).json() as any).items, []);
  assert.equal((await (await get(env, "/api/workspace/link-digests?q=%25", TOKEN_M)).json() as any).items.length, 0, "% is a character, not a wildcard");
  await get(env, `/digest/${key}`, TOKEN_M);
  await get(env, `/digest/${key}`, TOKEN_M);
  await get(env, `/digest/${key}`, TOKEN_M, "HEAD");
  assert.equal(raw.prepare("SELECT SUM(count) AS n FROM rate_counters WHERE namespace = 'link_digest_views'").get()!.n, 2, "two page loads; a HEAD is not a view");
  assert.equal((await store.stats("2026-10-01", "2099-01-01")).views, 2);
});

test("#1333: link-digests is migrated to always route to the Worker (#1742)", async () => {
  const { env, key } = await setup();
  assert.equal(routeModeForPath({}, `/digest/${key}`), "worker");
  assert.equal(routeModeForPath({}, "/api/workspace/link-digests"), "worker");
  assert.equal((await get({ ...env, ACCOUNTS_AT_EDGE: undefined }, `/digest/${key}`, TOKEN)).status, 200);
  assert.equal((await get(env, `/digest/${key}`, TOKEN, "POST")).status, 405);
});

test("#1333: a digest without a summary says it is still being prepared; no questions says so too", () => {
  const html = renderDigestPage({ key: "a".repeat(24), groupId: "20002", url: "https://example.com/x", host: "example.com", title: "", body: "", summary: "", points: [], fetchedAt: NOW, expiresAt: NOW, firstFetchedAt: NOW }, [], 1);
  assert.match(html, /解读还在整理中/);
  assert.match(html, /要点还在整理中/);
  assert.match(html, /还没有群友追问/);
  assert.match(html, /<title>example\.com · 夹夹解读<\/title>/);
});

test("#1650: a signed-in non-member gets 200 without the questions; a live member of the group gets them", async () => {
  const { env, key, raw } = await setup();
  for (const [who, token] of [["email-tier account", TOKEN], ["member of another group", TOKEN_N]] as const) {
    const res = await get(env, `/digest/${key}`, token);
    assert.equal(res.status, 200, who);
    const page = await res.text();
    assert.match(page, /初级工程师怎么成长/, who);
    assert.match(page, /这篇讲了初级工程师成长的三件事。/, who);
    assert.match(page, /多写代码/, who);
    assert.match(page, /追问只给这个群的成员看/, who);
    assert.doesNotMatch(page, /怎么落地|对新人有什么建议|被问过/, who);
  }
  const ok = await (await get(env, `/digest/${key}`, TOKEN_M)).text();
  assert.match(ok, /这篇讲了初级工程师成长的三件事。/);
  assert.match(ok, /怎么落地/);
  assert.match(ok, /对新人有什么建议/);
  assert.match(ok, /被问过 2 次/);
  assert.doesNotMatch(ok, /追问只给这个群的成员看/);
  // Leaving the group, or never having spoken in it, hides the questions. The article stays.
  raw.prepare("UPDATE group_membership SET in_group = 0 WHERE qq_id = 41001").run();
  const left = await get(env, `/digest/${key}`, TOKEN_M);
  assert.equal(left.status, 200, "no longer in the group");
  assert.match(await left.text(), /追问只给这个群的成员看/);
  raw.prepare("UPDATE group_membership SET in_group = 1 WHERE qq_id = 41001").run();
  raw.prepare("DELETE FROM group_messages WHERE user_id = 41001").run();
  const silent = await get(env, `/digest/${key}`, TOKEN_M);
  assert.equal(silent.status, 200, "never spoke in this group");
  const silentPage = await silent.text();
  assert.match(silentPage, /三件事/);
  assert.doesNotMatch(silentPage, /怎么落地|被问过/);
});

test("#1333 privacy (a): each group has its own page and questions; the search lists only the reader's own groups and never matches the address", async () => {
  const { env, key, store } = await setup();
  await store.save("20009", "https://secret-read.example.net/other", { title: "九群读的", text: "正文" });
  const otherKey = await digestKey("20009", "https://secret-read.example.net/other");
  await store.recordAsk(otherKey, "20009", "九群的追问", true, "2026-10-20");
  const other = await get(env, `/digest/${otherKey}`, TOKEN_M);
  assert.equal(other.status, 200, "group 20002's member can open group 20009's public digest");
  const otherPage = await other.text();
  assert.match(otherPage, /九群读的/);
  assert.match(otherPage, /追问只给这个群的成员看/);
  assert.doesNotMatch(otherPage, /九群的追问|被问过/);
  const own = await (await get(env, `/digest/${otherKey}`, TOKEN_N)).text();
  assert.match(own, /九群的追问/);
  assert.match(own, /被问过 1 次/);
  const mine = await (await get(env, "/api/workspace/link-digests?q=", TOKEN_M)).json() as any;
  assert.deepEqual(mine.items.map((i: any) => i.key), [key], "own group only");
  const theirs = await (await get(env, "/api/workspace/link-digests?q=", TOKEN_N)).json() as any;
  assert.deepEqual(theirs.items.map((i: any) => i.key), [otherKey]);
  assert.deepEqual((await (await get(env, "/api/workspace/link-digests?q=", TOKEN)).json() as any).items, [], "an email-tier account belongs to no group");
  // The address is not searched: a word only in the URL finds nothing, so a probe for what a group read learns nothing.
  assert.deepEqual((await (await get(env, "/api/workspace/link-digests?q=secret-read", TOKEN_N)).json() as any).items, []);
  assert.deepEqual((await (await get(env, "/api/workspace/link-digests?q=example.com", TOKEN_M)).json() as any).items, []);
});

test("#1333 privacy (d): the search is rate limited per account and looks through a bounded window", async () => {
  const { env, store, raw } = await setup();
  clearSearchHits();
  const statuses: number[] = [];
  for (let i = 0; i < 22; i++) statuses.push((await get(env, "/api/workspace/link-digests?q=a", TOKEN_M)).status);
  assert.equal(statuses.filter(s => s === 200).length, 20);
  assert.deepEqual(statuses.slice(20), [429, 429]);
  assert.equal((await get(env, "/api/workspace/link-digests?q=a", TOKEN_N)).status, 200, "another account is not held back");
  clearSearchHits();
  // Only the newest SEARCH_WINDOW rows of a group are looked at, and the result is capped.
  for (let i = 0; i < SEARCH_WINDOW + 30; i++) raw.prepare("INSERT INTO link_digests (key,group_id,url,host,title,body,first_fetched_at,fetched_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(`${i}`.padStart(24, "f"), "20002", `https://example.com/p${i}`, "example.com", i === 0 ? "最老的词" : `文章${i}`, "b", NOW - 1e6 + i, NOW - 1e6 + i, NOW + 1e9);
  assert.equal((await store.search(["20002"], "最老的词", 20)).length, 0, "older than the window: not looked at");
  assert.equal((await store.search(["20002"], "", 50)).length, 50);
  assert.equal((await store.search(["20002"], "", 500)).length, 50, "limit is capped");
});

test("#1333 privacy (d): the search runs on the (group_id, fetched_at) index, not a table scan", async () => {
  const { raw } = await setup();
  const plan = raw.prepare("EXPLAIN QUERY PLAN SELECT * FROM (SELECT * FROM link_digests WHERE group_id = ? ORDER BY fetched_at DESC LIMIT 200) WHERE expires_at > ?").all("20002", 1).map((r: any) => r.detail).join("|");
  assert.match(plan, /link_digests_group/);
  assert.doesNotMatch(plan, /SCAN link_digests(?! USING)/);
  const groups = raw.prepare("EXPLAIN QUERY PLAN SELECT group_id, MAX(fetched_at) AS at FROM link_digests WHERE expires_at > ? GROUP BY group_id ORDER BY at DESC LIMIT ?").all(1, 20).map((r: any) => r.detail).join("|");
  assert.match(groups, /USING (COVERING )?INDEX link_digests_group/);
});

test("#1333 privacy (b): identity parameters are cut from the shown address, and the page title goes through the same redaction as questions", async () => {
  const { env, store, raw } = await setup();
  const url = "https://example.com/join?uin=987654321&group_code=123456789&id=7";
  assert.equal(displayUrl(url), "https://example.com/join?id=7");
  await store.save("20002", url, { title: "邀请 12345678 加入 contact me@example.org 的群 sk-abcdefgh12345678", text: "正文" });
  const key = await digestKey("20002", normalizeLinkUrl(url)!);
  const page = await (await get(env, `/digest/${key}`, TOKEN_M)).text();
  assert.doesNotMatch(page, /987654321|123456789|12345678|uin=|group_code|me@example\.org|sk-abcdefgh/);
  assert.match(page, /example\.com\/join\?id=7/);
  // A row saved before titles were cleaned is cleaned when it is shown.
  raw.prepare("UPDATE link_digests SET title = ? WHERE key = ?").run("老标题 55555555 号", key);
  assert.doesNotMatch(await (await get(env, `/digest/${key}`, TOKEN_M)).text(), /55555555/);
  assert.doesNotMatch((raw.prepare("SELECT title FROM link_digests WHERE key = ?").get(key) as any).title.replace("老标题 55555555 号", ""), /12345678|example\.org/);
  const hit = await (await get(env, "/api/workspace/link-digests?q=邀请", TOKEN_M)).json() as any;
  assert.doesNotMatch(JSON.stringify(hit), /987654321|12345678|example\.org/);
});

test("#1566 P3 (b): displayUrl drops uin[]=, owner_uin=, group=, #uin=, /u/<number>/ and identity nested in next=", () => {
  for (const [raw, shown] of [
    ["https://example.com/p?uin[]=123456789&id=7", "https://example.com/p?id=7"],
    ["https://example.com/p?owner_uin=123456789&from_uin=987654321&id=7", "https://example.com/p?id=7"],
    ["https://example.com/p?group=123456789&id=7", "https://example.com/p?id=7"],
    ["https://example.com/p?uin[0]=123456789&uin[1]=987654321&id=7", "https://example.com/p?id=7"],
    ["https://example.com/p?qq_number=123456789&id=7", "https://example.com/p?id=7"],
    ["https://example.com/p;uin=123456789/a?id=7", "https://example.com/p/a?id=7"],
    ["https://example.com/p?id=7#uin=123456789", "https://example.com/p?id=7"],
    ["https://example.com/u/123456789/posts", "https://example.com/u/posts"],
    ["https://example.com/group/123456789", "https://example.com/group"],
    ["https://example.com/p?next=" + encodeURIComponent("/join?uin=123456789") + "&id=7", "https://example.com/p?id=7"],
    ["https://example.com/p?next=" + encodeURIComponent("/join?a=1&uin%3D123456789") + "&id=7", "https://example.com/p?id=7"],
    ["https://example.com/p?next=" + encodeURIComponent(encodeURIComponent("/join?uin=123456789")) + "&id=7", "https://example.com/p?id=7"],
  ] as const) {
    const out = displayUrl(raw);
    assert.equal(out, shown, raw);
    assert.doesNotMatch(out, /123456789|987654321/);
  }
  assert.equal(displayUrl("https://example.com/p/12/a?page=2&q=uinx"), "https://example.com/p/12/a?page=2&q=uinx", "ordinary addresses are untouched");
});

test("#1566 P3 (c): the reader's own group is found when more than 20 other groups updated since", async () => {
  const { env, raw, store } = await setup();
  for (let i = 0; i < 25; i++) {
    raw.prepare("INSERT INTO link_digests (key,group_id,url,host,title,body,first_fetched_at,fetched_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(`${i}`.padStart(24, "e"), String(30000 + i), `https://example.com/o${i}`, "example.com", `别群文章${i}`, "b", NOW + 1000 + i, NOW + 1000 + i, NOW + 1e9);
  }
  const res = await (await get(env, "/api/workspace/link-digests?q=初级", TOKEN_M)).json() as any;
  assert.equal(res.items.length, 1, "group 20002 is newer than nothing, yet still searched");
  assert.equal(res.items[0].title, "初级工程师怎么成长 <b>");
  assert.deepEqual(await store.groupsForReader(41001, 50), ["20002"], "only groups the reader has spoken in");
  assert.deepEqual(await store.groupsForReader(99999, 50), []);
  const plan = raw.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM group_messages m WHERE m.group_id = ? AND m.user_id = ? AND m.role = 'user'").all(20002, 41001).map((r: any) => r.detail).join("|");
  assert.match(plan, /group_messages_user|UNIQUE|autoindex/, "the membership test is an index lookup");
  assert.doesNotMatch(plan, /group_messages_at/);
});

test("#1566 P3 (d): a row saved with a raw title is redacted when the search JSON is built", async () => {
  const { env, raw } = await setup();
  raw.prepare("UPDATE link_digests SET title = ? WHERE group_id = '20002'").run("邀请 12345678 加入 contact me@example.org 的群 sk-abcdefgh12345678 @某某某某某某某某某某某某某某尾巴");
  const res = await (await get(env, "/api/workspace/link-digests?q=", TOKEN_M)).json() as any;
  assert.equal(res.items.length, 1);
  assert.doesNotMatch(JSON.stringify(res), /12345678|me@example\.org|sk-abcdefgh|尾巴|某某/);
});

test("#1566 P3 (g): the search limit is counted in D1, so a fresh isolate does not reset it", async () => {
  const { env } = await setup();
  clearSearchHits();
  const statuses: number[] = [];
  for (let i = 0; i < 20; i++) statuses.push((await get(env, "/api/workspace/link-digests?q=a", TOKEN_M)).status);
  assert.ok(statuses.every(s => s === 200));
  clearSearchHits(); // a new isolate has an empty in-memory map
  assert.equal((await get(env, "/api/workspace/link-digests?q=a", TOKEN_M)).status, 429);
  assert.equal((await get(env, "/api/workspace/link-digests?q=a", TOKEN_N)).status, 200, "another account is not held back");
});

test("#1566 P3b: summary, points and questions saved before cleaning are cleaned when the page is drawn", () => {
  const html = renderDigestPage({ key: "a".repeat(24), groupId: "1", url: "https://example.com/x", host: "example.com", title: "t", body: "", summary: "联系 12345678 或 a@b.cn @Alice Bob Carol Dave what is this", points: ["群 987654321 里说的", "@小明 同学 看这里"], fetchedAt: NOW, expiresAt: NOW + 1e9, firstFetchedAt: NOW }, ["问 12345678 的人"], 1);
  assert.doesNotMatch(html, /12345678|987654321|a@b\.cn|Alice|Dave|小明/);
});

test("#1566 P3b: 20 concurrent searches in one minute are counted 1..20, only the 21st is refused", async () => {
  const { store } = await setup();
  const results = await Promise.all(Array.from({ length: 20 }, () => store.allowSearch("uA", 20)));
  assert.deepEqual(results, Array(20).fill(true));
  assert.equal(await store.allowSearch("uA", 20), false);
});
