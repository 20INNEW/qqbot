/** The cards read what GET /api/admin/metrics really sends (#1215). Synthetic bodies, shaped like gateway/worker/admin-metrics-route.js. */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  attentionItems, isGroupWire, isOpsWire, isQaMetrics, isQaWire, isUsersWire, normalizeGroup, normalizeOps, normalizeQa, normalizeUsers,
} from '../src/admin/metrics-client.ts'
import { readQaDetail } from '../src/admin/metrics/qa-metrics.ts'

const head = (section: string) => ({
  section, zone: 'Australia/Melbourne', from: '2026-10-21', to: '2026-10-27',
  previous: { from: '2026-10-14', to: '2026-10-20' }, asOf: '2026-10-27T12:30:00.000Z',
})

const qa = {
  ...head('qa'),
  questions: { current: 128, previous: 110, ratio: 0.16 },
  status: {
    ok: { current: 114, previous: 100, ratio: 0.14 }, failed: { current: 6, previous: 4, ratio: 0.5 },
    timeout: { current: 3, previous: 2, ratio: 0.5 }, aborted: { current: 2, previous: 2, ratio: 0 },
  },
  successRate: { current: 0.9125, previous: 0.974, points: -0.06 },
  rateLimited: { current: null, previous: null, points: null },
  guestShare: { current: 0.4, previous: 0.44, points: -0.04 },
  accountShare: { current: 0.6, previous: 0.56, points: 0.04 },
  missedShare: { current: 0.125, previous: 0.1, points: 0.025 },
  p50Ms: { current: 2800, previous: 3200, ratio: -0.125 },
  p95Ms: { current: 2400, previous: null, ratio: null },
  days: [{ day: '2026-10-21', questions: 18 }],
}

test('the real qa body is accepted and mapped to the card envelope', () => {
  assert.equal(isQaWire(qa), true)
  const body = normalizeQa(qa as never)
  assert.equal(isQaMetrics(body), true)
  assert.equal(body.previousFrom, '2026-10-14')
  assert.equal(body.previousTo, '2026-10-20')
  assert.equal(body.empty, null)
  assert.deepEqual(body.metrics?.questions, { value: 128, previous: 110 })
  assert.deepEqual(body.metrics?.successRate, { value: 91.3, previous: 97.4 })
  assert.deepEqual(body.metrics?.p95Ms, { value: 2400, previous: null })
  const detail = readQaDetail(body)
  assert.equal(detail?.p50Ms?.value, 2800)
  assert.equal(detail?.outcomes?.failed.value, 6)
  assert.equal(detail?.retrievedZeroRate?.value, 12.5)
})

test('a zero-traffic qa body shows numbers, not an unreadable response', () => {
  const idle = {
    ...qa,
    questions: { current: 0, previous: 0, ratio: null },
    successRate: { current: null, previous: null, points: null },
    p50Ms: { current: null, previous: null, ratio: null }, p95Ms: { current: null, previous: null, ratio: null },
  }
  assert.equal(isQaWire(idle), true)
  assert.deepEqual(normalizeQa(idle as never).metrics?.questions, { value: 0, previous: 0 })
})

test('users, group and ops bodies are accepted', () => {
  const users = { ...head('users'), activeAccounts: { value: 12, previous: 9, delta: 3, ratio: 1.33 } }
  const group = { ...head('group'), answered: { current: 40, previous: 50, ratio: -0.2 } }
  const ops = { ...head('ops'), reports: {}, mail: {} }
  assert.equal(isUsersWire(users), true)
  assert.deepEqual(normalizeUsers(users as never).metrics?.activeAccounts, { value: 12, previous: 9 })
  assert.equal(isGroupWire(group), true)
  assert.deepEqual(normalizeGroup(group as never).metrics?.answers, { value: 40, previous: 50 })
  assert.equal(isOpsWire(ops), true)
  const overview = normalizeOps(ops as never)
  assert.equal(overview.metrics, null)
  assert.equal(overview.empty?.kind, 'source-missing')
  assert.deepEqual(attentionItems({ successRate: normalizeQa(qa as never).metrics?.successRate }), [
    { id: 'success-rate', text: '成功率比上一个等长区间低了 6.1 个百分点。' },
  ])
})

test('malformed bodies are still refused', () => {
  assert.equal(isQaWire({ ...qa, previous: undefined }), false)
  assert.equal(isQaWire({ ...qa, questions: { current: '1', previous: 0 } }), false)
  assert.equal(isQaWire({ ...qa, section: 'users' }), false)
  assert.equal(isQaWire({ ...qa, from: 'yesterday' }), false)
  assert.equal(isUsersWire({ ...head('users') }), false)
})
