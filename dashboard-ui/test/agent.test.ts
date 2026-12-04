/** Offline tests for the 问夹夹 side chat (#227): the stream protocol of #215 and the panel rules. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { BUSY_NOTICE, QUOTA_NOTICE, REPEAT_WINDOW_MS, conversationStaysOpen, nextAction, rateLimitText, retryAfterSeconds, sameQuestionAgain, sendBlocked, stopOnLeave, stopServerTurn, agentOffersRetry, agentStatus, answerRetryOffered, applyEvent, canDelete, hideBindCode, deletedOpen, deletePath, hasReadMark, isQuota, originLabel, qqPrivateOff, QQ_OFF_SUBTITLE, readOnlyThread, threadSubtitle, OUTPUTTING, panelOpenAfterLoad, panelOpenAfterPageChange, quotaHeldOnSend, quotaNote, refusal, SEARCHING, shownQuota, sseParser, streamChat, suggestions, THINKING, TIMED_OUT, waitLabel, type AgentContext, type RecentQuestion } from '../src/public/agent.ts'
import { sameOriginPath } from '../src/public/links.ts'

const sse = (...events: [string, unknown][]) => events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('')
/** A fetch that answers with the given status and body, streaming the body in small pieces. */
function fakeFetch(status: number, body: string, type = 'text/event-stream', pieces = 7, headers: Record<string, string> = {}) {
  const calls: { url: string; body: unknown }[] = []
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) })
    const bytes = new TextEncoder().encode(body)
    const stream = new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < bytes.length; i += pieces) c.enqueue(bytes.slice(i, i + pieces)); c.close() } })
    return new Response(stream, { status, headers: { 'content-type': type, ...headers } })
  }) as unknown as typeof fetch
  return { impl, calls }
}
const signal = () => new AbortController().signal

test('sse: events split across chunks, CRLF, comments and multi-line data', () => {
  const parse = sseParser()
  assert.deepEqual(parse('event: delta\r\nda'), [])
  assert.deepEqual(parse('ta: {"text":"你"}\r\n\r\n: keep-alive\n\nevent: done\ndata: a\ndata: b\n\n'), [{ event: 'delta', data: '{"text":"你"}' }, { event: 'done', data: 'a\nb' }])
})

test('stream: delta appends, replace swaps what is shown, done is final, error ends it', () => {
  assert.deepEqual(applyEvent('先', { event: 'delta', data: '{"text":"说"}' }), { text: '先说', status: 'streaming' })
  assert.deepEqual(applyEvent('半截内容', { event: 'replace', data: '{"text":"重来"}' }), { text: '重来', status: 'streaming' })
  assert.deepEqual(applyEvent('x', { event: 'done', data: '{"text":"最终","remaining":3}' }), { text: '最终', status: 'done', remaining: 3 })
  assert.deepEqual(applyEvent('x', { event: 'done', data: '{"text":"最终","provider":"command-code"}' }), { text: '最终', status: 'done' }, 'Command Code is gone (#988)')
  assert.deepEqual(applyEvent('x', { event: 'done', data: '{"text":"最终","provider":"deepseek-official"}' }), { text: '最终', status: 'done', provider: 'deepseek-official' })
  assert.deepEqual(applyEvent('x', { event: 'done', data: '{"text":"最终","provider":"gpt-6"}' }), { text: '最终', status: 'done' }, 'only the web provider is kept')
  assert.deepEqual(applyEvent('x', { event: 'error', data: '{"code":"failed"}' }), { text: 'x', status: 'failed' })
  assert.deepEqual(applyEvent('x', { event: 'error', data: '{"code":"aborted"}' }), { text: 'x', status: 'stopped' })
  assert.deepEqual(applyEvent('x', { event: 'error', data: '{"code":"timeout"}' }), { text: 'x', status: 'failed', reason: 'timeout' })
  assert.deepEqual(applyEvent('先', { event: 'status', data: '{"phase":"thinking"}' }), { text: '先', status: 'streaming', phase: 'thinking' })
  assert.deepEqual(applyEvent('', { event: 'status', data: '{"phase":"search"}' }), { text: '', status: 'streaming', phase: 'search' })
  assert.deepEqual(applyEvent('先', { event: 'status', data: '{"phase":"secret","text":"思考原文"}' }), { text: '先', status: 'streaming' }, 'an unknown phase does not change the answer')
  assert.deepEqual(applyEvent('x', { event: 'delta', data: 'not json' }), { text: 'x', status: 'streaming' })
})

test('chat: a finished answer reports first-token and total time, and the retrieved count from done', async () => {
  let n = 0
  const times = [1_000, 1_300, 2_000]
  const now = () => times[n++] ?? 2_000
  const { impl } = fakeFetch(200, sse(
    ['delta', { text: '先' }],
    ['delta', { text: '说' }],
    ['done', { text: '先说', remaining: 4, retrieved: 2, threadId: 't1' }],
  ))
  const out = await streamChat('问题', {}, signal(), () => {}, impl, now)
  assert.equal(out.status, 'done')
  if (out.status !== 'done') return
  assert.equal(out.retrieved, 2)
  assert.equal(out.firstTokenMs, 300)
  assert.equal(out.totalMs, 1000)
})

test('chat: a full answer streams to done, sends the page as context and returns the new thread', async () => {
  const { impl, calls } = fakeFetch(200, sse(['delta', { text: '先说' }], ['delta', { text: '结论' }], ['replace', { text: '先说结论：' }], ['delta', { text: '能不拆就不拆。' }], ['done', { text: '先说结论：能不拆就不拆。', remaining: 17, threadId: 't-new' }]))
  const shown: string[] = []
  const context: AgentContext = { kind: 'entry', id: 'split-agents', title: '什么时候该拆 agent' }
  const out = await streamChat('展开讲讲', { context }, signal(), t => shown.push(t), impl)
  assert.equal(out.status, 'done')
  if (out.status !== 'done') return
  assert.equal(out.text, '先说结论：能不拆就不拆。')
  assert.equal(out.remaining, 17)
  assert.equal(out.threadId, 't-new')
  assert.equal(typeof out.firstTokenMs, 'number')
  assert.ok((out.totalMs ?? 0) >= (out.firstTokenMs ?? 0))
  assert.equal(shown.at(-1), '先说结论：能不拆就不拆。')
  assert.ok(shown.includes('先说结论'), 'deltas show as they arrive')
  assert.deepEqual(calls[0].body, { message: '展开讲讲', context: { kind: 'entry', id: 'split-agents' } }, 'no threadId: a new thread (#296)')
  const backed = fakeFetch(200, sse(['done', { text: '备用回答', provider: 'deepseek-official' }]))
  const backedOut = await streamChat('回退', {}, signal(), () => {}, backed.impl)
  assert.equal(backedOut.status, 'done')
  if (backedOut.status === 'done') assert.equal(backedOut.provider, 'deepseek-official')
  const foreign = fakeFetch(200, sse(['done', { text: '不该露出', provider: 'openai-codex' }]))
  const foreignOut = await streamChat('别的', {}, signal(), () => {}, foreign.impl)
  assert.equal(foreignOut.status, 'done')
  if (foreignOut.status === 'done') assert.equal('provider' in foreignOut, false)
})

test('threads (#296): a follow-up goes into its thread; a thread that is gone is said plainly', async () => {
  const { impl, calls } = fakeFetch(200, sse(['done', { text: '接着说', threadId: 't1' }]))
  await streamChat('再问一句', { threadId: 't1' }, signal(), () => {}, impl)
  assert.deepEqual(calls[0].body, { message: '再问一句', threadId: 't1' })
  assert.equal(refusal(404, { error: '找不到这个对话', code: 'not_found' }).kind, 'gone')
  assert.equal(refusal(404, { error: 'not found' }).kind, 'off', 'without the code it still means the web agent is off')
  assert.deepEqual(['web', 'qq_private', 'qa:abc', 'entry:e1'].map(originLabel), ['网页', 'QQ 私聊', '从原始讨论开始', '从答案开始'])
})

test('chat: progress before the answer is not the first token, and a timeout stays distinct from stop', async () => {
  let n = 0
  const times = [1_000, 2_000, 5_000, 9_000]
  const now = () => times[n++] ?? 9_000
  const phases: (string | null)[] = []
  const { impl } = fakeFetch(200, sse(
    ['status', { phase: 'thinking' }],
    ['status', { phase: 'search' }],
    ['delta', { text: '正文' }],
    ['done', { text: '正文' }],
  ))
  const out = await streamChat('问题', {}, signal(), (text, phase) => phases.push(phase ?? `text:${text}`), impl, now)
  assert.equal(out.status, 'done')
  if (out.status !== 'done') return
  assert.equal(out.firstTokenMs, 1_000, 'the two status events do not consume the clock or count as text')
  assert.equal(out.totalMs, 4_000)
  assert.deepEqual(phases, ['thinking', 'search', 'text:正文'])
  const timed = fakeFetch(200, sse(['status', { phase: 'thinking' }], ['error', { code: 'timeout' }]))
  const timedOut = await streamChat('问题', {}, signal(), () => {}, timed.impl)
  assert.equal(timedOut.status, 'failed')
  if (timedOut.status === 'failed') assert.equal(timedOut.reason, 'timeout')
  assert.equal('firstTokenMs' in timedOut, false)
  const replaced = fakeFetch(200, sse(['status', { phase: 'search' }], ['replace', { text: '' }], ['delta', { text: '重来' }]))
  const again: (string | null)[] = []
  await streamChat('问题', {}, signal(), (_text, phase) => again.push(phase), replaced.impl)
  assert.deepEqual(again, ['search', 'thinking', null], 'clearing the draft returns to thinking, and the body hides the hint')
})

test('chat: an answer cut off halfway keeps what was shown and reports the failure', async () => {
  const { impl } = fakeFetch(200, sse(['delta', { text: '说到一半' }]))
  assert.deepEqual(await streamChat('问题', {}, signal(), () => {}, impl), { status: 'failed', text: '说到一半' })
  const errored = fakeFetch(200, sse(['delta', { text: '一半' }], ['error', { code: 'failed' }]))
  assert.deepEqual(await streamChat('问题', {}, signal(), () => {}, errored.impl), { status: 'failed', text: '一半' })
})

test('chat: refusals before any output — quota, busy, no permission, login, off', async () => {
  const refused = async (status: number, body: unknown) => {
    const { impl } = fakeFetch(status, JSON.stringify(body), 'application/json')
    const out = await streamChat('问题', {}, signal(), () => {}, impl)
    assert.equal(out.status, 'refused')
    return out.status === 'refused' ? out.notice : null
  }
  assert.deepEqual(await refused(429, { error: '今天的网页夹夹次数已用完，明天再来', code: 'quota' }), { kind: 'quota', text: QUOTA_NOTICE })
  assert.deepEqual(await refused(429, { error: '上一个问题还在回答中', code: 'busy' }), { kind: 'busy', text: '夹夹还在回答上一句，可以点停止后马上问' }, 'busy always says to stop (#1331)')
  assert.deepEqual(await refused(403, { error: '绑定 QQ 并且在群里之后才能使用网页夹夹' }), { kind: 'blocked', text: '绑定 QQ 并且在群里之后才能使用网页夹夹' })
  assert.equal((await refused(401, { error: '请先登录' }))?.kind, 'login')
  assert.match((await refused(401, { error: 'x', code: 'login' }))?.text ?? '', /免费问一次/, 'a visitor who used the free question')
  assert.equal((await refused(429, { error: '今天的免费提问已经用完了，登录后可以继续问', code: 'login' }))?.kind, 'login', 'guest daily limits ask for a login, not a wait')
  assert.equal((await refused(404, { error: 'not found' }))?.kind, 'off')
  assert.equal(refusal(502, null).kind, 'failed')
  assert.equal(refusal(400, null).kind, 'invalid')
  assert.equal((await refused(504, { error: TIMED_OUT, code: 'timeout' }))?.text, TIMED_OUT)
  assert.equal(refusal(504, null).text, TIMED_OUT)
})

test('chat: quota, busy and a rate limit are three different 429 refusals (#1632)', async () => {
  const one = async (body: unknown, headers: Record<string, string> = {}) => {
    const { impl } = fakeFetch(429, JSON.stringify(body), 'application/json', 7, headers)
    const out = await streamChat('问题', {}, signal(), () => {}, impl)
    assert.equal(out.status, 'refused')
    return out.status === 'refused' ? out : null
  }
  const quota = await one({ error: '今天的网页夹夹次数已用完，明天再来', code: 'quota' })
  const busy = await one({ error: '上一个问题还在回答中', code: 'busy' })
  const limited = await one({ error: '请求过于频繁，请稍后再试', retryAfter: 45 }, { 'retry-after': '60' })
  const bare = await one({ error: '请求过于频繁，请稍后再试' })
  assert.deepEqual([quota?.notice.kind, busy?.notice.kind, limited?.notice.kind, bare?.notice.kind], ['quota', 'busy', 'rate_limited', 'rate_limited'])
  assert.equal(quota?.notice.text, QUOTA_NOTICE)
  assert.equal(busy?.notice.text, BUSY_NOTICE)
  assert.equal(limited?.notice.text, rateLimitText(60), 'the header wins over the body')
  assert.equal(limited?.notice.retryAfter, 60)
  assert.equal(bare?.notice.retryAfter, undefined)
  assert.equal(bare?.notice.text, rateLimitText(undefined))
  for (const out of [quota, busy, limited]) assert.equal(out?.httpStatus, 429)
  assert.equal(sendBlocked(quota?.notice), true)
  assert.equal(sendBlocked(limited?.notice), false)
  assert.equal(sendBlocked(busy?.notice), false)
  assert.equal(retryAfterSeconds('0'), undefined)
  assert.equal(retryAfterSeconds('90'), 90)
})

test('chat: HTTP 429 puts httpStatus on the refusal', async () => {
  const { impl } = fakeFetch(429, JSON.stringify({ error: '今天的网页夹夹次数已用完', code: 'quota' }), 'application/json')
  const out = await streamChat('问题', {}, signal(), () => {}, impl)
  assert.equal(out.status, 'refused')
  if (out.status === 'refused') assert.equal(out.httpStatus, 429)
  const blocked = fakeFetch(403, JSON.stringify({ error: 'no' }), 'application/json')
  const other = await streamChat('问题', {}, signal(), () => {}, blocked.impl)
  assert.equal(other.status, 'refused')
  if (other.status === 'refused') assert.equal(other.httpStatus, undefined)
})

test('chat: stopping halfway is not a failure', async () => {
  const controller = new AbortController()
  const impl = (async () => {
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(sse(['delta', { text: '开头' }]))); controller.signal.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError'))) } })
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
  }) as unknown as typeof fetch
  const out = streamChat('问题', {}, controller.signal, () => controller.abort(), impl)
  assert.deepEqual(await out, { status: 'stopped', text: '开头' })
})

test('panel: starters follow the page; the quota line follows the viewer', () => {
  assert.equal(suggestions(null).length, 3)
  // #1194: the default starter matches the recent-Q&A capability and never promises chat history.
  const recent = suggestions(null).find(x => /最近/.test(x.label))
  assert.equal(recent?.label, '最近大家在问什么')
  assert.match(recent!.prompt, /最近大家在问什么/)
  assert.ok(!suggestions(null).some(x => /群里在(聊|讨论)什么/.test(x.label + x.prompt)))
  for (const x of suggestions(null).filter(y => y.label !== recent?.label)) assert.doesNotMatch(`${x.label} ${x.prompt}`, /最近|群聊|群里在|群里关于|讨论/)
  assert.match(suggestions({ kind: 'entry', id: 'e', title: 'repo harness' })[0].prompt, /《repo harness》/)
  assert.equal(suggestions({ kind: 'entry', id: 'e', title: 'repo harness' })[0].label, '展开讲讲')
  assert.match(suggestions({ kind: 'topic', id: 't', title: 'Agent 工程' })[0].prompt, /「Agent 工程」/)
  assert.equal(quotaNote({ tier: 'guest', limit: 1, remaining: 1 }), '访客可以先免费问 1 次 · 只查公开内容')
  assert.equal(quotaNote({ tier: 'guest', limit: 1, remaining: 0 }), '登录后每天都能问 · 只查公开内容')
  assert.equal(quotaNote({ tier: 'account', limit: 20, remaining: 18 }), '今天还能问 18 次 · 只查公开内容')
  const account = { tier: 'account' as const, limit: 20, remaining: 18 }
  const held = quotaHeldOnSend(account)
  assert.equal(held, 17)
  assert.equal(quotaNote(shownQuota(account, held)), '今天还能问 17 次 · 只查公开内容')
  assert.equal(quotaNote(shownQuota(account, null)), '今天还能问 18 次 · 只查公开内容')
  assert.deepEqual(shownQuota({ ...account, remaining: 17 }, 17), { ...account, remaining: 17 })
  assert.equal(quotaHeldOnSend({ tier: 'account', limit: 20, remaining: 0 }), null)
  assert.equal(quotaHeldOnSend({ tier: 'guest', limit: 1, remaining: 1 }), 0)
  assert.equal(quotaNote(shownQuota({ tier: 'guest', limit: 1, remaining: 1 }, 0)), '登录后每天都能问 · 只查公开内容')
  assert.equal(OUTPUTTING, '输出中')
  assert.equal(THINKING, '夹夹正在思考…')
  assert.equal(SEARCHING, '正在查资料')
  assert.equal(waitLabel('thinking', 0), THINKING)
  assert.equal(waitLabel('thinking', 999), THINKING)
  assert.equal(waitLabel('thinking', 1000), '夹夹正在思考… 1 秒')
  assert.equal(waitLabel('thinking', 12_400), '夹夹正在思考… 12 秒')
  assert.equal(waitLabel('search', 12_400), SEARCHING, 'a lookup does not show the tool name or the thinking text')
  assert.ok(isQuota({ tier: 'account', limit: 20, remaining: 0 }) && !isQuota({ tier: 'x', limit: 1, remaining: 1 }) && !isQuota(null))
  const panel = fs.readFileSync(new URL('../src/public/AgentPanel.tsx', import.meta.url), 'utf8')
  const chat = fs.readFileSync(new URL('../src/public/use-agent.ts', import.meta.url), 'utf8')
  assert.match(panel, /\{OUTPUTTING\}/)
  assert.match(panel, /waitLabel/)
  assert.match(panel, /TIMED_OUT/)
  assert.doesNotMatch(panel, /正在翻知识库/)
  assert.doesNotMatch(panel, /thinking_delta|toolName/)
  const hold = chat.indexOf('quotaHeldOnSend')
  const stream = chat.indexOf('streamChat(')
  assert.ok(hold > 0 && hold < stream, 'the remaining count drops when the question is sent')
  assert.match(chat, /shownQuota/)
  const refused = chat.slice(chat.indexOf("out.status === 'refused'"))
  assert.match(refused, /setHeldRemaining\(null\)/)
})

test('links: answers link to this site in place, everything else stays external or plain', () => {
  const origin = 'https://site.example'
  assert.equal(sameOriginPath('https://site.example/entries?id=e1#top', origin), '/entries?id=e1#top')
  assert.equal(sameOriginPath('/entries?id=e1', origin), '/entries?id=e1')
  for (const other of ['https://other.example/entries', '//other.example/x', 'javascript:alert(1)', 'mailto:a@b.c', '']) assert.equal(sameOriginPath(other, origin), null, other)
})

test('panel (#545): refresh starts closed, and a different page closes it', () => {
  assert.equal(panelOpenAfterLoad(), false)
  assert.equal(panelOpenAfterPageChange(true, 'home', 'trends'), false)
  assert.equal(panelOpenAfterPageChange(true, 'home', 'qa'), false)
  assert.equal(panelOpenAfterPageChange(true, 'entry', 'entry'), true, 'the same page keeps it open')
  assert.equal(panelOpenAfterPageChange(false, 'qa', 'qa'), false)
})

test('leaving the home conversation keeps it open; other pages still close (#1709)', () => {
  assert.equal(conversationStaysOpen(false, 'home', 'workspace', true), true, 'the answer was on the home page')
  assert.equal(conversationStaysOpen(false, 'home', 'workspace', false), false, 'an empty home still leaves the panel closed')
  assert.equal(conversationStaysOpen(false, 'entry', 'qa', true), false, 'a normal page change still closes it')
  assert.equal(conversationStaysOpen(true, 'qa', 'qa', true), true)
})

const recent = (over: Partial<RecentQuestion> = {}): RecentQuestion => ({ text: '同样的问题', at: 1_000, accountKey: 'acct-a', answerId: 'a1', ...over })

test('same question within a minute prompts; a different question, a later minute, or another account does not (#1709)', () => {
  const now = recent().at + REPEAT_WINDOW_MS
  assert.equal(sameQuestionAgain(recent(), '同样的问题', 'acct-a', now)?.answerId, 'a1')
  assert.equal(sameQuestionAgain(recent(), '  同样的问题  ', 'acct-a', now)?.answerId, 'a1', 'the text that would be sent')
  assert.equal(sameQuestionAgain(recent(), '同样的问题', 'acct-a', recent().at + REPEAT_WINDOW_MS + 1), null, 'past one minute')
  assert.equal(sameQuestionAgain(recent(), '另一句', 'acct-a', now), null)
  assert.equal(sameQuestionAgain(recent(), '同样的问题', 'acct-b', now), null, 'another account')
  assert.equal(sameQuestionAgain(recent(), '同样的问题', '', now), null, 'a visitor has no account')
  assert.equal(sameQuestionAgain(null, '同样的问题', 'acct-a', now), null)
  assert.equal(sameQuestionAgain(recent({ text: '同样的问题' }), '同样的问题呀', 'acct-a', now), null)
})

test('deleting web conversations (#225): never the QQ thread; the open thread resets the panel', () => {
  assert.equal(canDelete('qq'), false, 'the QQ private chat is QQ memory')
  assert.equal(canDelete('AbCdEfGhIjKlMnOp'), true)
  assert.equal(deletePath('AbCd_EfGh-IjKlMn'), '/api/agent/threads/AbCd_EfGh-IjKlMn/delete')
  assert.equal(deletePath('a/b'), '/api/agent/threads/a%2Fb/delete')
  assert.equal(deletePath(), '/api/agent/threads/delete-all')
  assert.equal(deletedOpen('t1', 't1'), true)
  assert.equal(deletedOpen('t1', 't2'), false)
  assert.equal(deletedOpen('t1'), true, 'delete all takes the open web thread too')
  assert.equal(deletedOpen('qq'), false, 'but never the QQ thread')
  assert.equal(deletedOpen(null), false)
})

test('read marks (#1004): opening a web thread marks it read, the QQ thread has no read mark', () => {
  assert.equal(hasReadMark('qq'), false)
  assert.equal(hasReadMark('AbCdEfGhIjKlMnOp'), true)
})

test('agent status (#350): a temporary shutdown or any other quota failure keeps the entry and offers retry', () => {
  const quota = { tier: 'account', limit: 20, remaining: 20 }
  assert.equal(agentStatus({}), 'loading')
  assert.equal(agentOffersRetry('loading'), false, 'the entry stays hidden until the first answer')
  assert.equal(agentStatus({ data: quota }), 'on')
  assert.equal(agentOffersRetry('on'), false)
  for (const error of [{ kind: 'http', status: 404 }, { kind: 'http', status: 502 }, { kind: 'http', status: 401 }, { kind: 'network', status: 0 }, { kind: 'format', status: 200 }] as const) {
    assert.equal(agentStatus({ error }), 'error', JSON.stringify(error))
    assert.equal(agentOffersRetry('error'), true, JSON.stringify(error))
  }
  assert.equal(agentStatus({ data: quota, error: { kind: 'network', status: 0 } }), 'on', 'a failed refresh keeps the last good answer')
})

test('retry (#821): a cut-off answer offers 重新问一次, except to a visitor whose free question is used up', () => {
  assert.equal(answerRetryOffered({ last: true, first: false, busy: false, login: false }), true)
  assert.equal(answerRetryOffered({ last: true, first: false, busy: false, login: true }), false, 'the visitor gets the login card instead')
  assert.equal(answerRetryOffered({ last: true, first: false, busy: true, login: false }), false)
  assert.equal(answerRetryOffered({ last: false, first: false, busy: false, login: false }), false)
  assert.equal(answerRetryOffered({ last: true, first: true, busy: false, login: false }), false, 'nothing to ask again before the first question')
  const panel = fs.readFileSync(new URL('../src/public/AgentPanel.tsx', import.meta.url), 'utf8')
  assert.match(panel, /canRetry=\{answerRetryOffered\(\{[^}]*\blogin \}\)\}/, 'the side panel passes its login state')
})

test('#901: with qqPrivateOff on the quota the QQ thread is read-only; without it nothing changes', () => {
  assert.ok(isQuota({ tier: 'account', limit: 20, remaining: 3, qqPrivateOff: true }))
  assert.equal(qqPrivateOff({ tier: 'account', limit: 20, remaining: 3, qqPrivateOff: true }), true)
  for (const q of [null, undefined, { tier: 'account' as const, limit: 20, remaining: 3 }, { tier: 'account' as const, limit: 20, remaining: 3, qqPrivateOff: false }]) assert.equal(qqPrivateOff(q), false)
  assert.equal(readOnlyThread('qq', true), true)
  assert.equal(readOnlyThread('qq', false), false, 'flag missing or false: the QQ thread still takes questions')
  assert.equal(readOnlyThread('AbCdEfGhIjKlMnOp', true), false, 'web threads are not affected')
  assert.equal(readOnlyThread(null, true), false)
  assert.equal(QQ_OFF_SUBTITLE, 'QQ 私聊（已停用）· 只能查看')
  assert.equal(threadSubtitle('qq', 'QQ 私聊', true), QQ_OFF_SUBTITLE)
  assert.equal(threadSubtitle('qq', 'QQ 私聊', false), 'QQ 私聊')
  assert.equal(threadSubtitle('t1', '评测集多大', true), '评测集多大')
  assert.equal(threadSubtitle(null, '', true), '只查群里公开的内容，回答带出处')
})

test('#1331: busy copy, the stop call, the leave beacon, and what a question typed mid-answer does', async () => {
  assert.equal(BUSY_NOTICE, '夹夹还在回答上一句，可以点停止后马上问')
  assert.equal(nextAction(false, false, 'replace'), 'send')
  assert.equal(nextAction(false, true, 'queue'), 'send', 'nothing is running: ask now')
  assert.equal(nextAction(true, false, 'replace'), 'replace', 'default: stop the running one, answer this')
  assert.equal(nextAction(true, true, 'replace'), 'replace')
  assert.equal(nextAction(true, false, 'queue'), 'queue')
  assert.equal(nextAction(true, true, 'queue'), 'queue-full', 'at most one waits')
  const TURN = '0b9c8e6e-1f4a-4c53-9d2e-7a1b3c5d7e9f'
  const seen: { url: string; method?: string; keepalive?: boolean; credentials?: string; body?: unknown }[] = []
  const ok = (async (url: string, init: RequestInit) => { seen.push({ url, method: init.method, keepalive: init.keepalive, credentials: init.credentials, body: init.body }); return new Response('{"ok":true}') }) as unknown as typeof fetch
  assert.equal(await stopServerTurn(TURN, ok), true)
  assert.deepEqual(seen, [{ url: '/api/agent/stop', method: 'POST', keepalive: true, credentials: 'same-origin', body: JSON.stringify({ turnId: TURN }) }], 'the stop names this turn')
  assert.equal(await stopServerTurn(null, ok), true)
  assert.equal(seen[1].body, '{}', 'without an id (busy notice after a refresh) the body carries none; the server only accepts that from an account')
  assert.equal(await stopServerTurn(TURN, (async () => { throw new Error('offline') }) as unknown as typeof fetch), false, 'never throws')
  assert.equal(await stopServerTurn(TURN, (async () => new Response('', { status: 503 })) as unknown as typeof fetch), false)
  const beacons: string[] = []
  assert.equal(stopOnLeave(TURN, (url: string) => { beacons.push(url); return true }), true)
  assert.deepEqual(beacons, ['/api/agent/stop'])
  assert.equal(stopOnLeave(TURN, undefined), false)
})

// #1460: 绑定类固定回答不存库、没有 turnId；页面不给它「有用/没用」，也不把绑定码留在 sessionStorage。
test('a fixed answer reaches the page as fixed without a turnId', () => {
  const step = applyEvent('', { event: 'done', data: '{"text":"步骤","remaining":3,"retrieved":0,"fixed":true}' })
  assert.equal(step.fixed, true)
  assert.equal(step.turnId, undefined)
  assert.equal(applyEvent('', { event: 'done', data: '{"text":"答","turnId":"t1"}' }).fixed, undefined)
})

test('fixed answers get no feedback row and no reserved space, and the bind code is masked before it is stored', () => {
  const panel = fs.readFileSync(new URL('../src/public/AgentPanel.tsx', import.meta.url), 'utf8')
  assert.match(panel, /m\.state === 'done' && m\.text && !m\.fixed && <AnswerFeedback/)
  assert.match(panel, /const reserve = latest && m\.state === 'done' && !!m\.text && !m\.fixed/)
  const chat = fs.readFileSync(new URL('../src/public/use-agent.ts', import.meta.url), 'utf8')
  assert.match(chat, /if \(out\.fixed\) update\(question\.id, \{ text: hideBindCode\(text\) \}\)/)
  for (const raw of ['K7MQ4XW9', 'k7mq-4xw9', '绑定 K7MQ4XW9', 'SK7MQ-4XW9']) {
    const shown = hideBindCode(raw)
    assert.match(shown, /\[绑定码已隐藏\]/)
    assert.doesNotMatch(shown.toUpperCase(), /K7MQ|4XW9/)
  }
  assert.equal(hideBindCode('绑定qq'), '绑定qq')
  assert.equal(hideBindCode('怎么绑定 QQ'), '怎么绑定 QQ')
})
