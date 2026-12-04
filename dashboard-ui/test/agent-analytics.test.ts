/** 问夹夹 usage events (#454): sources, feedback, entry clicks, timing and is_admin.
 * Names stay Chinese, like the events from #440. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  agentEntryEvent, answerEvent, answerIdentity, applyAnswerFeedback, askEvent, citedSource, citedSources, citedSourceEvent, repeatAskEvent,
  eventsForQuestion, feedbackEvent, isAdminFlag, runQuestionTracking, sourceClickEvent, type AnalyticsEvent,
  type AnswerFeedbackSelection,
} from '../src/public/analytics.ts'

const ORIGIN = 'https://site.example'
const names = (events: AnalyticsEvent[]) => events.map(e => e.name)

const WHO = { thread_id: 'thread-1', message_id: 'turn-9' }

test('isAdminFlag is true only for a real admin, and is the function other events reuse', () => {
  assert.equal(isAdminFlag(true), true)
  assert.equal(isAdminFlag(false), false)
  assert.equal(isAdminFlag(undefined), false)
  assert.equal(isAdminFlag('true'), false)
  assert.equal(isAdminFlag(1), false)
})

test('提问 carries retrieved and is_admin; 问夹夹回答成功 carries timing, source_count and the same answer id', () => {
  assert.deepEqual(answerIdentity({ threadId: ' thread-1 ', messageId: 'local', turnId: 'turn-9' }), WHO)
  assert.deepEqual(answerIdentity({ messageId: 'local' }), { thread_id: '', message_id: 'local' })
  assert.deepEqual(askEvent('邮箱用户', '展开讲讲', { retrieved: 2, isAdmin: false, threadId: 'thread-1', turnId: 'turn-9' }), {
    name: '提问', data: { tier: '邮箱用户', q: '展开讲讲', retrieved: 2, ...WHO, is_admin: false },
  })
  assert.deepEqual(askEvent('访客', '你好'), {
    name: '提问', data: { tier: '访客', q: '你好', retrieved: 0, thread_id: '', message_id: '', is_admin: false },
  })
  assert.equal(askEvent('访客', '你好', { retrieved: -1 })?.data.retrieved, 0)
  assert.equal(askEvent('群友', '你好', { isAdmin: true })?.data.is_admin, true)
  assert.deepEqual(answerEvent('done', '群友', '你好', { firstTokenMs: 40, totalMs: 900, sourceCount: 2, isAdmin: true, threadId: 'thread-1', turnId: 'turn-9' }), {
    name: '问夹夹回答成功', data: { tier: '群友', first_token_ms: 40, total_ms: 900, source_count: 2, ...WHO, is_admin: true },
  })
  assert.equal(answerEvent('done', '访客', '你好')?.data.first_token_ms, 0)
  assert.equal(answerEvent('done', '访客', '你好')?.data.total_ms, 0)
  assert.equal(answerEvent('done', '访客', '你好')?.data.source_count, 0)
  assert.equal(answerEvent('stopped', '群友', '你好', { firstTokenMs: 10, totalMs: 20 }), null)
  assert.deepEqual(eventsForQuestion('submit', '访客', '你好', { retrieved: 1 }).map(e => e.data.retrieved), [1])
  assert.deepEqual(eventsForQuestion('done', '访客', '你好', { firstTokenMs: 5, totalMs: 8, sourceCount: 1, threadId: 'thread-1', messageId: 'turn-9' })[0].data, {
    tier: '访客', first_token_ms: 5, total_ms: 8, source_count: 1, ...WHO, is_admin: false,
  })
})

test('a settled turn reports 提问, then 回答成功, then one 引用来源 per cited source', async () => {
  const events: AnalyticsEvent[] = []
  const text = [
    '结论见 [缓存](https://site.example/entries?id=cache)',
    '和 [问答](/discussions?id=qa-1)。',
    '同一条再写一次：[缓存](https://site.example/entries?id=cache)',
  ].join('\n')
  const result = await runQuestionTracking(
    Promise.resolve({ status: 'done' as const, text, retrieved: 3, firstTokenMs: 12, totalMs: 80, threadId: 'thread-1', turnId: 'turn-9' }),
    '邮箱用户', '缓存怎么做', e => events.push(e), { isAdmin: true, origin: ORIGIN, messageId: 'local-answer' },
  )
  assert.equal(result.retrieved, 3)
  assert.deepEqual(names(events), ['提问', '问夹夹回答成功', '引用来源', '引用来源'])
  assert.deepEqual(events[0].data, { tier: '邮箱用户', q: '缓存怎么做', retrieved: 3, ...WHO, is_admin: true })
  assert.deepEqual(events[1].data, { tier: '邮箱用户', first_token_ms: 12, total_ms: 80, source_count: 2, ...WHO, is_admin: true })
  assert.equal(events[0].data.message_id, events[1].data.message_id)
  assert.equal(events[0].data.thread_id, events[1].data.thread_id)
  assert.deepEqual(events.slice(2), [
    { name: '引用来源', data: { id: 'cache', type: '条目', title: '缓存', category: '条目', is_admin: true } },
    { name: '引用来源', data: { id: 'qa-1', type: '问答', title: '问答', category: '问答', is_admin: true } },
  ])
  assert.deepEqual(feedbackEvent('赞', { isAdmin: true, threadId: 'thread-1', turnId: 'turn-9' })?.data, { vote: '赞', ...WHO, is_admin: true })
  assert.deepEqual(feedbackEvent('踩', { threadId: 'thread-1', messageId: 'turn-9', reason: '不准确' })?.data, { vote: '踩', ...WHO, reason: '不准确', is_admin: false })
})

test('提问 and 问夹夹回答成功 take is_admin when the turn settles, not when it was sent', async () => {
  const events: AnalyticsEvent[] = []
  let admin = false
  let release!: (value: { status: 'done'; retrieved: number; firstTokenMs: number; totalMs: number; turnId: string }) => void
  const gate = new Promise<{ status: 'done'; retrieved: number; firstTokenMs: number; totalMs: number; turnId: string }>(resolve => { release = resolve })
  const pending = runQuestionTracking(gate, '群友', '你好', e => events.push(e), { isAdmin: () => admin, threadId: 'thread-1' })
  assert.deepEqual(events, [], 'nothing is reported before the turn settles')
  admin = true
  release({ status: 'done', retrieved: 1, firstTokenMs: 10, totalMs: 20, turnId: 'turn-9' })
  await pending
  assert.equal(events[0]?.name, '提问')
  assert.equal(events[0]?.data.is_admin, true)
  assert.equal(events[1]?.name, '问夹夹回答成功')
  assert.equal(events[1]?.data.is_admin, true)
  assert.equal('is_admin' in events[0].data, true)
  assert.equal('is_admin' in events[1].data, true)
})

test('the chat reads the admin bit through isAdminFlag when it reports the turn', () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, '../src/public/use-agent.ts'), 'utf8')
  assert.match(source, /isAdmin:\s*\(\)\s*=>\s*usageAdmin\(\)/)
})

test('a 429 refusal records http_status on 提问 and is not a success', async () => {
  const events: AnalyticsEvent[] = []
  await runQuestionTracking(Promise.resolve({ status: 'refused', text: '', httpStatus: 429, retrieved: 0 }), '访客', '再问一次', e => events.push(e))
  assert.equal(events.length, 1)
  assert.equal(events[0]?.name, '提问')
  assert.equal(events[0]?.data.http_status, 429)
  assert.equal('http_status' in (askEvent('访客', '你好')?.data ?? {}), false)
  assert.equal('refusal' in (events[0]?.data ?? {}), false, 'no notice kind, no refusal field')
})

test('quota, busy, rate limit and login record different refusal values (#1632)', async () => {
  for (const kind of ['quota', 'busy', 'rate_limited', 'login'] as const) {
    const events: AnalyticsEvent[] = []
    await runQuestionTracking(Promise.resolve({ status: 'refused' as const, text: '', httpStatus: 429, notice: { kind }, retrieved: 0 }), '访客', '再问一次', e => events.push(e))
    assert.equal(events.length, 1, kind)
    assert.equal(events[0]?.data.http_status, 429, kind)
    assert.equal(events[0]?.data.refusal, kind, kind)
    assert.equal(events.some(event => event.name === '问夹夹回答成功'), false, kind)
  }
  const failed: AnalyticsEvent[] = []
  await runQuestionTracking(Promise.resolve({ status: 'refused' as const, text: '', notice: { kind: 'failed' }, retrieved: 0 }), '访客', '再问一次', e => failed.push(e))
  assert.equal('refusal' in (failed[0]?.data ?? {}), false)
  assert.equal('http_status' in (failed[0]?.data ?? {}), false)
  assert.equal('refusal' in (askEvent('访客', '你好', { refusal: 'quota' })?.data ?? {}), true)
})

test('stopping, failing or refusing still records 提问 and never 回答成功 or 引用来源', async () => {
  for (const status of ['stopped', 'failed', 'refused'] as const) {
    const events: AnalyticsEvent[] = []
    await runQuestionTracking(Promise.resolve({ status, text: '见 [缓存](/entries?id=cache)', retrieved: 1 }), '群友', '你好', e => events.push(e), { origin: ORIGIN })
    assert.deepEqual(names(events), ['提问'], status)
    assert.equal(events[0].data.retrieved, 1)
    assert.equal(events[0].data.is_admin, false)
  }
})

test('cited sources are this site’s entries, Q&A, topics, interviews and weekly reports', () => {
  const cases: [string, { id: string; type: string; category: string } | null][] = [
    ['https://site.example/entries?id=e1', { id: 'e1', type: '条目', category: '条目' }],
    ['/entries?id=e1&type=method#top', { id: 'e1', type: '条目', category: '方法' }],
    ['/entries?id=e1#top', { id: 'e1', type: '条目', category: '条目' }],
    ['/discussions?id=qa-1', { id: 'qa-1', type: '问答', category: '问答' }],
    ['/?view=qa&id=legacy-qa', { id: 'legacy-qa', type: '问答', category: '问答' }],
    ['/qa/01234567-%E9%97%AE%E9%A2%98', { id: '01234567', type: '问答', category: '问答' }],
    ['/qa/0123456789abcdef01234567-%E9%97%AE%E9%A2%98', { id: '0123456789abcdef01234567', type: '问答', category: '问答' }],
    ['/interviews?id=iv-1', { id: 'iv-1', type: '面经', category: '面经' }],
    ['/reports?id=weekly-1', { id: 'weekly-1', type: '周报', category: '周报' }],
    ['/reports/weekly-2026-10-20-2026-10-26', { id: 'weekly-2026-10-20-2026-10-26', type: '周报', category: '周报' }],
    ['/?view=reports&id=weekly-2', { id: 'weekly-2', type: '周报', category: '周报' }],
    ['/entries?topic=agents', { id: 'agents', type: '专题', category: '专题' }],
    ['/topics?id=agents', { id: 'agents', type: '专题', category: '专题' }],
    ['/topics/agents', { id: 'agents', type: '专题', category: '专题' }],
    ['/topics/agents/memory', { id: 'agents', type: '专题', category: '专题' }],
    ['https://other.example/entries?id=e1', null],
    ['/search?q=agent', null],
    ['/entries', null],
  ]
  for (const [href, want] of cases) assert.deepEqual(citedSource(href, ORIGIN), want, href)
  const text = '见 [甲](/entries?id=e1&type=concept) 和 [乙](https://other.example/x) 以及 [丙](/reports?id=w1)'
  assert.deepEqual(citedSources(text, ORIGIN), [
    { id: 'e1', type: '条目', title: '甲', category: '概念' },
    { id: 'w1', type: '周报', title: '丙', category: '周报' },
  ])
  assert.deepEqual(citedSourceEvent({ id: 'e1', type: '条目', title: '缓存策略', category: '方法' }, false)?.data, { id: 'e1', type: '条目', title: '缓存策略', category: '方法', is_admin: false })
  assert.equal(citedSourceEvent({ id: '', type: '条目' }), null)
  assert.equal(citedSourceEvent({ id: 'e1', type: '日报' }), null)
})

test('a repeat prompt counts once and never carries the question (#1709)', () => {
  const event = repeatAskEvent(false)
  assert.equal(event.name, 'web_agent_repeat')
  assert.deepEqual(event.data, { is_admin: false })
  assert.deepEqual(Object.keys(event.data), ['is_admin'])
  assert.equal(JSON.stringify(event).includes('同样'), false)
  assert.equal(repeatAskEvent(true).data.is_admin, true)
})

test('clicking a cited source, voting, and each 问夹夹 entry are their own events', () => {
  assert.deepEqual(sourceClickEvent({ id: 'e1', type: '条目', title: '缓存策略', category: '方法' }, false), {
    name: '来源链接点击', data: { id: 'e1', type: '条目', title: '缓存策略', category: '方法', is_admin: false },
  })
  assert.equal(sourceClickEvent({ id: 'e1', type: '别处', title: 'x' }), null)
  assert.deepEqual(feedbackEvent('赞', { isAdmin: true, threadId: 'thread-1', messageId: 'turn-9' }), { name: '回答反馈', data: { vote: '赞', ...WHO, is_admin: true } })
  assert.equal(feedbackEvent('赞', { messageId: 'turn-9' })?.data.reason, undefined)
  assert.equal(feedbackEvent('赞'), null, 'a vote without the answer id cannot be joined')
  for (const reason of ['不准确', '没回答问题', '太慢', '其他']) {
    assert.equal(feedbackEvent('踩', { threadId: 'thread-1', messageId: 'turn-9', reason })?.data.reason, reason)
  }
  assert.equal(feedbackEvent('踩', { messageId: 'turn-9' }), null, 'a dislike waits until a reason is chosen')
  assert.equal(feedbackEvent('踩', { messageId: 'turn-9', reason: '其他原因' }), null)
  assert.equal(feedbackEvent('like', { messageId: 'turn-9' }), null)
  assert.deepEqual(agentEntryEvent('右下角'), { name: '问夹夹入口', data: { entry: '右下角', is_admin: false } })
  assert.deepEqual(agentEntryEvent('页面', true, '问答'), { name: '问夹夹入口', data: { entry: '页面', kind: '问答', is_admin: true } })
  assert.deepEqual(agentEntryEvent('顶栏', false, '问答')?.data, { entry: '顶栏', is_admin: false }, 'kind is only for the page chips')
  assert.equal(agentEntryEvent('不存在的入口'), null)
  assert.equal(agentEntryEvent('页面', false, '日报')?.data.kind, undefined)
  for (const entry of ['右下角', '顶栏', '侧栏', '页面', '工作台', '接着问', '新对话', '推荐问题', '示例', '对话列表', '收件箱', '搜索']) {
    assert.equal(agentEntryEvent(entry)?.data.entry, entry)
    assert.equal(agentEntryEvent(entry)?.data.is_admin, false)
  }
})

test('a second click clears the vote and only a changed selection is reported (#543)', () => {
  let selection: AnswerFeedbackSelection = { vote: null, reason: null }
  const reports: string[] = []
  const step = (action: '赞' | '踩' | '不准确' | '太慢' | '其他') => {
    const next = applyAnswerFeedback(selection, action)
    selection = next.selection
    if (next.event) {
      const event = feedbackEvent(next.event.vote, { threadId: 'thread-1', messageId: 'turn-9', ...(next.event.vote === '踩' ? { reason: next.event.reason } : {}) })
      assert.ok(event)
      reports.push(JSON.stringify(event.data))
    }
  }
  step('赞')
  assert.deepEqual(selection, { vote: '赞', reason: null })
  step('赞')
  assert.deepEqual(selection, { vote: null, reason: null })
  step('赞')
  step('踩')
  assert.deepEqual(selection, { vote: '踩', reason: null })
  step('不准确')
  step('不准确')
  assert.deepEqual(selection, { vote: '踩', reason: null })
  step('太慢')
  assert.deepEqual(selection, { vote: '踩', reason: '太慢' })
  step('赞')
  assert.deepEqual(selection, { vote: '赞', reason: null })
  step('踩')
  step('其他')
  step('踩')
  assert.deepEqual(selection, { vote: null, reason: null })
  assert.deepEqual(reports, [
    JSON.stringify({ vote: '赞', ...WHO, is_admin: false }),
    JSON.stringify({ vote: '赞', ...WHO, is_admin: false }),
    JSON.stringify({ vote: '踩', ...WHO, reason: '不准确', is_admin: false }),
    JSON.stringify({ vote: '踩', ...WHO, reason: '太慢', is_admin: false }),
    JSON.stringify({ vote: '赞', ...WHO, is_admin: false }),
    JSON.stringify({ vote: '踩', ...WHO, reason: '其他', is_admin: false }),
  ])
  for (const report of reports) assert.doesNotMatch(report, /@|10001/)
})
