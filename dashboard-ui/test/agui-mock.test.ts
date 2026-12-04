/** #1393: the offline mock speaks the AG-UI contract of #1418 through the CopilotKit runtime's routes (`--copilotkit on`), and the panel's translator reads it end to end. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { COPILOT_RUNTIME_PATH, streamAgui, type AguiEvent } from '../src/public/agui.ts'

async function withMock<T>(run: (base: string) => Promise<T>, copilotkit = 'on'): Promise<T> {
  const port = 4600 + Math.floor(Math.random() * 300)
  const child = spawn(process.execPath, [path.join(import.meta.dirname, 'mock-api-server.mjs'), '--dist', import.meta.dirname, '--data', path.join(import.meta.dirname, 'mock-showcase.json'), '--port', String(port), '--copilotkit', copilotkit], { stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('mock did not start')), 15000)
      child.stdout.on('data', d => { if (String(d).includes('mock dashboard')) { clearTimeout(timer); resolve() } })
      child.on('exit', () => reject(new Error('mock exited')))
    })
    return await run(`http://127.0.0.1:${port}`)
  } finally { child.kill() }
}

const input = (state: unknown) => ({ threadId: 'agui-run', runId: 'r1', messages: [{ id: 'm1', role: 'user', content: '你好' }], state, forwardedProps: {} })

async function events(base: string, body: unknown): Promise<AguiEvent[]> {
  const res = await fetch(`${base}${COPILOT_RUNTIME_PATH}/agent/default/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal(res.status, 200)
  return (await res.text()).split('\n\n').filter(Boolean).map(block => JSON.parse(block.replace(/^data: /, '')))
}

test('the mock serves the runtime: /info names the agent, quota says copilotkit, and without the flag neither exists', async () => {
  await withMock(async base => {
    const info = await (await fetch(`${base}${COPILOT_RUNTIME_PATH}/info`)).json() as { agents: Record<string, unknown> }
    assert.ok(info.agents.default)
    assert.equal((await (await fetch(`${base}/api/agent/quota`)).json() as { copilotkit?: boolean }).copilotkit, true)
  })
  await withMock(async base => {
    assert.equal((await fetch(`${base}${COPILOT_RUNTIME_PATH}/info`)).ok, false)
    assert.equal('copilotkit' in (await (await fetch(`${base}/api/agent/quota`)).json() as object), false)
  }, 'off')
})

test('the mock answers a run with #1418 events and card calls, and the translator folds them into a done answer with its cards', async () => {
  await withMock(async base => {
    const evs = await events(base, input({}))
    const types = evs.map(e => e.type)
    assert.equal(types[0], 'RUN_STARTED')
    assert.ok(types.includes('TEXT_MESSAGE_START') && types.includes('TEXT_MESSAGE_CONTENT') && types.includes('TEXT_MESSAGE_END'))
    assert.equal(types.at(-1), 'RUN_FINISHED')
    assert.ok(!types.includes('CUSTOM'), 'no CUSTOM status/replace/done: those are STEP_STARTED, MESSAGES_SNAPSHOT, RUN_FINISHED.result')
    assert.ok(types.indexOf('TOOL_CALL_START') < types.indexOf('TEXT_MESSAGE_END'), 'cards come with the answer, before it ends')
    const out = await streamAgui(async emit => { for (const e of evs) emit(e) }, new AbortController().signal, () => {})
    assert.equal(out.status, 'done')
    assert.ok(out.text.length > 0)
    const calls = (out as { toolCalls?: { name: string; args: string }[] }).toolCalls ?? []
    assert.deepEqual(calls.map(c => c.name), ['show_answer_card', 'show_topic_card'])
    assert.match(calls[0].args, /^\{"qaId":"[a-f0-9]{24}"\}$/)
    assert.match(calls[1].args, /^\{"topicId":"[a-z0-9-]+"\}$/)
  })
})

test('the old path /api/agui/ask and /api/copilotkit are not served by the mock', async () => {
  await withMock(async base => {
    for (const p of ['/api/agui/ask', '/api/copilotkit']) {
      const res = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input({})) })
      assert.ok(!(res.headers.get('content-type') ?? '').includes('event-stream'), p)
    }
  })
})

test('the mock answers quota / login refusals as HTTP 200 + RUN_ERROR (code + message), and streamAgui turns them into the old refusals', async () => {
  await withMock(async base => {
    const ask = () => events(base, input({}))
    assert.equal((await ask()).at(-1)?.type, 'RUN_FINISHED', 'a visitor gets one free question')
    const evs = await ask()
    const err = evs.find(e => e.type === 'RUN_ERROR')!
    assert.equal(err.code, 'login_required')
    assert.ok(err.message)
    const out = await streamAgui(async emit => { for (const e of evs) emit(e) }, new AbortController().signal, () => {})
    assert.deepEqual(out, { status: 'refused', text: '', notice: { kind: 'login', text: '访客可以先免费问一次。登录后就能接着问，还能追问。' } })
  })
})
