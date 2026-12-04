import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// #1035: mail a site user turned on themselves, sent by the site Worker's cron from D1. Synthetic accounts and
// content only; the provider is a fake fetch, nothing leaves this process.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-subscription-mail-'));
process.env.QQBOT_CONFIG_DIR = path.join(root, 'config');
fs.mkdirSync(process.env.QQBOT_CONFIG_DIR, { recursive: true });
const { fakeD1 } = await import('./fake-d1.js');
const { d1Sql } = await import('../src/db/sql.js');
const { LoginService } = await import('../src/accounts/login.js');
const { accountDb } = await import('../src/accounts/account-db.js');
const mail = await import('../src/accounts/subscription-mail.js');
const { runScheduledMail, subscriptionMailReady } = await import('../gateway/worker/subscription-mail.js');
const { routeModeForPath } = await import('../gateway/worker/route-table.js');
const { clearProjectionCache } = await import('../gateway/worker/projection-cache.js');
const worker = (await import('../gateway/worker/index.js')).default;
after(() => fs.rmSync(root, { recursive: true, force: true }));

const HOST = 'site.example.org';
const SITE = `https://${HOST}/`;
const SECRET = 's'.repeat(43);
const DAY = 86_400_000;
const T0 = '2026-09-01T00:00:00.000Z';
// Synthetic QQ id of a bound member: it must not appear in any mail.
const QQ = 987650001;
const TOKENS: Record<string, string> = { uA: 'a'.repeat(43), uB: 'b'.repeat(43), uC: 'c'.repeat(43), uT: 't'.repeat(43) };
const EMAIL: Record<string, string> = { uA: 'reader-a@example.org', uB: 'reader-b@example.org', uC: 'reader-c@example.org', uT: 'tester@example.org' };
const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
// Calendar day in the zone the mail runner uses (env().zone); a UTC day would be a day off for 8 hours of every day (#1285).
const day = (ms: number) => mail.dayIn(ms, 'Asia/Shanghai');
const hex = (c: string, n = 24) => c.repeat(n);

/** One D1 with every migration, four accounts with sessions, and public content around `now`. */
function setup(now = Date.now()) {
  clearProjectionCache();
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys=ON');
  for (const file of fs.readdirSync('gateway/migrations').filter(n => n.endsWith('.sql')).sort()) raw.exec(fs.readFileSync(path.join('gateway/migrations', file), 'utf8'));
  for (const id of Object.keys(EMAIL)) {
    raw.prepare("INSERT INTO users(id, email, created_at, status) VALUES (?,?,?,'active')").run(id, EMAIL[id], T0);
    raw.prepare('INSERT INTO user_sessions VALUES (?,?,?,?,?)').run(sha(TOKENS[id]), id, T0, '2099-01-01T00:00:00.000Z', T0);
  }
  raw.prepare("INSERT INTO qq_bindings(user_id,qq_id,status,bound_at) VALUES ('uA',?,'bound',?)").run(QQ, T0);
  const recent = new Date(now - 2 * DAY).toISOString(), older = new Date(now - 30 * DAY).toISOString();
  const src = [hex('1'), hex('2'), hex('3')];
  for (const id of src) {
    raw.prepare('INSERT INTO public_messages(id, t, role, speaker, text) VALUES (?,?,?,?,?)').run(id, recent, 'user', '群友1', '小明明原话：这是群友的原话，不能进邮件');
  }
  const entry = (id: string, title: string, conclusion: string, createdAt: string, updatedAt: string, source: string, status = 'published') => {
    raw.prepare(`INSERT INTO entries(id, title, conclusion, points, type, discussion, topic_id, step, as_of, may_expire, status, featured, created_at, updated_at)
      VALUES (?,?,?,'["要点：群友原话不进邮件"]','method',NULL,NULL,NULL,'2026-09-10',0,?,1,?,?)`).run(id, title, conclusion, status, createdAt, updatedAt);
    raw.prepare('INSERT INTO entry_sources(entry_id, source_id) VALUES (?,?)').run(id, source);
  };
  entry('new-one', '缓存怎么做', '先测量再缓存。', recent, recent, src[0]);
  entry('changed-one', '向量库怎么选', '先看数据量。', older, recent, src[1]);
  entry('old-one', '很久以前的', '不在这一周。', older, older, src[2]);
  entry('draft-one', '还没发布的', '不该出现。', recent, recent, src[2], 'draft');
  const to = day(now - DAY), from = day(now - 7 * DAY);
  const report = { id: 'f'.repeat(64), kind: 'weekly', date: to, from, to, content: '本周回顾', sourceIds: [src[0]], publicId: 'f'.repeat(64) };
  raw.prepare("INSERT INTO public_reports(id, kind, date, body) VALUES (?, 'weekly', ?, ?)").run(report.id, to, JSON.stringify(report));
  const sql = d1Sql(fakeD1(raw));
  return { raw, sql, report, db: fakeD1(raw) };
}

const RELEASE = (date?: string, version = 'v0.2.5') => ({
  version, name: `${version} · 订阅邮件`, ...(date ? { date } : {}), anchor: version.replace(/[^0-9A-Za-z-]/g, '-'),
  body: '**网站**\n\n- 可以订阅周报和新版本公告。', html: '<p><strong>网站</strong></p><ul><li>可以订阅周报和新版本公告，见 <a href="/updates">更新公告</a>。</li></ul>',
});

/** The provider: records each request, answers with `answer`. */
function provider(answer: (n: number) => Response | Promise<Response> = () => Response.json({ id: 'ok' })) {
  const sent: { to: string[]; subject: string; text: string; html: string; headers?: Record<string, string> }[] = [];
  const fetch = (async (_url: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return answer(sent.length); }) as typeof globalThis.fetch;
  return { sent, fetch };
}

/** The Worker's env for one environment. `assets` holds the bundled release, if any. */
function env(db: unknown, opts: { staging?: boolean; release?: unknown; extra?: Record<string, unknown> } = {}) {
  return {
    DB: db, ALLOWED_HOSTS: HOST, ACCOUNT_SECRET: SECRET, ACCOUNTS_AT_EDGE: '1', PUBLIC_SITE_URL: SITE,
    MAIL_PROVIDER: 'resend', MAIL_FROM: '夹夹 <news@mail.example.org>', MAIL_TOKEN: 'test-token-not-real',
    EDGE_ROUTES: 'mail',
    ...(opts.staging ? { ENVIRONMENT: 'staging', ADMIN_EMAILS: EMAIL.uT } : {}),
    ASSETS: { fetch: async (req: Request) => new URL(req.url).pathname === '/release-latest.json' && opts.release ? Response.json(opts.release) : new Response('not found', { status: 404 }) },
    ...opts.extra,
  } as any;
}

const subscribe = (sql: any, user: string, kinds: Partial<Record<'weekly' | 'release', boolean>>) => mail.setSubscriptions(sql, user, kinds);
const run = (e: any, p: ReturnType<typeof provider>, now?: () => number, limits?: object) => runScheduledMail(e, { fetch: p.fetch, pause: async () => {}, ...(now ? { now } : {}), ...(limits ? { limits } : {}) }) as Promise<any>;

test('nobody subscribed: nothing is sent, and the issues are still recorded once', async () => {
  const { db, raw } = setup();
  const p = provider();
  const r = await run(env(db, { extra: { SUBSCRIPTION_MAIL: '1' }, release: RELEASE(day(Date.now())) }), p);
  assert.equal(r.status, 'ran');
  assert.equal(p.sent.length, 0);
  assert.deepEqual(r.opened.map((o: any) => `${o.kind}:${o.status}`), ['weekly:sending', 'release:sending']);
  assert.deepEqual(raw.prepare("SELECT kind, status FROM mail_issues ORDER BY kind").all().map((x: any) => `${x.kind}:${x.status}`), ['release:done', 'weekly:done']);
});

test('weekly: each subscriber gets one mail per report, with public content only and their own unsubscribe link', async () => {
  const { db, sql, raw } = setup();
  await subscribe(sql, 'uA', { weekly: true });
  await subscribe(sql, 'uB', { weekly: true, release: false });
  await subscribe(sql, 'uC', { weekly: false, release: true });
  const p = provider();
  const e = env(db, { extra: { SUBSCRIPTION_MAIL: '1' } });
  const r = await run(e, p);
  assert.equal(r.sent, 2);
  assert.deepEqual(p.sent.map(m => m.to[0]).sort(), [EMAIL.uA, EMAIL.uB]);
  for (const m of p.sent) {
    const all = `${m.subject}\n${m.text}\n${m.html}`;
    assert.match(m.subject, /^夹夹周报 · /);
    assert.match(m.text, /缓存怎么做/);
    assert.match(m.text, /本周更新\n· 向量库怎么选/);
    assert.match(m.text, new RegExp(`${SITE}a/new-one`));
    assert.match(m.text, new RegExp(`完整周报：${SITE}reports\\?id=f{64}`));
    assert.doesNotMatch(all, /很久以前的|还没发布的/, 'only the week, only published');
    assert.doesNotMatch(all, /原话|小明明|群友1|要点/, 'no quotes, nicknames or entry points');
    assert.doesNotMatch(all, new RegExp(`${QQ}|reader-|tester@|@example\\.org`), 'no QQ id and no address, not even the recipient');
    const user = m.to[0] === EMAIL.uA ? 'uA' : 'uB';
    const token = mail.unsubscribeToken(SECRET, user, 'weekly');
    assert.match(m.text, new RegExp(`${SITE}unsubscribe#u=${user}&k=weekly&t=${token}`));
    assert.equal(m.headers?.['List-Unsubscribe'], `<${SITE}api/mail/unsubscribe?u=${user}&k=weekly&t=${token}>`);
    assert.equal(m.headers?.['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.doesNotMatch(m.subject, /测试/, 'production mail is not marked as a test');
  }
  // Every later run: the same report is never mailed again.
  for (let i = 0; i < 3; i++) assert.equal((await run(e, p)).sent, 0);
  assert.equal(p.sent.length, 2);
  assert.deepEqual(raw.prepare("SELECT user_id, status FROM mail_deliveries ORDER BY user_id").all().map((x: any) => `${x.user_id}:${x.status}`), ['uA:sent', 'uB:sent']);
});

test('weekly: an empty week, an old report and a closed site send nothing', async () => {
  const now = Date.now();
  {
    const { db, sql, raw } = setup(now);
    await subscribe(sql, 'uA', { weekly: true });
    raw.exec("UPDATE entries SET created_at='2026-01-01T00:00:00.000Z', updated_at='2026-01-01T00:00:00.000Z'");
    const p = provider();
    const r = await run(env(db, { extra: { SUBSCRIPTION_MAIL: '1' } }), p);
    assert.deepEqual(r.opened, [{ kind: 'weekly', issue: 'f'.repeat(64), status: 'skipped', reason: 'empty' }]);
    assert.equal(p.sent.length, 0);
  }
  {
    const { db, sql } = setup(now - 10 * DAY);
    await subscribe(sql, 'uA', { weekly: true });
    const p = provider();
    const r = await run(env(db, { extra: { SUBSCRIPTION_MAIL: '1' } }), p);
    assert.equal(r.opened[0].reason, 'stale', 'a report that ended more than 3 days ago');
    assert.equal(p.sent.length, 0);
  }
  {
    const { db, sql, raw } = setup(now);
    await subscribe(sql, 'uA', { weekly: true });
    raw.prepare("INSERT INTO kv_state(namespace, key, value, updated_at) VALUES ('projection', 'public_enabled', '0', '2026-10-01T00:00:00.000Z')").run();
    const p = provider();
    const r = await run(env(db, { extra: { SUBSCRIPTION_MAIL: '1' } }), p);
    assert.deepEqual(r.opened, []);
    assert.equal(p.sent.length, 0);
  }
});

test('release: the bundled version is mailed once, never again, not after a rollback, not without a recent date', async () => {
  const now = Date.now();
  const { db, sql, raw } = setup(now);
  await subscribe(sql, 'uA', { release: true });
  await subscribe(sql, 'uB', { weekly: true });
  const p = provider();
  const e = (release: unknown) => env(db, { extra: { SUBSCRIPTION_MAIL: '1' }, release });
  await run(e(RELEASE(day(now))), p);
  const releases = p.sent.filter(m => m.subject.startsWith('夹夹更新公告'));
  assert.deepEqual(releases.map(m => m.to[0]), [EMAIL.uA]);
  assert.equal(releases[0].subject, '夹夹更新公告：v0.2.5 · 订阅邮件');
  assert.match(releases[0].text, /- 可以订阅周报和新版本公告。/, 'the release-notes body itself');
  assert.match(releases[0].text, new RegExp(`在网站上看：${SITE}updates#v0-2-5`));
  assert.match(releases[0].html, new RegExp(`href="https://${HOST}/updates"`), 'site links become absolute');
  assert.match(releases[0].text, new RegExp(`k=release&t=${mail.unsubscribeToken(SECRET, 'uA', 'release')}`));
  // A redeploy, a late subscriber, and a rollback to an older version: nothing more.
  await subscribe(sql, 'uC', { release: true });
  const before = p.sent.length;
  await run(e(RELEASE(day(now))), p);
  await run(e(RELEASE('2026-09-01', 'v0.2.4')), p);
  await run(e(RELEASE(day(now))), p);
  assert.equal(p.sent.length, before);
  assert.deepEqual(raw.prepare("SELECT issue, status, reason FROM mail_issues WHERE kind='release' ORDER BY issue").all().map((x: any) => `${x.issue}:${x.status}:${x.reason}`),
    ['v0.2.4:skipped:stale', 'v0.2.5:done:null']);
  // No date in the front matter: never mailed.
  await run(e({ ...RELEASE(undefined, 'v0.2.6') }), p);
  assert.equal(p.sent.length, before);
  assert.equal((raw.prepare("SELECT reason FROM mail_issues WHERE issue='v0.2.6'").get() as any).reason, 'no_date');
});

test('staging: on by default, mails only its test accounts and marks the subject; production is off unless SUBSCRIPTION_MAIL=1', async () => {
  const now = Date.now();
  {
    const { db, sql } = setup(now);
    for (const u of ['uA', 'uT']) await subscribe(sql, u, { weekly: true, release: true });
    const p = provider();
    const r = await run(env(db, { staging: true, release: RELEASE(day(now)) }), p);
    assert.equal(r.status, 'ran');
    assert.deepEqual([...new Set(p.sent.map(m => m.to[0]))], [EMAIL.uT], 'real accounts on staging get nothing');
    assert.equal(p.sent.length, 2);
    assert.ok(p.sent.every(m => m.subject.startsWith('[测试] ')));
    assert.equal(r.withheld, 2);
    const off = provider();
    assert.equal((await run(env(db, { staging: true, extra: { SUBSCRIPTION_MAIL: '0' } }), off)).status, 'off', 'staging can be rolled back');
    const blank = provider();
    const { db: db2, sql: sql2 } = setup(now);
    await subscribe(sql2, 'uA', { weekly: true });
    await run(env(db2, { staging: true, extra: { ADMIN_EMAILS: '' } }), blank);
    assert.equal(blank.sent.length, 0, 'no test accounts listed: staging mails nobody');
  }
  {
    const { db, sql, raw } = setup(now);
    await subscribe(sql, 'uA', { weekly: true });
    const p = provider();
    assert.equal((await run(env(db), p)).status, 'off');
    assert.equal(p.sent.length, 0);
    assert.equal((raw.prepare('SELECT count(*) AS n FROM mail_issues').get() as any).n, 0, 'off writes nothing');
    assert.equal((await run(env(db, { extra: { SUBSCRIPTION_MAIL: '1', MAIL_TOKEN: '' } }), p)).status, 'unconfigured');
    assert.equal(subscriptionMailReady(env(db, { extra: { SUBSCRIPTION_MAIL: '1', PUBLIC_SITE_URL: 'http://insecure.example.org/' } })), false);
  }
});

test('the scheduled handler does nothing at all for the mail while the mail is off', async () => {
  const { db, sql } = setup();
  await subscribe(sql, 'uA', { weekly: true });
  let reads = 0;
  // The schema check (#1579, gateway/worker/migrations-check.js) and bounded TTL purge (#1769, gateway/worker/ttl-purge.js) run on every cron; neither is mail work.
  const isNonMailCronSql = (s: string) => s === 'SELECT name FROM d1_migrations'
    || /^DELETE FROM (?:user_sessions|github_repo_cache)\b/.test(s);
  const counting = { prepare: (s: string) => { if (!isNonMailCronSql(s)) reads++; return (db as any).prepare(s); }, batch: (s: unknown[]) => (db as any).batch(s) };
  await worker.scheduled({} as any, env(counting), { waitUntil() {} } as any);
  assert.equal(reads, 0);
});

test('at most once: a claimed row is never sent again, a refusal is not retried, unsubscribing stops the next issue', async () => {
  const now = Date.now();
  const { db, sql, raw } = setup(now);
  for (const u of ['uA', 'uB', 'uC']) await subscribe(sql, u, { weekly: true, release: true });
  // uC's mail was handed over before a crash: the row is 'sending' and stays that way.
  raw.prepare("INSERT INTO mail_issues(kind,issue,status,content,created_at) VALUES ('weekly',?,'sending',?,?)").run('f'.repeat(64), JSON.stringify({ subject: 's', text: 't', html: 'h' }), new Date(now).toISOString());
  raw.prepare("INSERT INTO mail_deliveries(kind,issue,user_id,status,at) VALUES ('weekly',?,'uC','sending',?)").run('f'.repeat(64), new Date(now).toISOString());
  const p = provider(n => n === 1 ? Response.json({ name: 'validation_error' }, { status: 422 }) : Response.json({ id: 'ok' }));
  const e = env(db, { extra: { SUBSCRIPTION_MAIL: '1' } });
  await run(e, p);
  await run(e, p);
  assert.equal(p.sent.length, 2, 'uA refused once, uB sent once, uC not again');
  assert.deepEqual(raw.prepare("SELECT user_id, status FROM mail_deliveries ORDER BY user_id").all().map((x: any) => `${x.user_id}:${x.status}`), ['uA:failed', 'uB:sent', 'uC:sending']);
  // uA unsubscribes from the weekly mail through the link in a mail; the release mail stays on.
  const token = mail.unsubscribeToken(SECRET, 'uA', 'weekly');
  const res = await worker.fetch(new Request(`https://${HOST}/api/mail/unsubscribe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ u: 'uA', k: 'weekly', t: token }) }), e);
  assert.equal(res.status, 200);
  assert.deepEqual(await mail.readSubscriptions(sql, 'uA'), { weekly: false, release: true });
  // The next weekly report.
  const next = { id: 'e'.repeat(64), kind: 'weekly', date: day(now), from: day(now - 6 * DAY), to: day(now), content: '下一期', sourceIds: [], publicId: 'e'.repeat(64) };
  raw.prepare("INSERT INTO public_reports(id, kind, date, body) VALUES (?, 'weekly', ?, ?)").run(next.id, next.date, JSON.stringify(next));
  clearProjectionCache();
  const p2 = provider();
  await run(e, p2);
  assert.deepEqual(p2.sent.map(m => m.to[0]).sort(), [EMAIL.uB, EMAIL.uC], 'unsubscribed: no more weekly mail');
});

test('batch and daily limits: a long list goes out over several runs, at most once each', async () => {
  const now = Date.now();
  const { db, sql, raw } = setup(now);
  for (let i = 0; i < 7; i++) {
    raw.prepare("INSERT INTO users(id, email, created_at, status) VALUES (?,?,?,'active')").run(`x${i}`, `x${i}@example.net`, T0);
    await subscribe(sql, `x${i}`, { weekly: true });
  }
  const p = provider();
  const e = env(db, { extra: { SUBSCRIPTION_MAIL: '1' } });
  const first = await run(e, p, undefined, { batch: 3, dailyMax: 5 });
  assert.equal(first.sent, 3);
  assert.equal(first.stopped, 'batch');
  const second = await run(e, p, undefined, { batch: 3, dailyMax: 5 });
  assert.equal(second.sent, 2);
  assert.equal(second.stopped, 'daily');
  assert.equal((await run(e, p, undefined, { batch: 3, dailyMax: 5 })).sent, 0, 'the rest waits for tomorrow');
  const tomorrow = () => now + DAY;
  assert.equal((await run(e, p, tomorrow, { batch: 3, dailyMax: 5 })).sent, 2);
  assert.equal(new Set(p.sent.map(m => m.to[0])).size, 7);
  assert.equal((raw.prepare("SELECT status FROM mail_issues WHERE kind='weekly'").get() as any).status, 'done');
});

test('a deleted account takes its switches and deliveries with it', async () => {
  const { db, sql, raw } = setup();
  await subscribe(sql, 'uA', { weekly: true, release: true });
  await run(env(db, { extra: { SUBSCRIPTION_MAIL: '1' } }), provider());
  await sql.prepare('DELETE FROM users WHERE id=?').bind('uA').run();
  assert.equal((raw.prepare("SELECT count(*) AS n FROM mail_subscriptions WHERE user_id='uA'").get() as any).n, 0);
  assert.equal((raw.prepare("SELECT count(*) AS n FROM mail_deliveries WHERE user_id='uA'").get() as any).n, 0);
});

async function call(e: any, method: string, pathname: string, opts: { token?: string; body?: unknown; site?: string; type?: string; raw?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': opts.type ?? 'application/json' };
  if (opts.token) headers.cookie = `qb_user=${opts.token}`;
  if (opts.site) headers['sec-fetch-site'] = opts.site;
  const body = opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined);
  const res = await worker.fetch(new Request(`https://${HOST}${pathname}`, { method, headers, ...(body !== undefined ? { body } : {}) }), e);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}

test('the switches: login, same origin, only the two kinds, hidden while sending is off', async () => {
  const { db, sql } = setup();
  const on = env(db, { staging: true });
  assert.equal((await call(on, 'GET', '/api/workspace/mail')).status, 401);
  assert.deepEqual((await call(on, 'GET', '/api/workspace/mail', { token: TOKENS.uA })).body, { weekly: false, release: false, available: true });
  assert.deepEqual((await call(on, 'POST', '/api/workspace/mail', { token: TOKENS.uA, body: { release: true } })).body, { weekly: false, release: true, available: true });
  assert.deepEqual((await call(on, 'POST', '/api/workspace/mail', { token: TOKENS.uA, body: { weekly: true, release: false } })).body, { weekly: true, release: false, available: true });
  assert.equal((await call(on, 'POST', '/api/workspace/mail', { token: TOKENS.uA, body: { weekly: false }, site: 'cross-site' })).status, 403);
  for (const bad of [{}, { weekly: 'yes' }, { daily: true }, [], { weekly: true, extra: 1 }]) assert.equal((await call(on, 'POST', '/api/workspace/mail', { token: TOKENS.uA, body: bad })).status, 400, JSON.stringify(bad));
  assert.deepEqual(await mail.readSubscriptions(sql, 'uB'), { weekly: false, release: false }, 'one account never changes another');
  // Production without the switch: the page hides the switches, turning one on is refused, turning one off still works.
  const off = env(db);
  assert.deepEqual((await call(off, 'GET', '/api/workspace/mail', { token: TOKENS.uA })).body, { weekly: true, release: false, available: false });
  assert.equal((await call(off, 'POST', '/api/workspace/mail', { token: TOKENS.uA, body: { release: true } })).status, 409);
  assert.deepEqual((await call(off, 'POST', '/api/workspace/mail', { token: TOKENS.uA, body: { weekly: false } })).body, { weekly: false, release: false, available: false });
  // Migrated route groups answer directly in the Worker without ACCOUNTS_AT_EDGE or EDGE_ROUTES.
  assert.equal((await call({ ...on, ACCOUNTS_AT_EDGE: undefined }, 'GET', '/api/workspace/mail', { token: TOKENS.uA })).status, 200);
  assert.equal(routeModeForPath({}, '/api/workspace/mail'), 'worker');
  assert.equal(routeModeForPath({}, '/api/mail/unsubscribe'), 'worker');
});

test('unsubscribe: a token turns off one kind of one account; GET changes nothing; no account is revealed', async () => {
  const { db, sql } = setup();
  const e = env(db, { staging: true });
  for (const u of ['uA', 'uB']) await subscribe(sql, u, { weekly: true, release: true });
  const tA = mail.unsubscribeToken(SECRET, 'uA', 'weekly');
  // GET: the scanner case. Nothing changes.
  assert.equal((await call(e, 'GET', `/api/mail/unsubscribe?u=uA&k=weekly&t=${tA}`)).status, 405);
  assert.deepEqual(await mail.readSubscriptions(sql, 'uA'), { weekly: true, release: true });
  // uA's weekly token cannot turn off uB, nor uA's release mail.
  for (const body of [{ u: 'uB', k: 'weekly', t: tA }, { u: 'uA', k: 'release', t: tA }, { u: 'uA', k: 'weekly', t: 'f'.repeat(64) }, { u: 'uA', k: 'daily', t: tA }, { u: 'uA', k: 'weekly' }]) {
    assert.equal((await call(e, 'POST', '/api/mail/unsubscribe', { body })).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await mail.readSubscriptions(sql, 'uB'), { weekly: true, release: true });
  // RFC 8058 one-click: a form POST with the values in the query, from no origin.
  const tB = mail.unsubscribeToken(SECRET, 'uB', 'release');
  const one = await call(e, 'POST', `/api/mail/unsubscribe?u=uB&k=release&t=${tB}`, { type: 'application/x-www-form-urlencoded', raw: 'List-Unsubscribe=One-Click', site: 'cross-site' });
  assert.equal(one.status, 200);
  assert.deepEqual(await mail.readSubscriptions(sql, 'uB'), { weekly: true, release: false });
  assert.deepEqual(await mail.readSubscriptions(sql, 'uA'), { weekly: true, release: true });
  // From the /unsubscribe page; a deleted account gets the same answer.
  assert.deepEqual((await call(e, 'POST', '/api/mail/unsubscribe', { body: { u: 'uA', k: 'weekly', t: tA } })).body, { ok: true, kind: 'weekly' });
  const gone = mail.unsubscribeToken(SECRET, 'deleted-user', 'weekly');
  assert.deepEqual((await call(e, 'POST', '/api/mail/unsubscribe', { body: { u: 'deleted-user', k: 'weekly', t: gone } })).body, { ok: true, kind: 'weekly' });
  assert.equal((await call({ ...e, DB: db }, 'POST', '/api/mail/unsubscribe', { body: { u: 'uA', k: 'weekly', t: tA } })).status, 200);
});

test('the token is the login service keyed hash of the kind and the account id', () => {
  const login = new LoginService(accountDb(d1Sql(fakeD1(new DatabaseSync(':memory:')))), SECRET, () => undefined);
  assert.equal(mail.unsubscribeToken(SECRET, 'uA', 'weekly'), login.keyedHash('mail-unsubscribe', 'weekly:uA'));
  assert.notEqual(mail.unsubscribeToken(SECRET, 'uA', 'weekly'), mail.unsubscribeToken(SECRET, 'uA', 'release'));
  assert.notEqual(mail.unsubscribeToken(SECRET, 'uA', 'weekly'), mail.unsubscribeToken('x'.repeat(43), 'uA', 'weekly'));
});

// A partial index (mail_subscriptions_on, mail_issues_open) holds only the rows each statement is after, so a scan of it is fine.
test('account queries of the mail use an index: no full scan of a table that grows with use', async () => {
  const { raw, sql } = setup();
  const plans: string[] = [];
  const wrap = (inner: any, text: string, values: unknown[] = []): any => ({
    bind: (...v: unknown[]) => wrap(inner.bind(...v), text, v),
    first: () => { plans.push(...plan(text, values)); return inner.first(); },
    all: () => { plans.push(...plan(text, values)); return inner.all(); },
    run: () => { plans.push(...plan(text, values)); return inner.run(); },
    inner, text, values,
  });
  const plan = (text: string, values: unknown[]) => (raw.prepare(`EXPLAIN QUERY PLAN ${text}`).all(...(values as any[])) as { detail: string }[])
    .map(r => r.detail).filter(d => /^SCAN (mail_\w+|users)$/.test(d)).map(d => `${d} ← ${text.replace(/\s+/g, ' ').slice(0, 80)}`);
  const recorded = { prepare: (t: string) => wrap(sql.prepare(t), t), batch: (s: any[]) => { for (const x of s) plans.push(...plan(x.text, x.values)); return sql.batch(s.map(x => x.inner)); } };
  await mail.setSubscriptions(recorded as any, 'uA', { weekly: true, release: true });
  await mail.readSubscriptions(recorded as any, 'uA');
  await mail.runSubscriptionMail({
    sql: recorded as any, send: async () => ({ accepted: true, status: 200, ms: 1 }), secret: SECRET, site: SITE, staging: false, zone: 'Asia/Shanghai',
    weekly: async () => ({ report: { id: 'r'.repeat(10), from: day(Date.now() - 7 * DAY), to: day(Date.now()) }, entries: [{ id: 'e1', title: '题', conclusion: '结论', path: '/a/e1', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] }),
    release: async () => RELEASE(day(Date.now())), pause: async () => {},
  });
  assert.deepEqual(plans, []);
});

// #1250: a weekly report published late is still mailed; a gap, a skip or no new report raises an alert.
const REPORT_ID = 'f'.repeat(64);
const publish = (raw: DatabaseSync, id: string, at: string, to: string) => raw.prepare(
  "INSERT INTO cloud_report_runs(window_key,kind,from_day,to_day,group_id,report_id,status,published,updated_at) VALUES (?,'weekly',?,?,1,?,'done',1,?)",
).run(`weekly-${to}`, addDay(to, -6), to, id, at);
const addDay = (d: string, n: number) => mail.addDays(d, n);
const addReport = (raw: DatabaseSync, id: string, from: string, to: string) => {
  const body = { id, kind: 'weekly', date: to, from, to, content: '本周回顾', sourceIds: [hex('1')], publicId: id };
  raw.prepare("INSERT INTO public_reports(id, kind, date, body) VALUES (?, 'weekly', ?, ?)").run(id, to, JSON.stringify(body));
};
const on = { extra: { SUBSCRIPTION_MAIL: '1' } };

test('weekly late: a report published 4 days after its week ended is mailed, even after an earlier issue', async () => {
  const now = Date.now();
  const { db, sql, raw } = setup(now);
  await subscribe(sql, 'uA', { weekly: true });
  // An earlier issue exists, so this report is not the first one this cron sees.
  raw.prepare("INSERT INTO mail_issues(kind,issue,status,reason,created_at,finished_at) VALUES ('weekly',?,'skipped','stale',?,?)").run('0'.repeat(64), T0, T0);
  raw.exec("DELETE FROM public_reports");
  const to = day(now - 4 * DAY);
  addReport(raw, REPORT_ID, day(now - 10 * DAY), to);
  raw.exec("UPDATE entries SET created_at=updated_at");
  raw.prepare("UPDATE entries SET created_at=?, updated_at=? WHERE id='new-one'").run(new Date(now - 5 * DAY).toISOString(), new Date(now - 5 * DAY).toISOString());
  publish(raw, REPORT_ID, new Date(now - 60_000).toISOString(), to);
  const p = provider();
  const r = await run(env(db, on), p);
  assert.deepEqual(r.opened.map((o: any) => o.status), ['sending'], 'ended 4 days ago, published a minute ago: new');
  assert.equal(p.sent.length, 1);
});

test('weekly grace: published longer ago than the grace period is stale, and the period is configurable', async () => {
  const now = Date.now();
  for (const [grace, expected] of [[undefined, 'stale'], ['30', 'sending']] as const) {
    const { db, sql, raw } = setup(now);
    await subscribe(sql, 'uA', { weekly: true });
    publish(raw, REPORT_ID, new Date(now - 10 * DAY).toISOString(), day(now - DAY));
    const r = await run(env(db, { extra: { SUBSCRIPTION_MAIL: '1', ...(grace ? { SUBSCRIPTION_MAIL_WEEKLY_GRACE_DAYS: grace } : {}) } }), provider());
    assert.equal(r.opened[0].status === 'skipped' ? r.opened[0].reason : r.opened[0].status, expected);
  }
});

test('weekly: a repeated trigger does not mail the same issue to the same subscriber twice', async () => {
  const { db, sql, raw } = setup();
  await subscribe(sql, 'uA', { weekly: true });
  await subscribe(sql, 'uB', { weekly: true });
  const p = provider();
  const e = env(db, on);
  const results = await Promise.all([run(e, p), run(e, p), run(e, p)]);
  await run(e, p);
  assert.equal(p.sent.length, 2, 'one mail each');
  assert.equal(raw.prepare("SELECT count(*) AS n FROM mail_deliveries WHERE kind='weekly'").get()!.n, 2);
  assert.equal(raw.prepare("SELECT count(*) AS n FROM mail_issues WHERE kind='weekly'").get()!.n, 1);
  assert.ok(results.every((r: any) => r.alerts.length === 0));
});

test('weekly alert: subscribers but no new report for 9 days or more', async () => {
  const now = Date.now();
  {
    const { db, sql } = setup(now - 12 * DAY);
    await subscribe(sql, 'uA', { weekly: true });
    const r = await run(env(db, on), provider());
    assert.deepEqual(r.alerts.map((a: any) => [a.reason, a.subscribers, a.daysSince ?? a.why]), [['no_new_issue', 1, 13], ['skipped_issue', 1, 'stale']]);
  }
  {
    const { db } = setup(now - 12 * DAY);
    assert.deepEqual((await run(env(db, on), provider())).alerts, [], 'nobody subscribed: nothing to alert');
  }
  {
    const { db, sql } = setup(now);
    await subscribe(sql, 'uA', { weekly: true });
    assert.deepEqual((await run(env(db, on), provider())).alerts, [], 'a fresh report: no alert');
  }
});

test('weekly alert (#1285): daysSince is a calendar-day count that does not depend on the time of day', async () => {
  // 2026-10-28 15:59:59Z is still the 28th in Asia/Shanghai; one second later it is the 29th.
  const edge = Date.UTC(2026, 9, 28, 16, 0, 0);
  for (const at of [edge - 1000, edge, edge - 15 * 3600_000, edge + 7 * 3600_000, edge + 8 * 3600_000 - 1000]) {
    const { db, sql } = setup(at - 12 * DAY);
    await subscribe(sql, 'uA', { weekly: true });
    const r = await run(env(db, on), provider(), () => at);
    const a = r.alerts.find((x: any) => x.reason === 'no_new_issue');
    assert.equal(a?.daysSince, 13, new Date(at).toISOString());
    assert.equal(a?.reportTo, day(at - 13 * DAY));
  }
  // The count steps once, at the zone's midnight (16:00Z).
  const { db, sql } = setup(edge - 12 * DAY);
  await subscribe(sql, 'uA', { weekly: true });
  const before = (await run(env(db, on), provider(), () => edge - 1000)).alerts.find((x: any) => x.reason === 'no_new_issue');
  const after = (await run(env(db, on), provider(), () => edge)).alerts.find((x: any) => x.reason === 'no_new_issue');
  assert.deepEqual([before?.daysSince, after?.daysSince], [12, 13]);
});

test('weekly alert: a skipped week and a gap between two reports', async () => {
  const now = Date.now();
  const { db, sql, raw } = setup(now);
  await subscribe(sql, 'uA', { weekly: true });
  raw.exec("UPDATE entries SET created_at='2026-01-01T00:00:00.000Z', updated_at='2026-01-01T00:00:00.000Z'");
  raw.exec("DELETE FROM public_reports");
  addReport(raw, 'a'.repeat(64), day(now - 28 * DAY), day(now - 22 * DAY));
  addReport(raw, REPORT_ID, day(now - 7 * DAY), day(now - DAY));
  const r = await run(env(db, on), provider());
  assert.deepEqual(r.alerts.map((a: any) => [a.reason, a.missingDays ?? a.why]), [['gap', 14]]);
});

test('weekly alert (#1253): a quiet week (empty issue) does not alert, a stale one still does', async () => {
  const now = Date.now();
  const { db, sql, raw } = setup(now);
  await subscribe(sql, 'uA', { weekly: true });
  raw.exec("UPDATE entries SET created_at='2026-01-01T00:00:00.000Z', updated_at='2026-01-01T00:00:00.000Z'");
  for (let i = 0; i < 3; i++) {
    const r = await run(env(db, on), provider());
    assert.deepEqual(r.alerts, [], `run ${i}: empty week, no alert`);
  }
  assert.equal((raw.prepare("SELECT reason FROM mail_issues WHERE kind='weekly'").get() as any).reason, 'empty');
});

test('weekly alert (#1253): the gap alert goes once the late issue has been mailed', async () => {
  const now = Date.now();
  const { db, sql, raw } = setup(now);
  await subscribe(sql, 'uA', { weekly: true });
  raw.exec("DELETE FROM public_reports");
  addReport(raw, 'a'.repeat(64), day(now - 28 * DAY), day(now - 22 * DAY));
  addReport(raw, REPORT_ID, day(now - 7 * DAY), day(now - DAY));
  const first = await run(env(db, on), provider());
  assert.deepEqual(first.alerts.map((a: any) => a.reason), ['gap'], 'the run that opens the issue reports the missing weeks');
  assert.equal((raw.prepare("SELECT status FROM mail_issues WHERE kind='weekly'").get() as any).status, 'done');
  const later = await run(env(db, on), provider());
  assert.deepEqual(later.alerts, [], 'mailed: no gap alert until the next issue');
});

test('weekly late (#1253): an old report without a publish time is not backfilled, a recent one is', async () => {
  const now = Date.now();
  for (const [ago, expected] of [[40, 'stale'], [10, 'sending']] as const) {
    const { db, sql, raw } = setup(now);
    await subscribe(sql, 'uA', { weekly: true });
    raw.prepare("INSERT INTO mail_issues(kind,issue,status,reason,created_at,finished_at) VALUES ('weekly',?,'skipped','stale',?,?)").run('0'.repeat(64), T0, T0);
    raw.exec("DELETE FROM public_reports");
    addReport(raw, REPORT_ID, day(now - (ago + 6) * DAY), day(now - ago * DAY));
    raw.exec("UPDATE entries SET created_at=updated_at");
    raw.prepare("UPDATE entries SET created_at=?, updated_at=? WHERE id='new-one'").run(new Date(now - (ago + 1) * DAY).toISOString(), new Date(now - (ago + 1) * DAY).toISOString());
    const p = provider();
    const r = await run(env(db, on), p);
    assert.equal(r.opened[0].status === 'skipped' ? r.opened[0].reason : r.opened[0].status, expected, `${ago} days old`);
    assert.equal(p.sent.length, expected === 'sending' ? 1 : 0);
  }
});

test('weekly alert log (#1253): once per hour per alert set, whatever minute the cron lands on', async () => {
  const { alertsToLog } = await import('../gateway/worker/subscription-mail.js');
  const a = [{ reason: 'gap', subscribers: 1, missingDays: 7 }];
  const h = Date.UTC(2026, 9, 28, 3, 0, 0);
  assert.equal(alertsToLog([], h), false);
  assert.equal(alertsToLog(a, h + 37 * 60_000), true, 'minute 37 still logs');
  assert.equal(alertsToLog(a, h + 47 * 60_000), false, 'same hour: once');
  assert.equal(alertsToLog(a, h + 3600_000 + 5 * 60_000), true, 'next hour');
  assert.equal(alertsToLog([{ reason: 'no_new_issue', subscribers: 1, reportTo: 'x', daysSince: 9 }], h + 3600_000 + 15 * 60_000), true, 'a different alert logs at once');
  assert.equal(alertsToLog([], h + 7200_000), false);
});

// #1649: weekly and release HTML share the login mail shell. The plain text, the unsubscribe headers
// and who gets mail stay as they are; only the rendered HTML changes.
const WEEK = { id: 'f'.repeat(64), from: '2026-10-26', to: '2026-11-01' };
const ZONE = 'Asia/Shanghai';
const IN_WEEK = '2026-10-27T02:00:00.000Z';
const mailEntry = (i: number, over: Partial<mail.MailEntry> = {}): mail.MailEntry => ({
  id: `e${i}`, title: `标题 ${i}`, conclusion: `结论 ${i}`, path: `a/e${i}`, createdAt: IN_WEEK, updatedAt: IN_WEEK, ...over,
});
const unsubLinks = (kind: 'weekly' | 'release') => {
  const token = 'ab'.repeat(32);
  return {
    page: `${SITE}unsubscribe#u=u1&k=${kind}&t=${token}`,
    oneClick: `${SITE}api/mail/unsubscribe?u=u1&k=${kind}&t=${token}`,
  };
};

function assertSharedLayout(html: string, page: string) {
  assert.equal(html.match(/<!doctype/gi)?.length, 1, 'one document');
  assert.match(html, /class="jj-card"/);
  assert.match(html, /name="color-scheme" content="light dark"/);
  assert.match(html, /prefers-color-scheme: dark/);
  assert.match(html, /src="https:\/\/site\.example\.org\/mail-mascot\.png"/);
  assert.match(html, /这封邮件由夹夹自动发送，请不要直接回复。/);
  const card = html.indexOf('jj-card');
  const unsub = html.indexOf('>退订<');
  const auto = html.indexOf('这封邮件由夹夹自动发送');
  assert.ok(card !== -1 && unsub !== -1 && auto !== -1 && card < unsub && unsub < auto, 'unsubscribe is inside the card, above the auto-send line');
  assert.ok(html.includes(`href="${page.replace(/&/g, '&amp;')}"`), 'the body link is the confirm page, escaped');
  assert.doesNotMatch(html, /color:#888/, 'the old bare footer is gone');
  assert.doesNotMatch(html, /<script/i);
}

test('weekly mail HTML (#1649): shared layout, entry cards, report button, escaped titles', () => {
  const links = unsubLinks('weekly');
  const content = mail.weeklyContent([mailEntry(1, { title: '缓存怎么做', conclusion: '先测量再缓存。', path: 'a/new-one' })], WEEK, SITE, ZONE);
  assert.ok(content);
  assert.doesNotMatch(content.html, /<!doctype/i, 'the stored body is the fragment; the shell is applied per recipient');
  assert.match(content.html, /class="jj-item"/, 'each entry is a card');
  assert.doesNotMatch(content.html, /<ul|<h3/, 'no bare list markup');
  assert.match(content.html, /看完整周报/);
  const msg = mail.personalMessage('reader@example.org', content, 'weekly', links, false);
  assertSharedLayout(msg.html!, links.page);
  assert.match(msg.html!, /jj-btn[\s\S]*看完整周报/);
  assert.match(msg.html!, /10 月 26 日 至 11 月 1 日/);
  assert.match(msg.html!, /href="https:\/\/site\.example\.org\/a\/new-one"/);
  assert.match(msg.text, /缓存怎么做/);
  assert.match(msg.text, new RegExp(`完整周报：${SITE}reports\\?id=f{64}`));
  assert.match(msg.text, new RegExp(`不想再收这种邮件：${links.page.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.equal(msg.headers?.['List-Unsubscribe'], `<${links.oneClick}>`);
  assert.equal(msg.headers?.['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.doesNotMatch(msg.subject, /测试/);

  const many = mail.weeklyContent(Array.from({ length: 21 }, (_, i) => mailEntry(i)), WEEK, SITE, ZONE)!;
  assert.match(many.text, /还有更多，见完整周报。/);
  assert.match(many.html, /还有更多，见完整周报。/);
  assert.equal(many.html.match(/jj-item/g)?.length, 20, 'the mail lists at most MAX_ITEMS cards');

  const hostile = mail.weeklyContent([mailEntry(1, { title: '<img src=x onerror=alert(1)>', conclusion: 'a<b>c & "d"' })], WEEK, SITE, ZONE)!;
  const hostileMsg = mail.personalMessage('reader@example.org', hostile, 'weekly', links, false);
  assert.match(hostileMsg.html!, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(hostileMsg.html!, /a&lt;b&gt;c &amp; &quot;d&quot;/);
  assert.equal(hostileMsg.html!.match(/<img\b/g)?.length, 1, 'the only image is the mascot');
  assert.doesNotMatch(hostileMsg.html!, /<b>/);

  const staged = mail.personalMessage('reader@example.org', content, 'weekly', links, true);
  assert.match(staged.subject, /^\[测试\] /);
  assert.match(staged.html!, /测试环境/);
  assert.match(staged.html!, /\[测试\]/);
});

test('release mail HTML (#1649): shared layout, styled notes, site button, escaped title', () => {
  const links = unsubLinks('release');
  const content = mail.releaseContent({
    version: 'v0.9.0', name: 'v0.9.0 · <新>', date: '2026-11-01', anchor: 'v0-9-0', body: '**网站**\n\n- 一行说明。',
    html: '<p>正文 <code>npm</code></p><ul><li>见 <a href="/updates">更新公告</a> 与 <a href="https://example.com/x">外链</a></li></ul><h2>小节</h2>',
  }, SITE);
  assert.doesNotMatch(content.html, /<!doctype/i);
  assert.match(content.html, /&lt;新&gt;/);
  assert.doesNotMatch(content.html, /<新>/);
  assert.match(content.html, /<p class="jj-muted"/);
  assert.match(content.html, /<code class="jj-ink/);
  assert.match(content.html, /<li class="jj-muted"/);
  assert.match(content.html, /<h2 class="jj-ink"/);
  assert.match(content.html, /<a class="jj-link"[^>]*href="https:\/\/site\.example\.org\/updates"/);
  assert.match(content.html, /href="https:\/\/example\.com\/x"/);
  assert.match(content.html, /在网站上看/);
  assert.match(content.text, /一行说明。/);
  assert.match(content.text, new RegExp(`在网站上看：${SITE}updates#v0-9-0`));
  const msg = mail.personalMessage('reader@example.org', content, 'release', links, false);
  assertSharedLayout(msg.html!, links.page);
  assert.match(msg.html!, /jj-btn[\s\S]*在网站上看/);
  assert.equal(msg.headers?.['List-Unsubscribe'], `<${links.oneClick}>`);
  assert.equal(msg.subject, '夹夹更新公告：v0.9.0 · <新>');
});
