/** #1393: 问夹夹 over AG-UI behaves like the old SSE route: same answer, quota, login, error, thread and timing outcome. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { COPILOT_RUNTIME_PATH, aguiRefusal, aguiToSse, streamAgui, type AguiEvent } from '../src/public/agui.ts'
import { QUOTA_NOTICE, streamChat } from '../src/public/agent.ts'
import { COPILOT_FLAG, copilotOverride, copilotWanted, pickTransport as pick, type Transport } from '../src/public/agent-transport.ts'
import { BRIDGE_WAIT_MS, bridgeFailed, aguiEndpointMissing, registerTransport, resetBridgeGiveUp } from '../src/public/agent-transport-copilot.ts'
import { CopilotKitCoreReact } from '@copilotkit/react-core/v2/context'
import { runOverAgui } from '../src/public/agui-run.ts'

const signal = () => new AbortController().signal
/** The transport with CopilotKit wanted or not, as use-agent decides it per question. */
const pickTransport = (on: boolean, wait?: number) => pick(() => on, wait)
// The events of #1418: STEP_STARTED = status, MESSAGES_SNAPSHOT = replace, RUN_FINISHED.result = done.
const step = (stepName: string): AguiEvent => ({ type: 'STEP_STARTED', stepName })
const replace = (content: string): AguiEvent => ({ type: 'MESSAGES_SNAPSHOT', messages: [{ role: 'assistant', content }] })
const finished = (result: Record<string, unknown> = {}): AguiEvent => ({ type: 'RUN_FINISHED', threadId: 'agui-run', result })
const text = (delta: string): AguiEvent => ({ type: 'TEXT_MESSAGE_CONTENT', delta })
const run = (events: AguiEvent[], sig = signal(), seen: [string, string | null][] = []) =>
  streamAgui(async emit => { for (const ev of events) emit(ev) }, sig, (t, p) => seen.push([t, p]))
/** The ticking clock streamChat tests use, so both transports report the same timings. */
const clock = () => { let t = 0; return () => (t += 50) }

test('the panel talks to the runtime path the gateway serves', () => {
  assert.equal(COPILOT_RUNTIME_PATH, '/api/agent/ag-ui/copilotkit')
  const gateway = fs.readFileSync(path.join(import.meta.dirname, '../../gateway/worker/copilot-runtime.js'), 'utf8')
  assert.ok(gateway.includes(`COPILOT_RUNTIME_PATH = "${COPILOT_RUNTIME_PATH}"`))
  assert.ok(gateway.includes('AGENT_ID = "default"'))
  const bridge = fs.readFileSync(path.join(import.meta.dirname, '../src/public/CopilotBridge.tsx'), 'utf8')
  assert.match(bridge, /runtimeUrl: COPILOT_RUNTIME_PATH/)
  assert.doesNotMatch(bridge, /agents__unsafe_dev_only\s*:/, 'production goes through the runtime, not an agent wired up in the browser')
})

test('card calls of a finished answer come back on the outcome; a cut-off or refused answer carries none', async () => {
  const card = (id: string): AguiEvent[] => [
    { type: 'TOOL_CALL_START', toolCallId: id, toolCallName: 'show_answer_card' },
    { type: 'TOOL_CALL_ARGS', toolCallId: id, delta: '{"qaId":"a1b2c3d4e5f60718293a4b5c"}' },
    { type: 'TOOL_CALL_END', toolCallId: id },
  ]
  const done = await run([{ type: 'RUN_STARTED', threadId: 'r' }, text('答'), ...card('c1'), { type: 'TOOL_CALL_START', toolCallId: 'c2', toolCallName: 'show_topic_card' }, finished()])
  assert.deepEqual((done as { toolCalls?: unknown }).toolCalls, [{ id: 'c1', name: 'show_answer_card', args: '{"qaId":"a1b2c3d4e5f60718293a4b5c"}', done: true }], 'only finished calls')
  const seen: [string, string | null][] = []
  await run([text('答'), ...card('c1'), finished()], signal(), seen)
  assert.ok(seen.every(([t]) => !t.includes('qaId')), 'tool events never reach the text')
  const plain = await run([text('答'), finished()])
  assert.equal('toolCalls' in plain, false)
  const cut = await run([text('答'), ...card('c1')])
  assert.equal(cut.status, 'failed'); assert.equal('toolCalls' in cut, false)
  const refused = await run([...card('c1'), { type: 'RUN_ERROR', code: 'quota_exceeded' }])
  assert.equal(refused.status, 'refused'); assert.equal('toolCalls' in refused, false)
})

test('aguiToSse: only the events the panel reads', () => {
  assert.deepEqual(aguiToSse(text('你')), { event: 'delta', data: '{"text":"你"}' })
  assert.deepEqual(aguiToSse(step('search')), { event: 'status', data: '{"phase":"search"}' })
  assert.deepEqual(aguiToSse(replace('改写')), { event: 'replace', data: '{"text":"改写"}' })
  assert.deepEqual(aguiToSse(finished({ jiajiaThreadId: 'T1', turnId: 'u1', remaining: 2, retrieved: 3 })), { event: 'done', data: '{"turnId":"u1","remaining":2,"retrieved":3,"threadId":"T1"}' })
  assert.deepEqual(aguiToSse({ type: 'RUN_ERROR', code: 'timeout' }), { event: 'error', data: '{"code":"timeout"}' })
  assert.equal(aguiToSse({ type: 'TOOL_CALL_START' }), null)
  assert.equal(aguiToSse({ type: 'STATE_SNAPSHOT' }), null)
  assert.equal(aguiToSse({ type: 'RUN_STARTED', threadId: 'agui-run' }), null, 'the AG-UI thread id is not the conversation thread')
  assert.equal(aguiToSse({ type: 'TEXT_MESSAGE_CONTENT' }), null)
  assert.equal(aguiToSse({ type: 'MESSAGES_SNAPSHOT', messages: [{ role: 'user', content: 'x' }] }), null)
})

test('streaming: text grows as deltas arrive, the wait phase shows until the first text, a snapshot swaps the draft', async () => {
  const seen: [string, string | null][] = []
  const out = await run([
    { type: 'RUN_STARTED', threadId: 'agui-run' }, step('search'), text('先'), text('说'), replace(''), step('thinking'), text('重来'),
    finished({ remaining: 2, turnId: 'turn-1', retrieved: 4, jiajiaThreadId: 'T1' }),
  ], signal(), seen)
  assert.deepEqual(seen, [['', 'search'], ['先', null], ['先说', null], ['', 'thinking'], ['', 'thinking'], ['重来', null]])
  assert.equal(out.status, 'done')
  assert.equal(out.text, '重来')
  assert.deepEqual({ remaining: (out as { remaining?: number }).remaining, threadId: (out as { threadId?: string }).threadId, turnId: (out as { turnId?: string }).turnId, retrieved: (out as { retrieved?: number }).retrieved }, { remaining: 2, threadId: 'T1', turnId: 'turn-1', retrieved: 4 })
})

test('parity: the same answer over SSE and AG-UI gives the same outcome and the same text updates', async () => {
  const body = 'event: status\ndata: {"phase":"search"}\n\nevent: delta\ndata: {"text":"答"}\n\nevent: delta\ndata: {"text":"案"}\n\nevent: done\ndata: {"text":"答案","remaining":1,"threadId":"T9","turnId":"u1","retrieved":3}\n\n'
  const fetchImpl = (async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch
  const legacySeen: [string, string | null][] = [], aguiSeen: [string, string | null][] = []
  const legacy = await streamChat('问', {}, signal(), (t, p) => legacySeen.push([t, p]), fetchImpl, clock())
  const agui = await streamAgui(async emit => {
    for (const ev of [step('search'), text('答'), text('案'), finished({ remaining: 1, jiajiaThreadId: 'T9', turnId: 'u1', retrieved: 3 })]) emit(ev)
  }, signal(), (t, p) => aguiSeen.push([t, p]), clock())
  assert.deepEqual(aguiSeen, legacySeen)
  assert.deepEqual(agui, legacy)
})

test('quota used up, login required, busy and gone come back as the same refusals as the old route', () => {
  const err = (status: number, payload?: unknown) => Object.assign(new Error(`HTTP ${status}`), { status, payload })
  assert.deepEqual(aguiRefusal(err(429, { error: '今天的次数用完了', code: 'quota' })), { status: 'refused', text: '', notice: { kind: 'quota', text: QUOTA_NOTICE }, httpStatus: 429 })
  assert.equal((aguiRefusal(err(429, { code: 'busy' })) as { notice: { kind: string }; httpStatus?: number }).notice.kind, 'busy')
  assert.equal((aguiRefusal(err(429, { code: 'busy' })) as { httpStatus?: number }).httpStatus, 429)
  const limited = aguiRefusal(err(429, { error: '请求过于频繁，请稍后再试', retryAfter: 60 })) as { notice: { kind: string; text: string; retryAfter?: number }; httpStatus?: number }
  assert.equal(limited.notice.kind, 'rate_limited')
  assert.equal(limited.notice.retryAfter, 60)
  assert.match(limited.notice.text, /60 秒后再问/)
  assert.equal(limited.httpStatus, 429)
  assert.equal((aguiRefusal(err(401, { code: 'login' })) as { notice: { kind: string } }).notice.kind, 'login')
  assert.equal((aguiRefusal(err(404, { code: 'not_found' })) as { notice: { kind: string } }).notice.kind, 'gone')
  assert.equal((aguiRefusal(err(403)) as { notice: { kind: string } }).notice.kind, 'blocked')
})

test('a rejected request is a refusal when nothing was shown, a cut-off answer when text was', async () => {
  const err = Object.assign(new Error('HTTP 429'), { status: 429, payload: { code: 'quota' } })
  const refused = await streamAgui(async () => { throw err }, signal(), () => {})
  assert.equal(refused.status, 'refused')
  assert.equal((refused as { httpStatus?: number }).httpStatus, 429)
  const cut = await streamAgui(async emit => { emit(text('半截')); throw err }, signal(), () => {})
  assert.deepEqual(cut, { status: 'failed', text: '半截' })
  const net = await streamAgui(async () => { throw new TypeError('Failed to fetch') }, signal(), () => {})
  assert.deepEqual(net, { status: 'refused', text: '', notice: { kind: 'failed', text: '网络连接失败，检查一下网络再试。' } })
})

test('errors and retry: timeout keeps its reason, a stream that ends without done is failed, abort is stopped', async () => {
  assert.deepEqual(await run([text('半'), { type: 'RUN_ERROR', code: 'timeout' }]), { status: 'failed', text: '半', reason: 'timeout' })
  assert.deepEqual(await run([text('半'), { type: 'RUN_ERROR', code: 'failed' }]), { status: 'failed', text: '半' })
  assert.deepEqual(await run([text('半'), { type: 'RUN_ERROR', code: 'quota_exceeded' }]), { status: 'failed', text: '半' }, 'after output it is a cut-off answer')
  assert.deepEqual(await run([text('半')]), { status: 'failed', text: '半' }, 'the stream ended without RUN_FINISHED')
  assert.deepEqual(await run([text('半'), { type: 'RUN_ERROR', code: 'aborted' }]), { status: 'stopped', text: '半' })
  const ctl = new AbortController()
  const stopped = await streamAgui(async emit => { emit(text('一半')); ctl.abort(); throw new Error('aborted') }, ctl.signal, () => {})
  assert.deepEqual(stopped, { status: 'stopped', text: '一半' })
  // After a failure the panel asks again: a second run starts clean and finishes.
  assert.equal((await run([text('好'), finished()])).status, 'done')
})

test('thread continuation: the conversation thread comes back in RUN_FINISHED.result.jiajiaThreadId, not from the AG-UI thread id', async () => {
  const first = await run([{ type: 'RUN_STARTED', threadId: 'agui-run' }, text('一'), finished({ jiajiaThreadId: 'T-new' })])
  assert.equal((first as { threadId?: string }).threadId, 'T-new')
  const none = await run([{ type: 'RUN_STARTED', threadId: 'agui-run' }, text('二'), finished()])
  assert.equal((none as { threadId?: string }).threadId, undefined)
})

test('the switch follows the server (quota copilotkit); ?agent=copilotkit / legacy override it per browser, ?agent=auto forgets', () => {
  const mem = new Map<string, string>()
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) }
  const on = { tier: 'account', limit: 20, remaining: 3, copilotkit: true } as const, off = { tier: 'account', limit: 20, remaining: 3 } as const
  assert.equal(copilotOverride('', storage), null)
  assert.equal(copilotWanted(null, on), true, 'the server offers the runtime')
  assert.equal(copilotWanted(null, off), false)
  assert.equal(copilotWanted(null, undefined), false, 'no quota read yet: the old route')
  assert.equal(copilotOverride('?agent=copilotkit', storage), 'on')
  assert.equal(mem.get(COPILOT_FLAG), '1')
  assert.equal(copilotOverride('', storage), 'on', 'remembered across pages')
  assert.equal(copilotWanted('on', off), true)
  assert.equal(copilotOverride('?agent=legacy', storage), 'off')
  assert.equal(copilotWanted('off', on), false, 'a browser can keep the old route while the server offers the new one')
  assert.equal(copilotOverride('?agent=auto', storage), null)
  assert.equal(mem.has(COPILOT_FLAG), false)
  assert.equal(copilotOverride('?agent=other', storage), null)
  const blocked = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') }, removeItem: () => { throw new Error('blocked') } }
  assert.equal(copilotOverride('', blocked), null, 'blocked storage never throws')
  assert.equal(copilotOverride('?agent=copilotkit', blocked), 'on')
})

test('pickTransport: off → old route; on → the bridge; on without the bridge → old route after the wait', async () => {
  const calls: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string) => { calls.push(String(url)); return new Response('{"error":"x"}', { status: 429, headers: { 'content-type': 'application/json' } }) }) as unknown as typeof fetch
  try {
    await pickTransport(false)('问', {}, signal(), () => {})
    assert.deepEqual(calls, ['/api/agent/chat'])
    calls.length = 0
    const bridged: Transport = async () => ({ status: 'done', text: '来自桥' })
    const pending = pickTransport(true, 500)('问', {}, signal(), () => {})
    registerTransport(bridged)
    assert.equal((await pending).text, '来自桥', 'a question sent before the chunk arrived waits for it')
    assert.equal((await pickTransport(true)('问', {}, signal(), () => {})).text, '来自桥')
    assert.deepEqual(calls, [])
    registerTransport(null); resetBridgeGiveUp()
    const out = await pickTransport(true, 20)('问', {}, signal(), () => {})
    assert.deepEqual(calls, ['/api/agent/chat'], 'no bridge: the old route answers')
    assert.equal(out.status, 'refused')
    assert.ok(BRIDGE_WAIT_MS >= 3000)
    // Remembered: the next question does not wait again (60 s here would hang the test).
    calls.length = 0
    const started = Date.now()
    await pickTransport(true, 60000)('再问', {}, signal(), () => {})
    assert.ok(Date.now() - started < 1000, 'no second wait')
    assert.deepEqual(calls, ['/api/agent/chat'])
  } finally { globalThis.fetch = realFetch; resetBridgeGiveUp() }
})

test('HTTP 200 + RUN_ERROR quota_exceeded / login_required / not_found / busy are the old refusals, with the server message', async () => {
  const err = (code: string, message?: string): AguiEvent[] => [{ type: 'RUN_STARTED', threadId: 'r' }, { type: 'RUN_ERROR', code, ...(message ? { message } : {}) }]
  assert.deepEqual(await run(err('quota_exceeded', '今天的网页夹夹次数已用完，明天再来')), { status: 'refused', text: '', notice: { kind: 'quota', text: QUOTA_NOTICE }, httpStatus: 429 })
  assert.deepEqual(await run(err('login_required', '请先登录')), { status: 'refused', text: '', notice: { kind: 'login', text: '访客可以先免费问一次。登录后就能接着问，还能追问。' } }, 'the old route words, not the server ones')
  assert.deepEqual(((await run(err('not_found', '找不到这个对话'))) as { notice: unknown }).notice, { kind: 'gone', text: '这个对话已经不在了，接下来会开一个新对话。' })
  const busy = await run(err('busy'))
  assert.equal((busy as { notice: { kind: string } }).notice.kind, 'busy')
  assert.equal((busy as { httpStatus?: number }).httpStatus, 429, 'a busy RUN_ERROR is still a 429 (#1632)')
  const limitedRun = await run(err('rate_limited', '请求过于频繁，请稍后再试'))
  assert.equal((limitedRun as { notice: { kind: string } }).notice.kind, 'rate_limited')
  assert.equal((limitedRun as { httpStatus?: number }).httpStatus, 429)
  assert.equal((await run(err('invalid_request', '问题太长')) as { notice: { text: string } }).notice.text, '问题太长')
  // A failure with nothing before it was a JSON refusal on the old route (the draft comes back); after a step it is a cut-off answer.
  assert.deepEqual(await run(err('failed', '夹夹暂时没有回答，请稍后再试')), { status: 'refused', text: '', notice: { kind: 'failed', text: '夹夹暂时没有回答，稍后再试。' } })
  assert.deepEqual(await run(err('timeout', '想太久了，这次没有答完。')), { status: 'refused', text: '', notice: { kind: 'failed', text: '想太久了，这次没有答完。' } })
  assert.equal((await run(err('some_other'))).status, 'refused')
  const afterCard = await run([{ type: 'RUN_STARTED', threadId: 'r' }, { type: 'TOOL_CALL_START', toolCallId: 'c', toolCallName: 'show_answer_card' }, { type: 'RUN_ERROR', code: 'failed' }])
  assert.equal(afterCard.status, 'failed', 'a card event means the stream had begun')
  const begun = await run([{ type: 'RUN_STARTED', threadId: 'r' }, step('thinking'), { type: 'RUN_ERROR', code: 'timeout' }])
  assert.deepEqual([begun.status, (begun as { reason?: string }).reason], ['failed', 'timeout'], 'after a step: a cut-off answer, as the old SSE error')
  const seen: [string, string | null][] = []
  await run(err('quota_exceeded'), signal(), seen)
  assert.deepEqual(seen, [], 'nothing shown as an answer')
})

test('a missing AG-UI endpoint (404/405/503) goes over the old route, not an error', async () => {
  for (const status of [503, 404, 405]) {
    const err = Object.assign(new Error(`HTTP ${status}`), { status, payload: { error: 'unavailable' } })
    const out = await streamAgui(async () => { throw err }, signal(), () => {})
    assert.equal(aguiEndpointMissing(out), true, String(status))
  }
})

/** The production path, against a fake fetch: CopilotKit core with `runtimeUrl`, `/info`, then the proxied agent's `runAgent`,
 * as the bridge runs it. `runAgent` swallows a failed request, so a mock that throws proves nothing. */
const INFO = { version: '1.83.0', agents: { default: { name: 'default', description: '' } }, mode: 'sse', threadEndpoints: { list: false, inspect: false, mutations: false, realtimeMetadata: false }, telemetryDisabled: true }
const RUN_URL = `${COPILOT_RUNTIME_PATH}/agent/default/run`
const realBridge = async (respond: (url: string, init?: RequestInit) => Response | Promise<Response>) => {
  const calls: string[] = []
  const bodies: unknown[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (url === `${COPILOT_RUNTIME_PATH}/info`) return new Response(JSON.stringify(INFO), { status: 200, headers: { 'content-type': 'application/json' } })
    calls.push(url)
    if (typeof init?.body === 'string') bodies.push(JSON.parse(init.body))
    return respond(url, init)
  }) as unknown as typeof fetch
  // The core only connects in a browser (`typeof window`); the panel always is one.
  const g = globalThis as { window?: unknown }
  const hadWindow = 'window' in g
  if (!hadWindow) g.window = globalThis
  const core = new CopilotKitCoreReact({ runtimeUrl: COPILOT_RUNTIME_PATH, credentials: 'same-origin', deferInitialConnection: true })
  core.connect()
  for (let i = 0; i < 200 && !core.getAgent('default'); i++) await new Promise(r => setTimeout(r, 5))
  const agent = core.getAgent('default')
  assert.ok(agent, 'the runtime /info named the agent')
  const transport: Transport = (text, at, sig, onText) => runOverAgui(core as never, agent as never, text, at, sig, onText)
  return { calls, bodies, transport, restore: () => { globalThis.fetch = realFetch; if (!hadWindow) delete g.window } }
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const sse = (events: object[]) => new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })

test('real runAgent: HTTP 503 / 404 / 405 from the runtime are a missing endpoint, and the question is answered over the old route', async () => {
  for (const status of [503, 404, 405]) {
    const { calls, transport, restore } = await realBridge(url => url.startsWith(COPILOT_RUNTIME_PATH) ? json(status, { error: 'unavailable' }) : json(429, { error: '今天的次数用完了', code: 'quota' }))
    try {
      resetBridgeGiveUp(); registerTransport(transport)
      const direct = await transport('问', {}, signal(), () => {})
      assert.equal(aguiEndpointMissing(direct), true, `${status}: the failure got past runAgent`)
      calls.length = 0
      const out = await pickTransport(true)('问', {}, signal(), () => {})
      assert.deepEqual(calls, [RUN_URL, '/api/agent/chat'], `${status}: the runtime first, then the old route`)
      assert.equal(aguiEndpointMissing(out), false)
      assert.equal(out.status, 'refused', 'the old route answered (its own 429 here)')
      // Remembered for this page: the next question goes straight to the old route.
      calls.length = 0
      await pickTransport(true)('再问', {}, signal(), () => {})
      assert.deepEqual(calls, ['/api/agent/chat'], `${status}: not asked over AG-UI again`)
    } finally { restore(); registerTransport(null); resetBridgeGiveUp() }
  }
})

test('real runAgent: a 429 without a quota code is the rate limit, not the daily limit (#1632)', async () => {
  const { transport, restore } = await realBridge(() => json(429, { error: '请求过于频繁，请稍后再试', retryAfter: 60 }))
  try {
    const out = await transport('问', {}, signal(), () => {})
    assert.equal(out.status, 'refused')
    const notice = (out as { notice: { kind: string; retryAfter?: number }; httpStatus?: number })
    assert.equal(notice.notice.kind, 'rate_limited')
    assert.equal(notice.notice.retryAfter, 60)
    assert.equal(notice.httpStatus, 429)
  } finally { restore() }
})

test('real runAgent: 401 / 429 from AG-UI are real refusals (no fallback), and a good stream still answers', async () => {
  for (const [status, kind] of [[401, 'login'], [429, 'quota']] as const) {
    const { calls, transport, restore } = await realBridge(() => json(status, status === 401 ? { code: 'login' } : { error: '今天的次数用完了', code: 'quota' }))
    try {
      resetBridgeGiveUp(); registerTransport(transport)
      const out = await pickTransport(true)('问', {}, signal(), () => {})
      assert.equal((out as { notice: { kind: string } }).notice.kind, kind)
      assert.deepEqual(calls, [RUN_URL])
    } finally { restore(); registerTransport(null); resetBridgeGiveUp() }
  }
  const { transport, restore, bodies } = await realBridge(() => sse([{ type: 'RUN_STARTED', threadId: 't', runId: 'r' }, { type: 'TEXT_MESSAGE_START', messageId: 'm', role: 'assistant' }, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: '好' }, { type: 'TEXT_MESSAGE_END', messageId: 'm' }, { type: 'RUN_FINISHED', threadId: 't', runId: 'r', result: { jiajiaThreadId: 'T1' } }]))
  try {
    const out = await transport('问', { threadId: 'T0', turnId: 'turn-1', context: { kind: 'qa', id: 'q1', title: 't' } }, signal(), () => {})
    assert.equal(out.status, 'done'); assert.equal(out.text, '好'); assert.equal((out as { threadId?: string }).threadId, 'T1')
    // What the runtime gets: only the new question, the D1 thread in the state, the page and the turn id in forwardedProps.
    const sent = bodies.at(-1) as { messages: { role: string; content: string }[]; state: Record<string, unknown>; forwardedProps: Record<string, unknown> }
    assert.deepEqual(sent.messages.map(m => [m.role, m.content]), [['user', '问']])
    assert.equal(sent.state.jiajiaThreadId, 'T0')
    assert.deepEqual({ context: sent.forwardedProps.context, turnId: sent.forwardedProps.turnId }, { context: { kind: 'qa', id: 'q1' }, turnId: 'turn-1' })
  } finally { restore() }
})

test('bridgeFailed clears the switch and releases waiting questions to the old route', async () => {
  const mem = new Map<string, string>([[COPILOT_FLAG, '1']])
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) }
  const calls: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string) => { calls.push(String(url)); return new Response('{}', { status: 429 }) }) as unknown as typeof fetch
  try {
    const pending = pickTransport(true, 60000)('问', {}, signal(), () => {})
    bridgeFailed(storage)
    assert.equal(mem.has(COPILOT_FLAG), false, 'a forced switch is forgotten')
    assert.equal(copilotOverride('', storage), null, 'the next page follows the server again')
    await pending
    assert.deepEqual(calls, ['/api/agent/chat'], 'released at once, not after the 8 s wait')
    const again = Date.now()
    await pickTransport(true, 60000)('再问', {}, signal(), () => {})
    assert.ok(Date.now() - again < 1000, 'a later question on this page does not wait either')
    assert.doesNotThrow(() => bridgeFailed({ getItem: () => null, setItem: () => {}, removeItem: () => { throw new Error('blocked') } }))
  } finally { globalThis.fetch = realFetch }
})

test('the fixed flag of a bind-code reply reaches the outcome, so the panel hides the pasted code as on the old route', async () => {
  const out = await run([{ type: 'RUN_STARTED', threadId: 'r' }, text('绑定说明'), finished({ fixed: true, remaining: 3 })])
  assert.equal((out as { fixed?: boolean }).fixed, true)
  assert.equal('fixed' in (await run([text('答'), finished()])), false)
})

/** A runtime whose run streams `events` one by one, `gapMs` apart, and stops when the request is aborted. Records every request. */
const slowRuntime = (events: object[], gapMs = 40, infoStatus = 200, infoDelayMs = 0) => {
  const calls: string[] = []
  const signals: (AbortSignal | undefined)[] = []
  const bodies: { messages: { content: string }[]; forwardedProps: Record<string, unknown> }[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    calls.push(`${init?.method ?? 'GET'} ${url}`)
    if (url === `${COPILOT_RUNTIME_PATH}/info`) {
      await new Promise(r => setTimeout(r, infoDelayMs))
      return infoStatus === 200 ? new Response(JSON.stringify(INFO), { status: 200, headers: { 'content-type': 'application/json' } }) : json(infoStatus, { error: 'not found' })
    }
    if (!url.startsWith(COPILOT_RUNTIME_PATH)) return new Response('event: done\ndata: {"text":"旧路径的回答"}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
    if (infoStatus !== 200) return json(infoStatus, { error: 'not found' })
    signals.push(init?.signal ?? undefined)
    if (typeof init?.body === 'string') bodies.push(JSON.parse(init.body))
    const q = bodies.at(-1)?.messages.at(-1)?.content ?? ''
    const enc = new TextEncoder(), sig = init?.signal
    const evs = events.map(e => JSON.parse(JSON.stringify(e).replaceAll('$Q', q)))
    const body = new ReadableStream({ async start(c) {
      for (const e of evs) { if (sig?.aborted) { c.error(new DOMException('aborted', 'AbortError')); return } c.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)); await new Promise(r => setTimeout(r, gapMs)) }
      c.close()
    } })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as typeof fetch
  const g = globalThis as { window?: unknown }
  const hadWindow = 'window' in g
  if (!hadWindow) g.window = globalThis
  return { calls, signals, bodies, restore: () => { globalThis.fetch = realFetch; if (!hadWindow) delete g.window } }
}
const answerWithCard = [
  { type: 'RUN_STARTED', threadId: 't', runId: 'r' }, { type: 'TEXT_MESSAGE_START', messageId: 'm', role: 'assistant' },
  ...Array.from({ length: 8 }, (_, i) => ({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: `$Q${i}` })),
  { type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'show_answer_card', parentMessageId: 'm' }, { type: 'TOOL_CALL_ARGS', toolCallId: 'c1', delta: '{"qaId":"a1b2c3d4e5f60718293a4b5c"}' }, { type: 'TOOL_CALL_END', toolCallId: 'c1' },
  { type: 'TEXT_MESSAGE_END', messageId: 'm' }, { type: 'RUN_FINISHED', threadId: 't', runId: 'r', result: { jiajiaThreadId: 'T1' } },
]
const connected = async () => {
  const core = new CopilotKitCoreReact({ runtimeUrl: COPILOT_RUNTIME_PATH, credentials: 'same-origin', deferInitialConnection: true })
  core.connect()
  for (let i = 0; i < 200 && !core.getAgent('default'); i++) await new Promise(r => setTimeout(r, 5))
  return { core, agent: core.getAgent('default')! }
}

test('stop: the question settles at once as stopped, nothing after the stop is shown, the request is aborted, no /stop call, no cards', async () => {
  const rt = slowRuntime(answerWithCard)
  try {
    const { core, agent } = await connected()
    const ctl = new AbortController()
    const seen: { t: string; afterStop: boolean }[] = []
    const pending = runOverAgui(core as never, agent as never, '问', { turnId: 'turn-1' }, ctl.signal, t => seen.push({ t, afterStop: ctl.signal.aborted }))
    await new Promise(r => setTimeout(r, 130))
    const stoppedAt = Date.now()
    ctl.abort()
    const out = await pending
    assert.ok(Date.now() - stoppedAt < 50, 'settles at once, not when the stream ends')
    assert.equal(out.status, 'stopped')
    assert.equal('toolCalls' in out, false)
    await new Promise(r => setTimeout(r, 400))
    assert.equal(seen.filter(s => s.afterStop).length, 0, 'no text after the stop')
    assert.equal(rt.signals.at(-1)?.aborted, true, 'the run request is aborted')
    assert.ok(!rt.calls.some(c => c.includes('/stop/')), 'no /stop/<threadId>: our runtime has nothing to stop by thread')
  } finally { rt.restore() }
})

test('stop before the request is sent (the runtime /info still loading): the question is never sent', async () => {
  const rt = slowRuntime(answerWithCard, 10, 200, 150)
  try {
    const core = new CopilotKitCoreReact({ runtimeUrl: COPILOT_RUNTIME_PATH, credentials: 'same-origin', deferInitialConnection: true })
    core.connect()
    const { agent } = (core as unknown as { registerProxiedAgent: (p: object) => { agent: unknown } }).registerProxiedAgent({ agentId: 'panel', runtimeAgentId: 'default' })
    const ctl = new AbortController()
    const pending = runOverAgui(core as never, agent as never, '问', { turnId: 'turn-1' }, ctl.signal, () => {})
    await new Promise(r => setTimeout(r, 30))
    ctl.abort()
    assert.equal((await pending).status, 'stopped')
    await new Promise(r => setTimeout(r, 400))
    assert.deepEqual(rt.bodies, [], 'no run reached the server')
  } finally { rt.restore() }
})

test('forced ?agent=copilotkit on a Worker without the runtime (/info 404): the old route answers and the forced switch is forgotten', async () => {
  const rt = slowRuntime(answerWithCard, 10, 404)
  const mem = new Map<string, string>([[COPILOT_FLAG, '1']])
  const g = globalThis as { localStorage?: unknown }
  const had = 'localStorage' in g, before = g.localStorage
  g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) }
  try {
    const core = new CopilotKitCoreReact({ runtimeUrl: COPILOT_RUNTIME_PATH, credentials: 'same-origin', deferInitialConnection: true })
    core.connect()
    await new Promise(r => setTimeout(r, 100))
    // What useAgent hands the bridge while /info has failed: a proxied agent that has not found its runtime.
    const { agent } = (core as unknown as { registerProxiedAgent: (p: object) => { agent: unknown } }).registerProxiedAgent({ agentId: 'panel', runtimeAgentId: 'default' })
    resetBridgeGiveUp(); registerTransport((t, at, s, o) => runOverAgui(core as never, agent as never, t, at, s, o))
    const out = await pickTransport(true)('问', {}, signal(), () => {})
    assert.equal(out.status, 'done'); assert.equal(out.text, '旧路径的回答')
    assert.ok(rt.calls.includes('POST /api/agent/chat'))
    assert.equal(mem.has(COPILOT_FLAG), false, 'the next page load follows the server again')
  } finally { rt.restore(); registerTransport(null); resetBridgeGiveUp(); if (had) g.localStorage = before; else delete g.localStorage }
})

test('two questions released by the bridge together: the stopped one is never sent; the other runs alone, its text not doubled', async () => {
  const rt = slowRuntime(answerWithCard.filter(e => e.type !== 'TEXT_MESSAGE_CONTENT' || (e as { delta: string }).delta.endsWith('0')), 5)
  try {
    const { core, agent } = await connected()
    resetBridgeGiveUp(); registerTransport(null)
    const send = pickTransport(true, 5000)
    const a = new AbortController(), b = new AbortController()
    const seenA: string[] = []
    const pa = send('A', { turnId: 'turn-A' }, a.signal, t => seenA.push(t))
    await new Promise(r => setTimeout(r, 20))
    a.abort() // replaced or stopped while the bridge chunk was still loading
    const pb = send('B', { turnId: 'turn-B' }, b.signal, () => {})
    await new Promise(r => setTimeout(r, 20))
    registerTransport((t, at, s, o) => runOverAgui(core as never, agent as never, t, at, s, o))
    const [oa, ob] = await Promise.all([pa, pb])
    assert.deepEqual(oa, { status: 'stopped', text: '' }); assert.deepEqual(seenA, [])
    assert.deepEqual(rt.bodies.map(x => [x.messages.at(-1)?.content, x.forwardedProps.turnId]), [['B', 'turn-B']])
    assert.equal(ob.status, 'done'); assert.equal(ob.text, 'B0')
  } finally { rt.restore(); registerTransport(null); resetBridgeGiveUp() }
})

test('runs on the shared agent never overlap: a second question waits for the first to wind down', async () => {
  const rt = slowRuntime(answerWithCard, 15)
  try {
    const { core, agent } = await connected()
    const first = new AbortController()
    const p1 = runOverAgui(core as never, agent as never, 'A', {}, first.signal, () => {})
    await new Promise(r => setTimeout(r, 40))
    first.abort()
    const out2 = await runOverAgui(core as never, agent as never, 'B', {}, signal(), () => {})
    assert.equal((await p1).status, 'stopped')
    assert.equal(out2.status, 'done')
    assert.equal(out2.text, Array.from({ length: 8 }, (_, i) => `B${i}`).join(''), 'only B\'s own text')
    assert.equal((out2 as { toolCalls?: unknown[] }).toolCalls?.length, 1)
  } finally { rt.restore() }
})

test('stop while the bridge is still loading: the question settles at once as stopped, nothing is sent, the panel is free again', async () => {
  const calls: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string) => { calls.push(String(url)); return new Response('{}', { status: 429 }) }) as unknown as typeof fetch
  try {
    resetBridgeGiveUp(); registerTransport(null)
    const ctl = new AbortController()
    const pending = pickTransport(true, 60000)('问', {}, ctl.signal, () => {})
    await new Promise(r => setTimeout(r, 20))
    const stoppedAt = Date.now()
    ctl.abort()
    assert.deepEqual(await pending, { status: 'stopped', text: '' })
    assert.ok(Date.now() - stoppedAt < 200, 'not after the bridge wait')
    let sentLater = false
    registerTransport(async () => { sentLater = true; return { status: 'done', text: 'x' } })
    await new Promise(r => setTimeout(r, 20))
    assert.equal(sentLater, false, 'the stopped question is not sent when the bridge arrives')
    assert.deepEqual(calls, [])
    // The next question uses the bridge as usual.
    assert.equal((await pickTransport(true, 60000)('再问', {}, signal(), () => {})).text, 'x')
  } finally { globalThis.fetch = realFetch; registerTransport(null); resetBridgeGiveUp() }
})
