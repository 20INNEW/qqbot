/** Offline unit tests for the dashboard API client (audit #7). Synthetic responses only. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { ApiError, api, hasItems, isStatsShape, isTransient, parseResponse } from '../src/api.ts'

const LEAK = /Unexpected|DOCTYPE|JSON|SyntaxError|position|srv|private|internal|<|trace/i
const html = (status: number) => new Response('<!DOCTYPE html><title>502 Bad Gateway</title><p>/srv/private/trace-SYNTHETIC</p>', { status, headers: { 'Content-Type': 'text/html' } })
const json = (status: number, body: unknown, type = 'application/json; charset=utf-8') => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': type } })
async function failure(response: Response, options = {}) {
  try { await parseResponse(response, options) } catch (e) { assert.ok(e instanceof ApiError); return e }
  assert.fail('expected failure')
}

test('HTML 502 gateway page reports status without parsing or leaking the body', async () => {
  const e = await failure(html(502))
  assert.equal(e.status, 502); assert.equal(e.kind, 'http'); assert.match(e.message, /HTTP 502/); assert.doesNotMatch(e.message, LEAK)
  assert.equal(isTransient(e), true)
})
test('empty 504 is a timeout, not a JSON error', async () => {
  const e = await failure(new Response(null, { status: 504 }))
  assert.match(e.message, /超时（HTTP 504）/); assert.doesNotMatch(e.message, LEAK)
})
test('malformed and non-JSON 200 responses are controlled format errors', async () => {
  for (const response of [json(200, '{"items": [ {"id": "broken"'), json(200, ''), html(200), json(200, 'null')]) {
    const e = await failure(response, { validate: hasItems })
    assert.equal(e.kind, 'format'); assert.equal(e.message, '服务返回了无法识别的数据，请稍后重试'); assert.equal(isTransient(e), true)
  }
})
test('only exact reviewed 4xx server messages are shown; everything else is fixed status text', async () => {
  assert.equal((await failure(json(400, { error: '问答查询参数无效' }))).message, '问答查询参数无效')
  assert.equal((await failure(json(404, { error: '内容暂不可用' }))).message, '内容暂不可用')
  assert.equal((await failure(json(401, { ok: false, error: '密码错误' }))).message, '密码错误')
  assert.equal((await failure(json(401, { ok: false, error: '当前密码错误' }))).message, '当前密码错误')
  assert.equal((await failure(json(400, { ok: false, error: '密码至少 12 个字符' }))).message, '密码至少 12 个字符')
  assert.equal((await failure(json(400, { error: '搜索最多 120 字' }))).message, '搜索最多 120 字')
  assert.equal((await failure(json(400, { error: '话题参数不正确' }))).message, '话题参数不正确')
  assert.equal((await failure(json(400, { error: '日期无效' }))).message, '日期无效')
  assert.equal((await failure(json(400, { error: '未知的 section' }))).message, '未知的 section')
  assert.equal((await failure(json(400, { error: '区间过长' }))).message, '区间过长')
  assert.equal((await failure(json(404, { error: '话题不存在' }))).message, '话题不存在')
  assert.equal((await failure(json(429, { ok: false, error: '尝试过多，请 42 秒后再试' }))).message, '尝试过多，请 42 秒后再试')
  assert.equal((await failure(json(404, { error: 'not found' }))).message, '内容暂不可用')
  assert.equal((await failure(new Response('forbidden /srv/x', { status: 403, headers: { 'Content-Type': 'text/plain' } }))).message, '没有权限访问此内容')
})
test('unknown server error text never reaches the UI (synthetic secrets, paths, debug)', async () => {
  const MARKERS = /SYNTHETIC|私有|凭据|@|\/|\\|at |stack|\{|token|尝试过多，请 x/i
  const unknown = [
    '加载失败，凭据=SYNTHETIC_SECRET_MARKER', '读取 /私有/凭据 失败', '读取 C:\\用户\\私有 失败', '联系 synthetic-user@example.invalid 处理',
    '失败 {"token":"SYNTHETIC_SECRET_MARKER","path":"/srv/x"}', '错误\n    at handler (/srv/app/server.ts:10:5)', '内容暂不可用 SYNTHETIC',
    '密码错误 ', '尝试过多，请 x 秒后再试', '尝试过多，请 1 秒后再试 SYNTHETIC', 'Ｕｎｉｃｏｄｅ／私有／路径', { nested: 'SYNTHETIC' }, 42,
  ]
  for (const status of [400, 401, 403, 404, 409, 429]) for (const error of unknown) {
    const e = await failure(json(status, { error }))
    assert.doesNotMatch(e.message, MARKERS, `${status} ${JSON.stringify(error)}`); assert.doesNotMatch(e.message, LEAK)
  }
  assert.equal((await failure(json(400, { error: '读取 /私有/凭据 失败' }))).message, '请求未完成（HTTP 400），请稍后重试')
  assert.equal((await failure(json(409, { error: 'canary_disabled' }))).message, '请求未完成（HTTP 409），请稍后重试')
})
test('every 5xx uses fixed HTTP status text, even for known or secret-bearing JSON errors', async () => {
  assert.equal((await failure(json(503, { error: '加载失败，凭据=SYNTHETIC_SECRET_MARKER' }))).message, '服务暂时不可用（HTTP 503），请稍后重试')
  assert.equal((await failure(json(503, { error: '面经暂时不可用' }))).message, '服务暂时不可用（HTTP 503），请稍后重试')
  assert.equal((await failure(json(500, { error: 'internal error' }))).message, '服务暂时不可用（HTTP 500），请稍后重试')
  assert.equal((await failure(json(504, { error: '读取 /私有/凭据 失败' }))).message, '服务响应超时（HTTP 504），请稍后重试')
})
test('auth, permission, not-found and bad-request are not transient (must hide cached data)', async () => {
  for (const status of [400, 401, 403, 404]) assert.equal(isTransient(await failure(json(status, { error: 'x' }))), false)
  for (const status of [429, 500, 502, 503]) assert.equal(isTransient(await failure(json(status, { error: 'x' }))), true)
})
test('successful JSON passes through and validators reject wrong shapes', async () => {
  assert.deepEqual(await parseResponse(json(200, { items: [1], total: 1 }), { validate: hasItems }), { items: [1], total: 1 })
  assert.deepEqual(await parseResponse(json(200, { a: 1 }, 'application/problem+json')), { a: 1 })
  await failure(json(200, { totalUser: 1 }), { validate: isStatsShape })
})
test('api() maps network failures and rethrows aborts untouched', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch https://origin-internal.example') }
    await assert.rejects(api('/api/x'), (e: unknown) => e instanceof ApiError && e.kind === 'network' && !LEAK.test(e.message))
    const controller = new AbortController(); controller.abort()
    globalThis.fetch = async () => { throw new DOMException('aborted', 'AbortError') }
    await assert.rejects(api('/api/x', undefined, controller.signal), (e: unknown) => e instanceof DOMException && e.name === 'AbortError')
    let init: RequestInit | undefined
    globalThis.fetch = async (_url, i) => { init = i; return json(200, { ok: true }) }
    await api('/api/public/meta', undefined, undefined, true); assert.equal(init?.credentials, 'omit')
  } finally { globalThis.fetch = original }
})
test('behind Cloudflare Access (staging mark) public requests carry the cookie; without the mark they stay credential-free (#360)', async () => {
  const original = globalThis.fetch, g = globalThis as { document?: unknown }, doc = g.document
  const page = (content: string | null) => ({ querySelector: (s: string) => content !== null && s === 'meta[name="qqbot-public-credentials"]' ? { content } : null })
  // Synthetic Access: a request without its cookie is redirected to a cross-origin login page, which fetch reports as a network error.
  globalThis.fetch = async (_url, init) => { if (init?.credentials === 'omit') throw new TypeError('Failed to fetch'); return json(200, { ok: true }) }
  try {
    g.document = page('same-origin')
    assert.deepEqual(await api('/api/public/stats', undefined, undefined, true), { ok: true })
    for (const content of [null, '', 'include', 'omit']) {
      g.document = page(content)
      await assert.rejects(api('/api/public/stats', undefined, undefined, true), (e: unknown) => e instanceof ApiError && e.kind === 'network', String(content))
    }
  } finally { globalThis.fetch = original; g.document = doc }
})
