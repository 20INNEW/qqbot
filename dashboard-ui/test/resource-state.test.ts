/** Offline unit tests for scoped resource state (audit #5/#6). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { ApiError } from '../src/api.ts'
import { current, settle, type Resource } from '../src/resource-state.ts'

const e503 = new ApiError('http', 503, '服务暂时不可用（HTTP 503），请稍后重试')
const A = '/api/public/conversations?page=1&q=a', B = '/api/public/conversations?page=1&q=b'

test('same-scope transient refresh failure keeps the last good data and flags it', () => {
  const ok = settle<string>(undefined, A, { data: 'good' })
  const failed = settle(ok, A, { error: e503 })
  assert.deepEqual(current(failed, A), { data: 'good', error: undefined, refreshError: e503, loading: false })
  assert.deepEqual(current(settle(failed, A, { data: 'new' }), A).refreshError, undefined)
})
test('initial failure has no data and is distinct from a refresh failure', () => {
  const failed = settle<string>(undefined, A, { error: e503 })
  assert.deepEqual(current(failed, A), { data: undefined, error: e503, refreshError: undefined, loading: false })
})
test('a different scope never shows the previous scope data, loading or failed', () => {
  const ok = settle<string>(undefined, A, { data: 'scope A' })
  assert.deepEqual(current(ok, B), { data: undefined, error: undefined, refreshError: undefined, loading: true })
  const failedB = settle(ok, B, { error: e503 })
  assert.equal(current(failedB, B).data, undefined); assert.equal(current(failedB, B).error, e503)
  assert.equal(current(ok, null).loading, false)
})
test('401/403/404/400 on refresh hide previously visible data', () => {
  for (const status of [400, 401, 403, 404]) {
    const withdrawn = settle(settle<string>(undefined, A, { data: 'visible' }), A, { error: new ApiError('http', status, 'x') })
    assert.equal(current(withdrawn, A).data, undefined); assert.equal(current(withdrawn, A).refreshError, undefined)
  }
})
test('network and malformed-body refresh failures are retained as transient', () => {
  for (const error of [new ApiError('network', 0, 'n'), new ApiError('format', 200, 'f')]) {
    const state: Resource<string> = settle(settle<string>(undefined, A, { data: 'v' }), A, { error })
    assert.equal(current(state, A).data, 'v')
  }
})
