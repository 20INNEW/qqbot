import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { nodeSql } from '../src/db/sql.js';
import { instantAt } from '../src/report-calendar.js';
import { METRICS_ZONE, parseMetricQuery, type MetricRange } from '../src/admin-metrics/range.js';
import { qaSection } from '../src/admin-metrics/qa.js';
import { P90_ALERT_MS, paceAlert, type PaceDay } from '../src/admin-metrics/pace.js';

// #1332: per-day pace of web 问夹夹 turns and the "p90 over 25 s two days running" note. Rows are invented.
const NOW = Date.parse('2026-10-31T01:00:00.000Z');

function database() {
  const raw = new DatabaseSync(':memory:');
  for (const file of fs.readdirSync('gateway/migrations').filter(name => name.endsWith('.sql')).sort()) raw.exec(fs.readFileSync(path.join('gateway/migrations', file), 'utf8'));
  return raw;
}
const range = (from: string, to: string): MetricRange => {
  const parsed = parseMetricQuery(new URLSearchParams({ section: 'qa', from, to }), NOW);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.range;
};
let n = 0;
function turn(raw: DatabaseSync, day: string, hhmm: string, status: string, ms: number, tools: number, output: number) {
  const stamp = instantAt(day, hhmm, METRICS_ZONE);
  raw.prepare(`INSERT INTO web_agent_turns(id, at, day, status, viewer, target, model, input_tokens, output_tokens, tool_calls, retrieved, ms, r2_key)
    VALUES (?, ?, ?, ?, 'guest', 'web', 'm', 1, ?, ?, 0, ?, ?)`).run(`turn-${String(++n).padStart(4, "0")}`, stamp, stamp.slice(0, 10), status, output, tools, ms, `key-${n}`);
}
const day = (p90Ms: number | null, d = '2026-10-01'): PaceDay => ({ day: d, turns: p90Ms === null ? 0 : 5, p50Ms: p90Ms, p90Ms, over30s: 0, avgToolCalls: null, avgOutputTokens: null });

test('the qa section reports median, p90, turns over 30 s, mean tool calls and mean output tokens per Melbourne day, answered turns only', async () => {
  const raw = database();
  // 10-27: ten answered turns, 1..10 s, one of them 31 s.
  [1, 2, 3, 4, 5, 6, 7, 8, 9, 31].forEach((s, i) => turn(raw, '2026-10-27', `1${i}:00`, 'ok', s * 1000, i % 2 ? 4 : 2, 1000 + i * 100));
  turn(raw, '2026-10-27', '20:00', 'failed', 90_000, 9, 9999);
  turn(raw, '2026-10-27', '21:00', 'aborted', 90_000, 9, 9999);
  turn(raw, '2026-10-29', '10:00', 'ok', 40_000, 6, 3000);
  const body = await qaSection.load(nodeSql(raw), range('2026-10-27', '2026-10-29')) as { pace: PaceDay[]; paceAlert: unknown };
  assert.deepEqual(body.pace.map(d => d.day), ['2026-10-27', '2026-10-28', '2026-10-29']);
  assert.deepEqual(body.pace[0], { day: '2026-10-27', turns: 10, p50Ms: 5000, p90Ms: 9000, over30s: 1, avgToolCalls: 3, avgOutputTokens: 1450 });
  assert.deepEqual(body.pace[1], { day: '2026-10-28', turns: 0, p50Ms: null, p90Ms: null, over30s: 0, avgToolCalls: null, avgOutputTokens: null });
  assert.deepEqual(body.pace[2], { day: '2026-10-29', turns: 1, p50Ms: 40000, p90Ms: 40000, over30s: 1, avgToolCalls: 6, avgOutputTokens: 3000 });
  assert.equal((body.paceAlert as { fired: boolean }).fired, false, 'a day with no turn between two slow days is not "two days in a row"');
});

test('a Melbourne day boundary, not the UTC date, assigns a turn to its day', async () => {
  const raw = database();
  turn(raw, '2026-10-28', '00:30', 'ok', 5000, 1, 100); // Melbourne 00:30 is still 10-27 in UTC
  const body = await qaSection.load(nodeSql(raw), range('2026-10-28', '2026-10-28')) as { pace: PaceDay[] };
  assert.equal(body.pace[0].turns, 1);
  assert.equal(raw.prepare('SELECT day FROM web_agent_turns').get()!.day, '2026-10-27');
});

test('paceAlert fires on two adjacent days over 25 s, not on one, a gap, or exactly 25 s', () => {
  const run = (...ms: (number | null)[]) => paceAlert(ms.map((v, i) => day(v, `2026-10-0${i + 1}`)));
  assert.equal(run(26_000, 27_000).fired, true);
  assert.equal(run(26_000, 27_000).lastDay, '2026-10-02');
  assert.equal(run(26_000).fired, false);
  assert.equal(run(26_000, null, 27_000).fired, false);
  assert.equal(run(26_000, 10_000, 27_000).fired, false);
  assert.equal(run(P90_ALERT_MS, P90_ALERT_MS).fired, false);
  assert.equal(run(10_000, 26_000, 26_000, 26_000).lastDay, '2026-10-04');
  assert.deepEqual(run(), { fired: false, thresholdMs: 25_000, days: 2, lastDay: null });
});

test('the pace query stays on the (day, status) index', () => {
  const raw = database();
  const plan = raw.prepare(`EXPLAIN QUERY PLAN SELECT substr(datetime(at, ?), 1, 10) AS d, ms, tool_calls, output_tokens FROM web_agent_turns WHERE day >= ? AND day <= ? AND at >= ? AND at < ? AND status = 'ok'`).all('+11 hours', '2026-10-01', '2026-10-31', 'a', 'b').map(r => String(r.detail)).join('\n');
  assert.match(plan, /USING (?:COVERING )?INDEX web_agent_turns_day/);
  assert.doesNotMatch(plan, /SCAN web_agent_turns\b/);
});
