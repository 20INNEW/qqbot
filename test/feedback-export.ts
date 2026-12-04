import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkTmp } from './tmp-dir.ts';
import os from 'node:os';
import path from 'node:path';
import type { GroupTurnLog } from '../src/group-agent/turn-log.ts';
import { BAD_RATING, MANIFEST_NAME, SUMMARY_NAME, execute, exportFeedback, feedbackSql } from '../eval/feedback-export.ts';
import { REPO_ROOT, TRACES_NAME, parseTraces, readOnlySelect, wranglerArgs } from '../eval/trace-replay.ts';

// Synthetic data only: no real group, member, nickname or chat text.
const tmp = () => mkTmp('feedback-export-');
const trace = (id: string): GroupTurnLog => ({
  v: 1, id, at: '2026-10-20T01:00:00.000Z', ms: 1000, group: 'g-test', document: false, status: 'ok',
  provider: 'deepseek-official', model: 'deepseek-flash', fallback: false, skipped: [], tools: [],
  question: '示例问题', prompt: '【群友 在群里发给你的消息】\n示例问题', system: { sha256: '0'.repeat(64), chars: 10 },
  attempts: [{ provider: 'deepseek-official', id: 'deepseek-flash', called: true, stopReason: 'stop', messages: [{ role: 'assistant', content: [{ type: 'text', text: '示例回答' }], stopReason: 'stop' }] }],
} as unknown as GroupTurnLog);
const row = (fid: number, channel: string, id: string | null, over: Record<string, unknown> = {}) => ({
  fid, channel, created_at: `2026-10-21T00:00:0${fid}.000Z`, trace_grp: id ? 'g-test' : null, trace_id: id,
  truncated: id ? 0 : null, trace: id ? JSON.stringify(trace(id)) : null, ...over,
});
const wrangler = (pages: unknown[][], sent: string[][] = []) => async (a: string[]) => { sent.push(a); return JSON.stringify([{ results: pages[sent.length - 1] ?? [], success: true }]); };
const quiet = { stderr: () => {}, stdout: () => {} };

test('feedbackSql selects only 没用 feedback in the range, read-only, with a cursor free of group and turn ids', () => {
  const sql = feedbackSql({ from: '2026-10-01', to: '2026-10-24', page: 2, after: { at: '2026-10-02T00:00:00.000Z', fid: 7 } });
  assert.ok(readOnlySelect(sql));
  assert.match(sql, new RegExp(`f\\.rating = '${BAD_RATING}' AND f\\.day >= '2026-10-01' AND f\\.day <= '2026-10-24' AND \\(f\\.created_at, f\\.rowid\\) > \\('2026-10-02T00:00:00.000Z', 7\\)`));
  assert.match(sql, /LEFT JOIN group_agent_traces t ON t\.grp = f\.trace_grp AND t\.turn_id = f\.trace_id/);
  assert.match(sql, /ORDER BY f\.created_at, f\.rowid LIMIT 2$/);
  assert.ok(wranglerArgs('staging', sql).includes('qqbot-database-staging'));
  assert.throws(() => feedbackSql({ from: "2026-10-01' OR 1=1 --", to: '2026-10-24', page: 1 }));
  assert.throws(() => feedbackSql({ from: '2026-10-25', to: '2026-10-24', page: 1 }));
  assert.throws(() => feedbackSql({ from: '2026-10-01', to: '2026-10-24', page: 1, after: { at: "x'", fid: 1 } }));
  assert.throws(() => feedbackSql({ from: '2026-10-01', to: '2026-10-24', page: 1, after: { at: '2026-10-02T00:00:00.000Z', fid: -1 } }));
});

test('export writes replay-ready traces once, a manifest per feedback, and a counts-only summary', async () => {
  const pages = [
    [row(1, 'group', '11'), row(2, 'web', null)],
    [row(3, 'group', '11'), row(4, 'group', '12', { truncated: 1 })],
    [],
  ];
  const sent: string[][] = [];
  const out = path.join(tmp(), 'bad');
  const lines: string[] = [];
  const summary = await exportFeedback({ env: 'staging', from: '2026-10-01', to: '2026-10-24', page: 2, out, print: false }, { run: wrangler(pages, sent), stderr: t => lines.push(t), stdout: t => lines.push(t), now: () => new Date('2026-10-27T00:00:00.000Z') });
  assert.deepEqual(summary, { env: 'staging', from: '2026-10-01', to: '2026-10-24', feedback: 4, withTrace: 3, withoutTrace: 1, truncated: 1, traces: 2, byChannel: { group: 3, web: 1 }, exportedAt: '2026-10-27T00:00:00.000Z' });
  assert.equal(sent.length, 3);
  assert.match(sent[1]!.at(-1)!, /> \('2026-10-21T00:00:02\.000Z', 2\)/);
  // The traces file is what `trace-replay.ts replay --traces` reads.
  assert.deepEqual(parseTraces(fs.readFileSync(path.join(out, TRACES_NAME), 'utf8')).map(t => t.id), ['11', '12']);
  const manifest = fs.readFileSync(path.join(out, MANIFEST_NAME), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(manifest.map(m => [m.case, m.channel, m.traceId, m.hasTrace, m.truncated]), [
    ['bad-1', 'group', '11', true, false], ['bad-2', 'web', null, false, false], ['bad-3', 'group', '11', true, false], ['bad-4', 'group', '12', true, true],
  ]);
  assert.equal(manifest[0].feedbackAt, '2026-10-21T00:00:01.000Z');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, SUMMARY_NAME), 'utf8')), summary);
  assert.equal(fs.statSync(out).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(out, TRACES_NAME)).mode & 0o777, 0o600);
  // Nothing but the trace file carries the group key; the commands printed while paging do not either.
  for (const file of [MANIFEST_NAME, SUMMARY_NAME]) assert.doesNotMatch(fs.readFileSync(path.join(out, file), 'utf8'), /g-test/);
  assert.doesNotMatch(lines.join('\n'), /g-test/);
  assert.doesNotMatch(out.replace(os.tmpdir(), ''), /g-test|\d{5,}/);
});

test('--limit stops paging, a repo or existing directory is refused, --print runs nothing', async () => {
  const sent: string[][] = [];
  const out = path.join(tmp(), 'bad');
  const summary = await exportFeedback({ env: 'production', from: '2026-10-01', to: '2026-10-24', page: 2, limit: 3, out, print: false }, { run: wrangler([[row(1, 'group', '1'), row(2, 'group', '2')], [row(3, 'group', '3'), row(4, 'group', '4')]], sent), ...quiet });
  assert.equal(summary!.feedback, 3);
  assert.match(sent[1]!.at(-1)!, /LIMIT 1$/);
  const never = { run: async () => { throw new Error('never'); }, ...quiet };
  await assert.rejects(() => exportFeedback({ env: 'staging', from: '2026-10-01', to: '2026-10-24', page: 2, out, print: false }, never), /已存在/);
  await assert.rejects(() => exportFeedback({ env: 'staging', from: '2026-10-01', to: '2026-10-24', page: 2, out: path.join(REPO_ROOT, 'bad-out'), print: false }, never), /仓库里/);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'bad-out')), false);
  const printed: string[] = [];
  assert.equal(await exportFeedback({ env: 'staging', from: '2026-10-01', to: '2026-10-24', page: 20, out: '', print: true }, { run: never.run, stderr: () => {}, stdout: t => printed.push(t) }), undefined);
  assert.match(printed[0]!, /^npx wrangler d1 execute qqbot-database-staging --remote --json .*answer_feedback/);
});

test('the command line refuses a repository path and bad arguments, and succeeds on a private one', async () => {
  const errors: string[] = [];
  const io = (run?: (a: string[]) => Promise<string>) => ({ stdout: () => {}, stderr: (t: string) => errors.push(t), ...(run ? { run } : {}) });
  assert.equal(await execute(['export', '--env', 'staging', '--from', '2026-10-01', '--to', '2026-10-02', '--out', path.join(REPO_ROOT, 'inside')], io(async () => { throw new Error('never'); })), 1);
  assert.match(errors.at(-1)!, /仓库里/);
  assert.equal(await execute(['export', '--env', 'dev', '--from', '2026-10-01', '--to', '2026-10-02', '--out', path.join(tmp(), 'x')], io()), 1);
  assert.equal(await execute(['export', '--env', 'staging', '--from', '2026-10-01', '--to', '2026-10-02'], io()), 1);
  assert.match(errors.at(-1)!, /--out/);
  const out = path.join(tmp(), 'ok');
  assert.equal(await execute(['export', '--env', 'staging', '--from', '2026-10-01', '--to', '2026-10-02', '--out', out], io(wrangler([[row(1, 'group', '5')]]))), 0);
  assert.match(errors.at(-1)!, /^done feedback=1 withTrace=1 withoutTrace=0 traces=1 out=/);
});
