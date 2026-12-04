import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseQaSnapshot, snapshotAllZero } from '../src/admin/metrics/qa-metrics.ts'
import { parseCohort, parseMetrics, parseSnapshot } from '../src/admin/users/users-metrics.ts'
import { isAnalyticsSnapshot, normalizeSnapshot, snapshotAvailability, summarizeSnapshot } from '../src/admin/traffic-snapshot.ts'
import { isUsageCrawlers } from '../src/admin/traffic-crawlers.ts'
import { isGroupWire, isHealthWire, isOpsDetailWire, normalizeGroupTab, normalizeHealth, normalizeHealthOps } from '../src/admin/wire.ts'
import { parseHealth, parseOps } from '../src/admin/health.ts'

// #1215: bodies the real Worker handlers produced over invented rows (test/admin-metrics-contract.ts in the repo root
// regenerates and pins this file), run through the dashboard's own validators.
const FROM = '2026-10-20'
const TO = '2026-10-21'
const fixture = JSON.parse(readFileSync(new URL('../../test/fixtures/admin-metrics-real.json', import.meta.url), 'utf8'))
const bodies = async () => structuredClone(fixture)

test('问答: the snapshot the Worker writes, with its QQ source kind, is readable', async () => {
  const { snapshot, emptySnapshot } = await bodies();
  assert.deepEqual(snapshot.items[0].json.sources.byKind, { 搜索引擎: 1, 'AI 搜索': 0, QQ: 1, 其他外链: 0, 直接: 1 });
  const parsed = parseQaSnapshot(snapshot);
  assert.ok(parsed && parsed.available, 'a real body is not "无法识别的数据"');
  if (!parsed || !parsed.available) return;
  assert.equal(parsed.asOf, TO);
  assert.deepEqual(parsed.topQuestions, [{ text: '怎么投简历', count: 1 }]);
  assert.equal(snapshotAllZero(parsed), false);
  assert.deepEqual(parseQaSnapshot(emptySnapshot), { available: false });
});

test('问答: only sensitive fields are refused, not source kinds', async () => {
  const { snapshot } = await bodies();
  const plant = (mutate: (item: any) => void) => {
    const copy = structuredClone(snapshot);
    mutate(copy.items[0]);
    return parseQaSnapshot(copy);
  };
  assert.equal(plant(item => { item.json.email = 'x'; }), null);
  assert.equal(plant(item => { item.json.sources.qq = 12; }), null, 'a qq key outside byKind is still refused');
  assert.equal(plant(item => { item.json.sources.byKind.QQ = 'someone'; }), null, 'a source kind must hold a count');
  assert.equal(plant(item => { item.json.sources.byKind.QQ = 7; })?.available, true);
});

test('用户与留存: metrics, weekly cohort and the login/onboarding snapshot are all readable', async () => {
  const { users, usage, snapshot, emptySnapshot } = await bodies();
  const metrics = parseMetrics(users);
  assert.ok(metrics);
  assert.equal(metrics?.activeAccounts.value, 1);
  const cohort = parseCohort(usage, FROM, TO);
  assert.ok(cohort && cohort.weeks.length > 0);
  const view = parseSnapshot(snapshot);
  assert.ok(view);
  assert.equal(view?.kind, 'ready');
  if (view?.kind === 'ready') assert.equal(view.login.pageOpens, 1);
  assert.ok(parseSnapshot(emptySnapshot));
});

test('流量: sources, pages and crawlers read the real snapshot and usage bodies', async () => {
  const { snapshot, emptySnapshot, usage } = await bodies();
  assert.equal(isAnalyticsSnapshot(snapshot), true);
  const days = normalizeSnapshot(snapshot);
  assert.equal(snapshotAvailability(days, TO), 'ok');
  const summary = summarizeSnapshot(days, FROM, TO);
  assert.equal(summary.sources.total, 3);
  assert.equal(summary.sources.byKind.QQ, 1);
  assert.equal(summary.sources.byKind.搜索引擎, 1);
  assert.equal(summary.sources.byKind.直接, 1);
  assert.deepEqual(summary.pages.map(page => page.path).sort(), ['/', '/entries', '/login']);
  assert.equal(isAnalyticsSnapshot(emptySnapshot), true);
  assert.equal(snapshotAvailability(normalizeSnapshot(emptySnapshot), '2026-09-02'), 'missing');
  assert.equal(isUsageCrawlers(usage), true);
  assert.equal(usage.crawlers.items[0].bot, 'Googlebot');
});

test('群聊: the group body maps to the tab, alerts come from the health snapshot', async () => {
  const { group, health } = await bodies();
  assert.equal(isGroupWire(group), true);
  assert.equal(isHealthWire(health), true);
  const tab = normalizeGroupTab(group, health.alerts);
  assert.equal(tab.metrics?.answers.value, 4);
  assert.equal(tab.metrics?.answers.previous, 1);
  assert.deepEqual(tab.metrics?.answers.byStatus, { ok: 1, refused: 1, failed: 1, timeout: 0, aborted: 0, dropped: 1 });
  assert.deepEqual(tab.metrics?.answers.byFailure.map(item => item.code).sort(), ['queue', 'rate_limit']);
  assert.equal(tab.metrics?.answers.fallback, 1);
  assert.equal(tab.metrics?.answers.toolCalls, 8);
  assert.equal(tab.metrics?.refusals.value, 1);
  assert.deepEqual(tab.metrics?.alerts, { ingestAlerting: 1, previous: null, ingestFailures: 5, mentionOpen: 1 });
  assert.equal(normalizeGroupTab(group, null).metrics?.alerts, null);
  assert.equal(isGroupWire({ ...group, status: { ok: group.status.ok } }), false);
});

test('系统健康: health and ops bodies map to the cards', async () => {
  const { health, ops } = await bodies();
  assert.equal(isOpsDetailWire(ops), true);
  const trend = normalizeHealth(health);
  assert.ok(parseHealth(trend), 'the model is one the tab already accepts');
  assert.deepEqual(trend.metrics?.web.failed, { value: 1, previous: 0 });
  assert.equal(trend.metrics?.web.fallback, null);
  assert.deepEqual(trend.metrics?.group.fallback, { value: 1, previous: 0 });
  assert.deepEqual(trend.metrics?.group.daily.map(point => point.day), [FROM, TO]);
  assert.deepEqual(trend.metrics?.alerts.ingestFailures, { value: 5, previous: null });
  const detail = normalizeHealthOps(ops);
  assert.ok(parseOps({ ...detail, metrics: { ...detail.metrics, crawler5xx: { value: 0, previous: 0 }, feedbackBacklog: { value: 0, previous: 0 } } }));
  assert.equal(detail.metrics?.reportWindow, 'abnormal');
  assert.deepEqual(detail.metrics?.runs, { total: 2, published: 1, abnormal: 1 });
  assert.deepEqual(detail.metrics?.mail.failed, { value: 1, previous: 0 });
  assert.deepEqual(detail.metrics?.mail.sent, { value: 1, previous: 0 });
  assert.equal(detail.metrics?.quarantine.empty?.kind, 'source-missing');
  assert.equal(isHealthWire({ ...health, alerts: undefined }), false);
});
