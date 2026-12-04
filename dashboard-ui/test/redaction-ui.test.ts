// #1258: the dashboard page uses the very same redaction rule as the server (src/redaction.ts). Synthetic numbers only.
import assert from 'node:assert/strict'
import test from 'node:test'
import { looksPrivate } from '../../src/redaction.ts'
import { looksPrivate as uiLooksPrivate, maskGapReport } from '../src/admin/gap-metrics.ts'

// Written forms of an account number that must be caught, a date-shaped one included (#1258).
const LEAKS = ['QQ：1234-5678-90', 'QQ(2026-10-19)', 'QQ（2026-10-19）', 'qq#20261019', 'QQ账号 2026-10-19', 'QQ账号：12345678', 'QQ群 2026 1019', 'QQ群号 123456789', '加Q 20261019', '加Q 1234 5678', 'Q号 2026-10-19', 'Q号：12345678', '扣扣 1234 5678 90'];
// Kept: a version, a date range, a school year, ordinary dates.
const KEEPS = ['QQ 9.0.8 更新了', 'QQ 9.0.8', '2026-10-19-2026-10-25 的周报', '2026-10-19 至 2026-10-25', '2026-27 校招', '2026-2027 校招', '2026年10月 面经', '10月19日-10月25日 面经', 'faq号 怎么看'];

test('call site: the dashboard page uses the very same rule', () => {
  assert.equal(uiLooksPrivate, looksPrivate);
  for (const text of LEAKS) assert.equal(uiLooksPrivate(text), true, text);
  for (const text of KEEPS) assert.equal(uiLooksPrivate(text), false, text);
  const report = { week: null, weeks: [], asOf: null, metrics: { total: 1, pending: 1, filled: 0, ignored: 0, reappeared: 0, searches: null, zeroResults: null, zeroRate: null },
    items: [{ id: 1, topic: 'QQ(2026-10-19)', samples: ['QQ：1234-5678-90', 'QQ 9.0.8'], count: 1, kind: 'missing_content', status: 'pending', suggestion: '', statusAt: null, reappeared: null }] } as const;
  const masked = maskGapReport(report as never);
  assert.equal(masked.items[0].topic, '[已隐藏]');
  assert.deepEqual(masked.items[0].samples, ['QQ 9.0.8']);
});
