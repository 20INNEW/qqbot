import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatRate, isMcpUsage, windowLabel, TOOL_NAME_CELL, TIER_LABEL } from '../src/admin/mcp-usage.ts'

const win = { days: 7, from: '2026-11-02', to: '2026-11-08', activeClients: 2, legacyAnonymousClients: 0, calls: 17, zeroResults: 5, zeroRate: 29.4,
  tools: [{ tool: 'search', calls: 13, zeroResults: 5, zeroRate: 38.5 }], tiers: [{ tier: 'account', calls: 10, zeroResults: 4, contentReturns: 3, activeClients: 1 }] }

test('isMcpUsage accepts the wire shape and rejects broken ones (#1541)', () => {
  assert.equal(isMcpUsage({ asOf: '2026-11-08', rateLimited: null, windows: { week: win, month: { ...win, days: 30 } } }), true)
  assert.equal(isMcpUsage({ asOf: '2026-11-08', windows: { week: { ...win, zeroRate: null, tools: [] }, month: win } }), true)
  assert.equal(isMcpUsage({ asOf: '2026-11-08', windows: { week: win } }), false)
  assert.equal(isMcpUsage({ asOf: '2026-11-08', windows: { week: { ...win, tools: [{ tool: 1 }] }, month: win } }), false)
  assert.equal(isMcpUsage(null), false)
})

test('formatRate shows a dash instead of 0% when there were no calls', () => {
  assert.equal(formatRate(null), '—')
  assert.equal(formatRate(0), '0%')
  assert.equal(formatRate(38.5), '38.5%')
})

test('30 天窗口不叫周活 (#1549)', () => {
  assert.equal(windowLabel(7), '近 7 天周活')
  assert.equal(windowLabel(30), '近 30 天活跃客户端')
  assert.ok(!windowLabel(30).includes('周活'))
})

test('长工具名在窄屏折行，不撑破列；匿名层有标签 (#1549)', () => {
  for (const c of ['break-all', 'max-w-0', 'w-full']) assert.ok(TOOL_NAME_CELL.split(' ').includes(c), c)
  assert.equal(TIER_LABEL.anonymous, '历史匿名')
})
