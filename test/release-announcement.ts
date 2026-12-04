import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { TS_NODE_ARGS } from "../scripts/ts-loader.mjs";
import {
  DEFAULT_SITE_URL,
  announceCloudReleases,
  gitIn,
  loadManifestReleases,
  resolveAnnounceKey,
  resolveGroupId,
  runReleaseAnnounceCli,
} from "../scripts/release-announce.js";
import { nodeSql, type SqlDb } from "../src/db/sql.js";
import { RELEASE_PREFIX, releasesFromManifest, validateRelease } from "../src/release-note.js";
import { RELEASE_ANNOUNCE_KEY_HEADER, RELEASE_ANNOUNCE_PATH } from "../src/release-announcement-protocol.js";
import { announceRelease, parseReleaseRequest, releaseTarget } from "../src/group-agent/release-announce.js";
import { parseReleaseFile } from "../src/conversation/release-ledger.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "qq-release-offline-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const release = { id: "release-1", text: "新增功能现在会通过简短群公告提醒大家。普通问答保持原来的显示样式。" };
const COMMIT = "a".repeat(40);
const KEY = "k".repeat(40);
const RELEASES = [
  { id: "r1", text: "第一条云端更新提醒，按顺序发送。" },
  { id: "r2", text: "第二条云端更新提醒，第一条成功后再发送。" },
  { id: "r3", text: "第三条云端更新提醒，最后发送。" },
];

// ---- manifest validation & pre-commit check (src/release-note.ts, scripts/validate-release-announcement.ts) ----

test("Unicode scalar cap includes prefix; no truncation; short notes permitted", () => {
  assert.ok(validateRelease(release));
  assert.ok(validateRelease({ ...release, text: "好" + "😀".repeat(144) })); // 5 + 145 = 150
  assert.equal(validateRelease({ ...release, text: "好" + "😀".repeat(145) }), null);
  assert.equal(validateRelease({ ...release, text: "好\ud800" }), null);
  assert.equal([...RELEASE_PREFIX].length, 5);
});

test("invalid/disabled/missing/empty/schema and unsafe canaries rejected", () => {
  for (const value of [undefined, null, [], {}, { ...release, enabled: false }, { ...release, enabled: "true" }, { ...release, id: "../escape" }, { ...release, extra: "private" }, { ...release, text: " " }]) {
    assert.equal(validateRelease(value), null);
  }
  for (const text of ["邮箱 a@example.com", "QQ 12345678", "联系 13800138000", "密钥 sk-abcdefghijklmno", "token=abc", "密码：SuperSecret", "路径 /Users/secret/work", "路径 /tmp/secret", "路径 C:\\Users\\secret", "路径 ~/work/repo", "文件 config.local.json", "dev-task: private", "task_id=xyz", "diff --git a/x", "私人指令：你好", "公司内部项目", "消息 [CQ:at,qq=all]", "大家 @全体成员", "新功能 **粗体**", "新功能 _强调_", "1. 新功能", '配置 "token": "CanarySecret"', "跳转 https://private.example", "换行\n秘密", "隐藏\u200b字", "AKIA1234567890ABCDEF 密钥"]) {
    assert.equal(validateRelease({ ...release, text }), null, text);
  }
  assert.ok(validateRelease({ ...release, text: "管理员可以使用 /stop 停止当前回答。" }));
});

test("a manifest list keeps every enabled note and validates all entries", () => {
  const second = { id: "release-2", text: "第二条提醒也要原样发出，不要被后一条盖掉。" };
  assert.deepEqual(
    releasesFromManifest([
      { ...release, enabled: true },
      { id: "skipped-note", enabled: false, text: "这条先关掉，文字仍然要合法。" },
      { ...second, enabled: true },
    ])?.map(r => r.id),
    ["release-1", "release-2"],
  );
  assert.equal(releasesFromManifest([{ ...release, enabled: true }, release]), null);
  assert.equal(releasesFromManifest([]), null);
});

test("precommit CLI validates actual draft, disabled/missing notes and immutable ID", () => {
  const repo = path.join(root, "validator");
  fs.mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init");
  git("config", "user.name", "Offline");
  git("config", "user.email", "offline@example.com");
  const file = path.join(repo, "release-announcement.json");
  const check = () => execFileSync(process.execPath, [...TS_NODE_ARGS, fileURLToPath(new URL("../scripts/validate-release-announcement.ts", import.meta.url))], { cwd: repo, stdio: "pipe" });
  check();
  fs.writeFileSync(file, JSON.stringify(release));
  check();
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  fs.writeFileSync(file, JSON.stringify({ ...release, text: "同一个编号不能替换成其他功能说明。" }));
  assert.throws(check);
  fs.writeFileSync(file, JSON.stringify({ ...release, id: "new-id", text: "安全的新功能说明。" }));
  check();
  fs.writeFileSync(file, JSON.stringify([release, { id: "second-note", enabled: true, text: "第二条提醒跟第一条一起留下。" }]));
  check();
  fs.writeFileSync(file, JSON.stringify([{ ...release, text: "同一个编号不能换成另一段说明。" }, { id: "second-note", enabled: true, text: "第二条提醒跟第一条一起留下。" }]));
  assert.throws(check);
  fs.writeFileSync(file, JSON.stringify({ ...release, text: "密码：CanarySecret" }));
  assert.throws(check);
  fs.writeFileSync(file, "{broken");
  assert.throws(check);
  fs.writeFileSync(file, JSON.stringify({ ...release, enabled: false }));
  check();
});

// ---- Option A cloud announce script & workflow (scripts/release-announce.ts, #1741) ----

test("announceCloudReleases sends enabled notes in order and treats sent/already as success", async () => {
  const seen: { url: string; method: string; headers: Headers; body: unknown }[] = [];
  const answers = [
    { status: 200, body: { status: "sent", reason: "already" } },
    { status: 200, body: { status: "sent" } },
    { status: 200, body: { status: "sent" } },
  ];
  const fetchImpl: typeof fetch = async (input, init) => {
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body ?? "{}")),
    });
    const next = answers.shift()!;
    return new Response(JSON.stringify(next.body), { status: next.status });
  };

  const logs: string[] = [];
  const result = await announceCloudReleases({
    releases: RELEASES,
    commit: COMMIT.toUpperCase(),
    groupId: 20002,
    key: KEY,
    fetchImpl,
    log: l => logs.push(l),
  });

  assert.equal(result.ok, true);
  assert.equal(result.commit, COMMIT);
  assert.deepEqual(
    result.results.map(r => r.releaseId),
    ["r1", "r2", "r3"],
  );
  assert.equal(seen.length, 3);
  for (const [i, req] of seen.entries()) {
    assert.equal(req.url, `${DEFAULT_SITE_URL}${RELEASE_ANNOUNCE_PATH}`);
    assert.equal(req.method, "POST");
    assert.equal(req.headers.get(RELEASE_ANNOUNCE_KEY_HEADER), KEY);
    assert.deepEqual(req.body, {
      releaseId: RELEASES[i].id,
      text: RELEASES[i].text,
      commit: COMMIT,
      groupId: 20002,
    });
  }
  assert.ok(!logs.join("\n").includes(KEY), "secret key must never be logged");
});

test("announceCloudReleases stops in order on failed/unknown/held/refused/HTTP/network error without leaking key", async () => {
  const failureCases: { name: string; reply: () => Promise<Response>; expectedStatus: string }[] = [
    { name: "failed", reply: async () => new Response(JSON.stringify({ status: "failed", reason: "not_connected" }), { status: 200 }), expectedStatus: "failed" },
    { name: "unknown", reply: async () => new Response(JSON.stringify({ status: "unknown", reason: "ambiguous_ack" }), { status: 200 }), expectedStatus: "unknown" },
    { name: "held", reply: async () => new Response(JSON.stringify({ status: "held", reason: "sending" }), { status: 200 }), expectedStatus: "held" },
    { name: "refused", reply: async () => new Response(JSON.stringify({ status: "refused", reason: "target_unset" }), { status: 200 }), expectedStatus: "refused" },
    { name: "http 502", reply: async () => new Response(JSON.stringify({ error: "group worker unreachable" }), { status: 502 }), expectedStatus: "http-error" },
    { name: "http 403", reply: async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }), expectedStatus: "http-error" },
    { name: "invalid json", reply: async () => new Response("not json", { status: 200 }), expectedStatus: "http-error" },
    { name: "network throw", reply: async () => { throw new Error(`connection failed with ${KEY}`); }, expectedStatus: "network-error" },
  ];

  for (const tc of failureCases) {
    const sentIds: string[] = [];
    const logs: string[] = [];
    let call = 0;
    const fetchImpl: typeof fetch = async (_url, init) => {
      call++;
      sentIds.push(JSON.parse(String(init?.body)).releaseId);
      if (call === 1) return new Response(JSON.stringify({ status: "sent" }), { status: 200 });
      return tc.reply();
    };
    const res = await announceCloudReleases({
      releases: RELEASES,
      commit: COMMIT,
      groupId: 20002,
      siteUrl: "https://example.invalid",
      key: KEY,
      fetchImpl,
      log: l => logs.push(l),
    });
    assert.equal(res.ok, false, tc.name);
    assert.equal(res.stoppedAt, "r2", tc.name);
    assert.deepEqual(sentIds, ["r1", "r2"], `${tc.name}: r3 must never be attempted`);
    assert.equal(res.results.at(-1)?.status, tc.expectedStatus, tc.name);
    assert.ok(!logs.join("\n").includes(KEY), `${tc.name}: secret key must not be logged`);
  }
});

test("dry-run requires no key and sends no HTTP requests", async () => {
  let hits = 0;
  const logs: string[] = [];
  const res = await announceCloudReleases({
    releases: RELEASES,
    commit: COMMIT,
    groupId: 20002,
    dryRun: true,
    fetchImpl: async () => {
      hits++;
      return new Response("{}");
    },
    log: l => logs.push(l),
  });
  assert.equal(res.ok, true);
  assert.equal(res.dryRun, true);
  assert.equal(hits, 0);
  assert.deepEqual(res.results.map(r => r.status), ["dry-run", "dry-run", "dry-run"]);
  assert.match(logs.join("\n"), /\[dry-run\].*r1/);
});

test("loadManifestReleases reads committed manifest via git show and ignores uncommitted working tree", async () => {
  const repo = fs.mkdtempSync(path.join(root, "repo-"));
  execFileSync("git", ["init", "-q", repo]);
  const git = gitIn(repo);
  git("config", "user.email", "test@example.org");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");

  fs.writeFileSync(path.join(repo, "config.json"), JSON.stringify({ groups: [30003] }));
  fs.writeFileSync(
    path.join(repo, "release-announcement.json"),
    JSON.stringify([
      { id: "committed-1", enabled: true, text: "已提交的第一条更新提醒。" },
      { id: "committed-off", enabled: false, text: "已关闭的更新提醒也要语法合法。" },
    ]),
  );
  git("add", ".");
  git("commit", "-q", "-m", "c1");
  const c1 = git("rev-parse", "HEAD");

  // Uncommitted dirty edit must NOT be picked up when reading committed manifest.
  fs.writeFileSync(
    path.join(repo, "release-announcement.json"),
    JSON.stringify([{ id: "dirty-only", enabled: true, text: "工作区未提交的提醒不能发出去。" }]),
  );
  const loaded = loadManifestReleases({ git, commit: c1, cwd: repo });
  assert.equal(loaded.commit, c1);
  assert.deepEqual(loaded.releases.map(r => r.id), ["committed-1"]);

  // CLI resolves groupId from config.json fallback and reads key from --key-file.
  const keyFile = path.join(root, "announce-key.txt");
  fs.writeFileSync(keyFile, `${KEY}\n`);
  const posted: unknown[] = [];
  const urls: string[] = [];
  const res = await runReleaseAnnounceCli(["--commit", c1, "--key-file", keyFile, "--site-url", "https://example.invalid"], {
    cwd: repo,
    env: {} as NodeJS.ProcessEnv,
    git,
    fetchImpl: async (url, init) => {
      urls.push(String(url));
      posted.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ status: "sent" }), { status: 200 });
    },
    log: () => {},
  });
  assert.equal(res.ok, true);
  assert.deepEqual(urls, [`https://example.invalid${RELEASE_ANNOUNCE_PATH}`]);
  assert.deepEqual(posted, [
    { releaseId: "committed-1", text: "已提交的第一条更新提醒。", commit: c1, groupId: 30003 },
  ]);

  // Without --site-url, honors PUBLIC_SITE_URL and RELEASE_ANNOUNCE_SITE_URL before DEFAULT_SITE_URL.
  const envUrls: string[] = [];
  const envRes = await runReleaseAnnounceCli(["--commit", c1, "--key-file", keyFile], {
    cwd: repo,
    env: { PUBLIC_SITE_URL: "https://public.site.example", RELEASE_ANNOUNCE_SITE_URL: "https://announce.site.example" } as NodeJS.ProcessEnv,
    git,
    fetchImpl: async (url) => {
      envUrls.push(String(url));
      return new Response(JSON.stringify({ status: "sent" }), { status: 200 });
    },
    log: () => {},
  });
  assert.equal(envRes.ok, true);
  assert.deepEqual(envUrls, [`https://announce.site.example${RELEASE_ANNOUNCE_PATH}`]);
});

test("resolveGroupId precedence and resolveAnnounceKey validation", () => {
  const dir = fs.mkdtempSync(path.join(root, "cfg-"));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ groups: [11111, 22222] }));
  assert.equal(resolveGroupId({ groupId: "33333", env: { RELEASE_ANNOUNCE_GROUP: "44444" } as NodeJS.ProcessEnv, cwd: dir }), 33333);
  assert.equal(resolveGroupId({ env: { RELEASE_ANNOUNCE_GROUP: "44444" } as NodeJS.ProcessEnv, cwd: dir }), 44444);
  assert.equal(resolveGroupId({ env: {} as NodeJS.ProcessEnv, cwd: dir }), 11111);
  assert.throws(() => resolveGroupId({ groupId: "abc", cwd: dir }), /正整数/);

  assert.throws(() => resolveAnnounceKey({ env: { RELEASE_ANNOUNCE_KEY: "too-short" } as NodeJS.ProcessEnv }), /不足 32 位/);
  assert.equal(resolveAnnounceKey({ env: { RELEASE_ANNOUNCE_KEY: KEY } as NodeJS.ProcessEnv }), KEY);
});

test("release-deploy.yml and deploy-staging.yml enforce ubuntu-24.04, contents: read, forced-command SSH VPS deploy, and no wrangler deploy", () => {
  const workflowPath = path.resolve(import.meta.dirname, "../.github/workflows/release-deploy.yml");
  const text = fs.readFileSync(workflowPath, "utf8").replace(/\r\n/g, "\n");
  const code = text.split("\n").filter(l => !l.trimStart().startsWith("#")).join("\n");

  assert.match(code, /^on:\n {2}push:\n {4}branches: \[production\]\n {2}workflow_dispatch:/m);
  assert.doesNotMatch(code, /\bpull_request\b|\bschedule\b/);
  assert.match(code, /^permissions:\n {2}contents: read\n(?! )/m);
  assert.equal((code.match(/permissions:/g) ?? []).length, 1);
  const runsOn = [...code.matchAll(/runs-on:\s*(.+)/g)].map(m => m[1].trim());
  assert.deepEqual(runsOn, ["ubuntu-24.04"]);
  assert.doesNotMatch(code, /CI_RUNS_ON|self-hosted/);
  assert.match(code, /persist-credentials: false/);
  assert.match(code, /cache: pnpm/);
  assert.match(code, /actions\/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09/);
  assert.match(code, /pnpm\/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa/);
  assert.match(code, /actions\/setup-node@a0853c24544627f65ddf259abe73b1d18a591444/);
  assert.match(code, /VPS_DEPLOY_KEY/);
  assert.match(code, /VPS_HOST/);
  assert.match(code, /VPS_HOST_KEY/);
  assert.match(code, /StrictHostKeyChecking=yes/);
  assert.match(code, /"deploy prod \$\{TARGET_SHA\}"/);
  assert.match(code, /RELEASE_ANNOUNCE_KEY/);
  assert.match(code, /scripts\/release-announce\.ts --commit "\$\{\{ github\.sha \}\}"/);
  assert.doesNotMatch(code, /wrangler\s+deploy|CLOUDFLARE_API_TOKEN|connector\/wrangler\.jsonc|--env staging/);

  const stagingPath = path.resolve(import.meta.dirname, "../.github/workflows/deploy-staging.yml");
  const stagingText = fs.readFileSync(stagingPath, "utf8").replace(/\r\n/g, "\n");
  const stagingCode = stagingText.split("\n").filter(l => !l.trimStart().startsWith("#")).join("\n");
  assert.match(stagingCode, /^on:\n {2}push:\n {4}branches: \[main\]\n {2}workflow_dispatch:/m);
  assert.doesNotMatch(stagingCode, /\bpull_request\b|\bschedule\b/);
  assert.match(stagingCode, /^permissions:\n {2}contents: read\n(?! )/m);
  assert.equal((stagingCode.match(/permissions:/g) ?? []).length, 1);
  assert.deepEqual([...stagingCode.matchAll(/runs-on:\s*(.+)/g)].map(m => m[1].trim()), ["ubuntu-24.04"]);
  assert.doesNotMatch(stagingCode, /CI_RUNS_ON|self-hosted|wrangler\s+deploy/);
  assert.match(stagingCode, /VPS_DEPLOY_KEY/);
  assert.match(stagingCode, /StrictHostKeyChecking=yes/);
  assert.match(stagingCode, /"deploy staging \$\{TARGET_SHA\}"/);
});

// ---- the group Worker's side (src/group-agent/release-announce.ts) on the 0007 table ----

function ledgerDb(): SqlDb {
  const raw = new DatabaseSync(":memory:");
  raw.exec(fs.readFileSync("gateway/migrations/0007_conversation_state.sql", "utf8"));
  return nodeSql(raw);
}
const TARGET = 20002;
const request = (over: Record<string, unknown> = {}) => ({ releaseId: release.id, text: release.text, commit: COMMIT, groupId: TARGET, ...over });
function router(codes: string[] = []) {
  const sent: { group: number; text: string }[] = [];
  let gate: Promise<void> | undefined;
  return {
    sent,
    hold() { let open!: () => void; gate = new Promise(r => open = r); return open; },
    send: async (group: number, text: string) => {
      sent.push({ group, text });
      if (gate) await gate;
      const code = codes.shift() ?? "OK";
      if (code === "throw") throw new Error("router down");
      return code === "OK" ? { code, messageId: String(900 + sent.length) } : code === "OK_NO_ID" ? { code: "OK" } : { code };
    },
  };
}
const rows = async (sql: SqlDb) => await sql.prepare("SELECT * FROM release_ledger").all<any>();

test("cloud ledger: sends once, ACK makes it sent, later requests answer sent without sending", async () => {
  const sql = ledgerDb();
  const r = router();
  const logs: any[] = [];
  const deps = { sql, target: TARGET, send: r.send, log: (event: string, data: any) => logs.push({ event, ...data }) };
  assert.deepEqual(await announceRelease(request(), deps), { status: "sent" });
  assert.deepEqual(r.sent, [{ group: TARGET, text: RELEASE_PREFIX + release.text }]);
  const [first] = await rows(sql);
  assert.equal(first.status, "sent");
  assert.equal(first.message_id, "901");
  assert.ok(first.sent_at);
  assert.deepEqual(await announceRelease(request({ commit: "b".repeat(40) }), deps), { status: "sent", reason: "already" });
  assert.equal(r.sent.length, 1);
  // The row is the bot's file shape, so the #330 export and check read it as a sent record.
  assert.equal(parseReleaseFile(`${first.key}.json`, first.body).status, "sent");
  assert.ok(!JSON.stringify(logs).includes(String(TARGET)) && !JSON.stringify(logs).includes(release.text), "no group or text in logs");
});

test("cloud ledger: an uncertain result stays sending and is never retried; a definite failure may be taken again", async () => {
  for (const code of ["TIMEOUT", "CONNECTION_CLOSED", "UNKNOWN", "OK_NO_ID", "throw"]) {
    const sql = ledgerDb();
    const r = router([code]);
    assert.equal((await announceRelease(request(), { sql, target: TARGET, send: r.send })).status, "unknown", code);
    const [held] = await rows(sql);
    assert.equal(held.status, "sending");
    assert.equal(parseReleaseFile(`${held.key}.json`, held.body).status, "sending");
    assert.deepEqual(await announceRelease(request(), { sql, target: TARGET, send: r.send }), { status: "held", reason: "sending" });
    assert.equal(r.sent.length, 1, `${code} is sent at most once`);
  }
  for (const code of ["NOT_CONNECTED", "REJECTED", "REFUSED"]) {
    const sql = ledgerDb();
    const r = router([code]);
    assert.deepEqual(await announceRelease(request(), { sql, target: TARGET, send: r.send }), { status: "failed", reason: code.toLowerCase() });
    assert.equal((await rows(sql))[0].status, "failed");
    assert.deepEqual(await announceRelease(request(), { sql, target: TARGET, send: r.send }), { status: "sent" });
    assert.equal(r.sent.length, 2);
    assert.deepEqual(await announceRelease(request(), { sql, target: TARGET, send: r.send }), { status: "sent", reason: "already" });
    assert.equal(r.sent.length, 2);
  }
});

test("cloud ledger: concurrent requests send once; a lost sent-write is unknown, not a resend", async () => {
  const sql = ledgerDb();
  const r = router();
  const open = r.hold();
  const first = announceRelease(request(), { sql, target: TARGET, send: r.send });
  await new Promise(res => setImmediate(res));
  assert.deepEqual(await announceRelease(request(), { sql, target: TARGET, send: r.send }), { status: "held", reason: "sending" });
  open();
  assert.deepEqual(await first, { status: "sent" });
  assert.equal(r.sent.length, 1);
  // The send's ACK arrives but the sent row cannot be written: held as uncertain.
  const raw = ledgerDb();
  const failing: SqlDb = { batch: raw.batch.bind(raw), prepare: (q: string) => q.includes("SET status = 'sent'") ? { bind: () => ({ run: async () => { throw new Error("d1 down"); } }) } as any : raw.prepare(q) };
  const r2 = router();
  assert.deepEqual(await announceRelease(request(), { sql: failing, target: TARGET, send: r2.send }), { status: "unknown", reason: "persist_failed" });
  assert.deepEqual(await announceRelease(request(), { sql: raw, target: TARGET, send: r2.send }), { status: "held", reason: "sending" });
  assert.equal(r2.sent.length, 1);
});

test("cloud ledger: only the configured cloud group, only a valid note; a changed text under an old id is held", async () => {
  const sql = ledgerDb();
  const r = router();
  assert.deepEqual(await announceRelease(request(), { sql, target: undefined, send: r.send }), { status: "refused", reason: "target_unset" });
  assert.deepEqual(await announceRelease(request({ groupId: 20003 }), { sql, target: TARGET, send: r.send }), { status: "refused", reason: "target_mismatch" });
  for (const bad of [{ text: "跳转 https://private.example" }, { text: "QQ 12345678" }, { releaseId: "../x" }, { text: " " }]) {
    assert.deepEqual(await announceRelease(request(bad), { sql, target: TARGET, send: r.send }), { status: "refused", reason: "invalid_release" });
  }
  assert.equal(r.sent.length, 0);
  assert.equal((await rows(sql)).length, 0, "a refused request writes nothing");
  await announceRelease(request(), { sql, target: TARGET, send: r.send });
  assert.deepEqual(await announceRelease(request({ text: "同一个编号换了正文也不能再发。" }), { sql, target: TARGET, send: r.send }), { status: "held", reason: "id_changed" });
  assert.equal(r.sent.length, 1);
  // The target must be a cloud group; no fallback.
  assert.equal(releaseTarget({ RELEASE_ANNOUNCE_GROUP: String(TARGET), CLOUD_GROUPS: `1,${TARGET}` }), TARGET);
  assert.equal(releaseTarget({ RELEASE_ANNOUNCE_GROUP: String(TARGET), CLOUD_GROUPS: "1" }), undefined);
  assert.equal(releaseTarget({ CLOUD_GROUPS: String(TARGET) }), undefined);
  // The request carries exactly the bot's four fields.
  assert.ok(parseReleaseRequest(request()));
  for (const bad of [{ ...request(), extra: 1 }, request({ commit: "abc" }), request({ groupId: "20002" }), request({ groupId: 0 }), null, []]) {
    assert.equal(parseReleaseRequest(bad), undefined);
  }
});
