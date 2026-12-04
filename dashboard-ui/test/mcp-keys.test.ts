/** MCP keys (#1296): the shapes the Worker sends, the limit, and the lines the page shows. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { authHeader, canCreate, createdKey, dayOf, liveKeys, mcpKeyList, mcpQuota, quotaAskRule, quotaRule, usedLine, exhaustedLine, quotaExhausted, usedToday, type McpKey } from '../src/public/mcp-keys.ts'

const key = (over: Partial<McpKey> = {}): McpKey => ({ id: '0123456789abcdef', label: 'Cursor', display: 'jj_abcd…wxyz', createdAt: '2026-10-29T01:00:00.000Z', lastUsedOn: null, revokedAt: null, ...over })
const SECRET = `jj_${'A'.repeat(43)}`

test('the list: only the shape the Worker sends', () => {
  const list = { keys: [key()], max: 5, endpoint: 'https://site.example/mcp', quota: null }
  assert.deepEqual(mcpKeyList(list), list)
  for (const bad of [null, 'x', {}, { keys: [], max: '5', endpoint: 'x' }, { keys: [{ id: 1 }], max: 5, endpoint: 'x' }, { keys: [{ ...key(), revokedAt: 5 }], max: 5, endpoint: 'x' }, { keys: [], max: 5 }]) assert.equal(mcpKeyList(bad), null)
})

test('a created key: the row and a well-formed secret, nothing else accepted', () => {
  assert.deepEqual(createdKey({ key: key(), secret: SECRET }), { key: key(), secret: SECRET })
  for (const bad of [null, { key: key() }, { key: key(), secret: 'jj_short' }, { key: key(), secret: `sk_${'A'.repeat(43)}` }, { key: { id: 1 }, secret: SECRET }]) assert.equal(createdKey(bad), null)
})

test('revoked keys do not count against the limit', () => {
  const keys = [1, 2, 3, 4, 5].map(i => key({ id: String(i).repeat(16) }))
  assert.equal(canCreate({ keys, max: 5, endpoint: '', quota: null }), false)
  assert.equal(canCreate({ keys: [...keys.slice(0, 4), key({ id: '6'.repeat(16), revokedAt: '2026-10-29T02:00:00.000Z' })], max: 5, endpoint: '', quota: null }), true)
  assert.equal(liveKeys({ keys: [key(), key({ revokedAt: '2026-10-29T02:00:00.000Z' })], max: 5, endpoint: '', quota: null }).length, 1)
})

test('lines on the page', () => {
  assert.equal(usedLine(key()), '还没用过')
  assert.equal(usedLine(key({ lastUsedOn: '2026-10-28' })), '最近使用 2026-10-28')
  assert.equal(usedLine(key({ revokedAt: '2026-10-29T17:00:00.000Z' })), '已吊销（2026-10-30）', 'the Beijing day, not the UTC day')
  assert.equal(dayOf('2026-10-29T01:00:00.000Z'), '2026-10-29')
  assert.equal(authHeader(SECRET), `Authorization: Bearer ${SECRET}`)
})

test('quota: the numbers on the page are the ones the Worker sent (#1537)', () => {
  const q = { daily: 123, perMinute: 7, used: 45, resetsAt: '2026-11-03T00:00:00.000Z' }
  assert.deepEqual(mcpQuota(q), q)
  assert.match(quotaRule(q), /每天 123 次、每分钟 7 次/, 'no number is written in the page code')
  assert.match(quotaRule(q), /所有 key 和授权的客户端共用/)
  assert.match(quotaAskRule, /ask.*网页「问夹夹」每天的提问次数/)
  assert.equal(usedToday(q), '今日已用 45 / 123 次，北京时间 08:00 重置')
  assert.equal(usedToday({ ...q, used: null }), null, 'unknown use is not shown as 0')
  assert.equal(mcpKeyList({ keys: [], max: 5, endpoint: 'x', quota: q })?.quota?.daily, 123)
  assert.equal(mcpKeyList({ keys: [], max: 5, endpoint: 'x' })?.quota, null, 'an older Worker: rules only absent, the card still works')
  for (const bad of [null, {}, { ...q, daily: '300' }, { ...q, used: -1 }, { ...q, used: 1.5 }, { ...q, resetsAt: 5 }, { ...q, perMinute: undefined }]) assert.equal(mcpQuota(bad), null, JSON.stringify(bad))
})

test('quota: 300/300 shows the used-up state (#1552)', () => {
  const q = { daily: 300, perMinute: 20, used: 299, resetsAt: '2026-11-03T00:00:00.000Z' }
  assert.equal(quotaExhausted(q), false)
  assert.equal(quotaExhausted({ ...q, used: 300 }), true)
  assert.equal(quotaExhausted({ ...q, used: 305 }), true)
  assert.equal(quotaExhausted({ ...q, used: null }), false, 'unknown use is not "used up"')
  const full = { ...q, used: 300 }
  const at = (iso: string) => Date.parse(iso)
  assert.equal(exhaustedLine(full, at('2026-11-02T10:00:00Z')), '额度已用完，明天北京时间 08:00 重置', 'Beijing 18:00: tomorrow')
  assert.equal(exhaustedLine(full, at('2026-11-02T16:00:00Z')), '额度已用完，今天北京时间 08:00 重置', 'Beijing 00:00: same day')
  assert.equal(exhaustedLine(full, at('2026-11-02T23:59:00Z')), '额度已用完，今天北京时间 08:00 重置', 'Beijing 07:59: same day')
  assert.equal(usedToday(full), '今日已用 300 / 300 次', 'the reset time is said once, not twice')
  assert.equal((usedToday(full) ?? '').includes('08:00'), false)
})
