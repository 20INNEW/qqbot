// #1541: MCP 用量汇总（周活、按工具、按层级、周报小节）和后台接口。合成数据，不联网、不碰远程 D1。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fakeD1 } from './fake-d1.js';
import worker from '../gateway/worker/index.js';
import { SKILL_FILE_PATH, SKILL_MD, SKILL_PATHS } from '../gateway/lib/agent-skills.js';
import { nodeSql } from '../src/db/sql.js';
import { SKILL_DOWNLOAD_PATHS, lastFullWeek, readMcpUsage, readMcpWindow, readSkillDownloads, recordSkillDownload, renderMcpMarkdown, renderSkillDownloads } from '../src/mcp/usage-stats.js';

const HOST = 'site.example';
const NOW = Date.parse('2026-11-08T10:00:00Z');

function database() {
  const raw = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync('gateway/migrations').filter((n) => n.endsWith('.sql')).sort()) {
    raw.exec(fs.readFileSync(path.join('gateway/migrations', f), 'utf8'));
  }
  return raw;
}
function put(raw: DatabaseSync, day: string, client: string, tier: string, tool: string, calls: number, zero: number, content: number, kind = 'unknown') {
  raw.prepare('INSERT INTO mcp_usage_daily(day, client, client_kind, tier, tool, calls, zero_results, content_returns) VALUES (?,?,?,?,?,?,?,?)')
    .run(day, client, kind, tier, tool, calls, zero, content);
}

function seeded() {
  const raw = database();
  // a：同一账号多工具、多天，只算一次周活。
  put(raw, '2026-11-08', 'a', 'account', 'search', 3, 1, 2);
  put(raw, '2026-11-08', 'a', 'account', 'read', 2, 0, 2);
  put(raw, '2026-11-06', 'a', 'account', 'search', 1, 0, 1, 'cursor');
  // b：只有零结果和失败，没有成功取得内容，不算周活。
  put(raw, '2026-11-07', 'b', 'account', 'search', 4, 3, 0);
  // m：member 层。
  put(raw, '2026-11-05', 'm', 'member', 'read', 2, 0, 2);
  // 历史匿名层：单独报告，不与账号相加。
  put(raw, '2026-11-04', 'anon', 'anonymous', 'search', 5, 1, 4);
  // 8 天前：在 30 天窗里，不在 7 天窗里。
  put(raw, '2026-11-01', 'old', 'account', 'search', 2, 0, 2);
  // 31 天前：两个窗口都不算。
  put(raw, '2026-10-09', 'ancient', 'account', 'search', 9, 9, 9);
  return raw;
}

test('周活：同一账号多工具多天只算一次，零结果不算周活，匿名层单独报告', async () => {
  const w = await readMcpWindow(nodeSql(seeded()), '2026-11-08', 7);
  assert.equal(w.from, '2026-11-02');
  assert.equal(w.activeClients, 2); // a、m；b 没有 content_returns
  assert.equal(w.legacyAnonymousClients, 1);
  const month = await readMcpWindow(nodeSql(seeded()), '2026-11-08', 30);
  assert.equal(month.activeClients, 3); // 加上 old
  assert.equal(month.from, '2026-10-10');
});

test('按工具的调用数、零结果数和零结果率；按层级拆分', async () => {
  const w = await readMcpWindow(nodeSql(seeded()), '2026-11-08', 7);
  assert.deepEqual(w.tools.find((t) => t.tool === 'search'), { tool: 'search', calls: 13, zeroResults: 5, zeroRate: 38.5 });
  assert.deepEqual(w.tools.find((t) => t.tool === 'read'), { tool: 'read', calls: 4, zeroResults: 0, zeroRate: 0 });
  assert.equal(w.calls, 17);
  assert.equal(w.zeroRate, 29.4);
  assert.deepEqual(w.tiers.map((t) => [t.tier, t.calls, t.activeClients]), [['account', 10, 1], ['member', 2, 1], ['anonymous', 5, 1]]);
  // 有匿名数据时，总数 = 各层级之和（匿名单独一行）。
  assert.equal(w.tiers.reduce((a, t) => a + t.calls, 0), w.calls);
});

test('没有数据时全是 0 和 null，不报错', async () => {
  const v = await readMcpUsage(nodeSql(database()), NOW);
  assert.equal(v.asOf, '2026-11-08');
  assert.equal(v.windows.week.activeClients, 0);
  assert.equal(v.windows.week.zeroRate, null);
  assert.deepEqual(v.windows.week.tools, []);
  assert.equal(v.rateLimited, null);
});

test('输出里没有账号标识、查询词或内容 id', async () => {
  const raw = seeded();
  put(raw, '2026-11-08', 'c0ffee-client-hash', 'account', 'search', 1, 0, 1);
  const v = await readMcpUsage(nodeSql(raw), NOW);
  const text = JSON.stringify(v) + renderMcpMarkdown(v.windows.week);
  assert.doesNotMatch(text, /c0ffee|"client"|query|entry_id/i);
});

test('周报：上一个完整 UTC 周，小节含周活、调用数、零结果率、Top 工具', async () => {
  assert.deepEqual(lastFullWeek(NOW), { from: '2026-10-26', to: '2026-11-01' });
  assert.deepEqual(lastFullWeek(NOW, '2026-11-04'), { from: '2026-11-02', to: '2026-11-08' });
  const w = await readMcpWindow(nodeSql(seeded()), '2026-11-08', 7);
  const md = renderMcpMarkdown(w, 1);
  assert.match(md, /周活客户端：2/);
  assert.match(md, /调用数：17 · 零结果 5 · 零结果率 29.4%/);
  assert.match(md, /- search：13 次，零结果 5（38.5%）/);
  assert.doesNotMatch(md, /- read：/); // top=1
  assert.match(md, /历史匿名层周活（不与账号相加）：1/);
  assert.match(md, /限流次数：暂无计数/);
  assert.match(renderMcpMarkdown((await readMcpUsage(nodeSql(database()), NOW)).windows.week), /这一周没有调用/);
});

test('edge: /api/admin/mcp-usage 只给管理员，只读', async () => {
  const raw = seeded();
  const token = 'e'.repeat(64);
  raw.prepare('INSERT INTO admin_sessions(token_hash, expires_at) VALUES (?, ?)').run(createHash('sha256').update(token).digest('hex'), '2099-01-01T00:00:00.000Z');
  const env = { DB: fakeD1(raw), ALLOWED_HOSTS: HOST, EDGE_ROUTES: 'admin-session,admin-analytics', GATEWAY_KEY: 'k', UPSTREAM_ORIGIN: 'https://origin.example' };
  const call = (method: string, headers: Record<string, string> = { cookie: `qb_dash=${token}` }, e: Record<string, unknown> = env) =>
    worker.fetch(new Request(`https://${HOST}/api/admin/mcp-usage`, { method, headers: { origin: `https://${HOST}`, ...headers } }), e, { waitUntil() {} });
  const ok = await call('GET');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  const body = await ok.json() as { windows: { week: { calls: number } } };
  assert.ok(body.windows.week.calls >= 0);
  assert.equal((await call('GET', {})).status, 401);
  assert.equal((await call('POST')).status, 405);
  raw.exec('DROP TABLE mcp_usage_daily');
  const missing = await call('GET');
  assert.equal(missing.status, 503);
  assert.deepEqual(await missing.json(), { error: 'MCP 用量表还没建', code: 'MCP_USAGE_MISSING' });
});

test('工具超过 50 个时总调用数和零结果数不少算（#1549）', async () => {
  const raw = database();
  for (let i = 0; i < 60; i++) put(raw, '2026-11-08', 'a', 'account', `tool-${String(i).padStart(2, '0')}`, 2, 1, 1);
  const w = await readMcpWindow(nodeSql(raw), '2026-11-08', 7);
  assert.equal(w.tools.length, 50);
  assert.equal(w.calls, 120);
  assert.equal(w.zeroResults, 60);
  assert.equal(w.tiers.reduce((a, t) => a + t.calls, 0), 120);
});

test('没有匿名数据时不出现匿名层行', async () => {
  const raw = database();
  put(raw, '2026-11-08', 'a', 'account', 'search', 1, 0, 1);
  const w = await readMcpWindow(nodeSql(raw), '2026-11-08', 7);
  assert.deepEqual(w.tiers.map((t) => t.tier), ['account', 'member']);
});

test('skill 下载只按路径计次，周报列出每条路径', async () => {
  assert.deepEqual([...SKILL_DOWNLOAD_PATHS], [...SKILL_PATHS]);
  const raw = database();
  const day = '2026-11-03';
  const at = Date.parse(`${day}T03:00:00Z`);
  await recordSkillDownload(nodeSql(raw), SKILL_FILE_PATH, at);
  await recordSkillDownload(nodeSql(raw), SKILL_FILE_PATH, at + 1000);
  await recordSkillDownload(nodeSql(raw), '/.well-known/agent-skills/other', at);
  const counts = await readSkillDownloads(nodeSql(raw), day, day);
  assert.equal(counts[SKILL_FILE_PATH], 2);
  assert.equal(counts[SKILL_PATHS[0]], 0);
  assert.equal(counts[SKILL_PATHS[2]], 0);
  const md = renderSkillDownloads(counts, day, day);
  assert.match(md, new RegExp(`${SKILL_FILE_PATH.replaceAll('/', '\\/')}：2`));
  assert.doesNotMatch(md, /user-agent|skill-installer|@/);
  const rows = raw.prepare("SELECT window AS day, subject AS path, count, expires_at FROM rate_counters WHERE namespace = 'skill_download'").all() as Array<Record<string, unknown>>;
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['count', 'day', 'expires_at', 'path']);
  assert.equal(rows[0].expires_at, 0);
});

test('GET 记一次下载，HEAD 和关闭不计；写入失败不改变正文', async () => {
  const raw = database();
  const ua = 'skill-installer/1.0';
  const env = { DB: fakeD1(raw), ALLOWED_HOSTS: HOST, MCP_ENABLED: '1', GATEWAY_KEY: 'k', UPSTREAM_ORIGIN: 'https://origin.example' };
  const waits: Promise<unknown>[] = [];
  const res = await worker.fetch(new Request(`https://${HOST}${SKILL_FILE_PATH}?x=1`, { headers: { 'user-agent': ua } }), env, { waitUntil(p: Promise<unknown>) { waits.push(p); } });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), SKILL_MD);
  await Promise.all(waits);
  const row = raw.prepare("SELECT window AS day, subject AS path, count, expires_at FROM rate_counters WHERE namespace = 'skill_download'").get() as { day: string; path: string; count: number; expires_at: number };
  assert.equal(row.path, SKILL_FILE_PATH);
  assert.equal(row.count, 1);
  assert.equal(row.expires_at, 0);
  assert.match(row.day, /^\d{4}-\d{2}-\d{2}$/);
  assert.doesNotMatch(JSON.stringify(row), /skill-installer|\?x=1/);

  const headWaits: Promise<unknown>[] = [];
  const head = await worker.fetch(new Request(`https://${HOST}${SKILL_FILE_PATH}`, { method: 'HEAD', headers: { 'user-agent': ua } }), env, { waitUntil(p: Promise<unknown>) { headWaits.push(p); } });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  await Promise.all(headWaits);
  assert.equal((raw.prepare("SELECT count FROM rate_counters WHERE namespace = 'skill_download'").get() as { count: number }).count, 1);

  const offWaits: Promise<unknown>[] = [];
  const off = await worker.fetch(new Request(`https://${HOST}${SKILL_PATHS[0]}`, { headers: { 'user-agent': ua } }), { ...env, MCP_ENABLED: '0' }, { waitUntil(p: Promise<unknown>) { offWaits.push(p); } });
  assert.equal(off.status, 404);
  assert.equal(offWaits.length, 0);
  assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM rate_counters WHERE namespace = 'skill_download'").get() as { n: number }).n, 1);

  const badWaits: Promise<unknown>[] = [];
  const badEnv = { ...env, DB: { prepare() { return { bind() { return this; }, async run() { throw new Error('db down'); } }; } } };
  const bad = await worker.fetch(new Request(`https://${HOST}${SKILL_FILE_PATH}`, { headers: { 'user-agent': ua } }), badEnv, { waitUntil(p: Promise<unknown>) { badWaits.push(p); } });
  assert.equal(await bad.text(), SKILL_MD);
  await Promise.all(badWaits);
});
