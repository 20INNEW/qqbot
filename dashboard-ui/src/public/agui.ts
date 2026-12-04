// 问夹夹 over AG-UI (#1393). The new transport speaks the AG-UI events of #1418 but must feel exactly
// like the old SSE stream, so every AG-UI event is translated into the old `delta/replace/status/done/error` event and
// folded by the same `applyEvent`. Pure, so the parity with `streamChat` is unit-tested.
import { applyEvent, refusal, type AgentNotice, type ChatOutcome, type SseEvent, type WaitPhase } from './agent.ts'
import { applyToolEvent, isToolEvent, type ToolCall } from './generative/tool-calls.ts'

/** The AG-UI events the panel reads (the subset #1418 sends). `RUN_FINISHED.result` carries what the old `done` carried. */
export type AguiEvent = {
  type: string; delta?: string; threadId?: string; code?: string; message?: string; stepName?: string
  messages?: { role?: string; content?: unknown }[]; result?: unknown; toolCallId?: string; toolCallName?: string
}
/** The CopilotKit runtime on the gateway (`COPILOT_RUNTIME_PATH` in gateway/worker/copilot-runtime.js).
 * It hands each run to the AG-UI endpoint `/api/agent/ag-ui` in the same Worker. One constant, so the contract moves in one place. */
export const COPILOT_RUNTIME_PATH = '/api/agent/ag-ui/copilotkit'

/** The d1 thread of the conversation travels as `state.jiajiaThreadId` (request) and `result.jiajiaThreadId` (RUN_FINISHED). */
export const THREAD_STATE_KEY = 'jiajiaThreadId'

/** One AG-UI event as the old SSE event, or null when the panel does not need it. */
export function aguiToSse(ev: AguiEvent): SseEvent | null {
  switch (ev.type) {
    case 'TEXT_MESSAGE_CONTENT': return typeof ev.delta === 'string' ? { event: 'delta', data: JSON.stringify({ text: ev.delta }) } : null
    // A snapshot replaces what is shown (a retry, or a filter that rewrote the text), as the old `replace` did.
    case 'MESSAGES_SNAPSHOT': {
      const last = [...(ev.messages ?? [])].reverse().find(m => m?.role === 'assistant')
      return last && typeof last.content === 'string' ? { event: 'replace', data: JSON.stringify({ text: last.content }) } : null
    }
    case 'STEP_STARTED': return ev.stepName ? { event: 'status', data: JSON.stringify({ phase: ev.stepName }) } : null
    case 'RUN_FINISHED': {
      const r = ev.result && typeof ev.result === 'object' ? ev.result as Record<string, unknown> : {}
      const { [THREAD_STATE_KEY]: threadId, ...rest } = r
      return { event: 'done', data: JSON.stringify({ ...rest, ...(typeof threadId === 'string' && threadId ? { threadId } : {}) }) }
    }
    case 'RUN_ERROR': return { event: 'error', data: JSON.stringify({ code: ev.code ?? 'failed' }) }
    default: return null
  }
}

/** What a failed AG-UI request throws (`HTTP <status>: <body>`, with `status` and `payload`): the same refusal as the old route. */
export function aguiRefusal(error: unknown): ChatOutcome {
  const e = error as { status?: unknown; payload?: unknown } | null
  const status = typeof e?.status === 'number' ? e.status : 0
  const payload = e?.payload && typeof e.payload === 'object' ? e.payload as { error?: unknown; code?: unknown } : null
  return { status: 'refused', text: '', notice: refusal(status, payload), ...(status === 429 ? { httpStatus: 429 as const } : {}) }
}

/** Stable RUN_ERROR codes of the real endpoint that the old route answered with a refusal (HTTP 200 + RUN_ERROR there, not a 4xx). */
export function aguiRunErrorRefusal(ev: AguiEvent): ChatOutcome | null {
  const said = typeof ev.message === 'string' && ev.message.trim() ? ev.message.trim() : ''
  const notice = ((): AgentNotice | null => {
    switch (ev.code) {
      case 'quota_exceeded': return refusal(429, { error: said, code: 'quota' })
      case 'busy': return refusal(429, { error: said, code: 'busy' })
      case 'rate_limited': return refusal(429, { error: said, code: 'rate_limited' })
      // Same words as the old route's 401 / 404 (refusal in agent.ts), not the server's own, so both transports read alike.
      case 'login_required': return refusal(401, { code: 'login' })
      case 'not_found': return refusal(404, { code: 'not_found' })
      case 'invalid_request': return refusal(400, { error: said })
      default: return null
    }
  })()
  if (!notice) return null
  // quota, busy and the IP limiter are all 429s on the old route. A 200 RUN_ERROR still has to record that (#1632).
  const http429 = ev.code === 'quota_exceeded' || ev.code === 'busy' || ev.code === 'rate_limited'
  return { status: 'refused', text: '', notice, ...(http429 ? { httpStatus: 429 as const } : {}) }
}

/** HTTP statuses that mean this Worker has no CopilotKit runtime (404/405) or cannot serve it (503): the question must go
 * over the old route instead of showing an error. */
export const AGUI_MISSING_STATUSES = [404, 405, 503]

/** The HTTP status of a failed request: `status` for a run, `runtimeInfoStatus` when the runtime's `/info` itself failed
 * (CopilotKit throws that from a provisional agent before any run is sent). */
const failedStatus = (error: unknown): number | undefined => {
  const e = error as { status?: unknown; runtimeInfoStatus?: unknown } | null
  return typeof e?.status === 'number' ? e.status : typeof e?.runtimeInfoStatus === 'number' ? e.runtimeInfoStatus : undefined
}

/** Legacy HTTP status of a RUN_ERROR code: the chat route answers a failure that comes before any event as plain JSON with
 * this status (CHAT_ERROR in src/web-agent/edge-http.ts), which the old panel shows as a refusal with the draft kept. */
const LEGACY_STATUS: Record<string, number> = { timeout: 504, aborted: 499, failed: 502, content_refused: 502, unavailable: 503, forbidden: 403, rate_limited: 429 }

/** Run one question. `start` feeds AG-UI events to `emit` and settles when the run ends; the result is what `streamChat` returns. */
export async function streamAgui(
  start: (emit: (ev: AguiEvent) => void) => Promise<void>, signal: AbortSignal, onText: (text: string, phase: WaitPhase | null) => void, now: () => number = Date.now,
): Promise<ChatOutcome> {
  const started = now()
  const elapsed = () => Math.max(0, Math.round(now() - started))
  let shown = '', retrieved: number | undefined, firstTokenMs: number | undefined, phase: WaitPhase = 'thinking'
  let outcome: ChatOutcome | null = null
  // #1394/#1395: card calls arrive as TOOL_CALL_* before RUN_FINISHED; they go out with a finished answer only.
  let calls: ToolCall[] = []
  // The AG-UI endpoint sends a failure that came before any chat event as RUN_STARTED + RUN_ERROR and nothing else; the old route
  // answered that as JSON, i.e. a refusal. Anything else seen first (a step, text, a snapshot) means the stream had begun.
  let begun = false
  const finish = (status: 'done' | 'stopped' | 'failed'): ChatOutcome => ({
    status, text: shown,
    ...(retrieved !== undefined && { retrieved }),
    ...(status === 'done' && { firstTokenMs: firstTokenMs ?? elapsed(), totalMs: elapsed() }),
  })
  const emit = (ev: AguiEvent) => {
    // Stopped: nothing after the stop may touch the answer (#1503 review: a late RUN_FINISHED must not turn it into done).
    if (outcome || signal.aborted) return
    if (isToolEvent(ev)) { begun = true; calls = applyToolEvent(calls, ev); return }
    if (ev.type === 'RUN_ERROR' && !shown) {
      const refused = aguiRunErrorRefusal(ev)
      if (refused) { outcome = refused; return }
      if (!begun) {
        const said = typeof ev.message === 'string' && ev.message.trim() ? ev.message.trim() : undefined
        const status = LEGACY_STATUS[ev.code ?? ''] ?? 502
        outcome = { status: 'refused', text: '', notice: refusal(status, { error: said, code: ev.code }), ...(status === 429 ? { httpStatus: 429 as const } : {}) }
        return
      }
    }
    if (ev.type !== 'RUN_STARTED' && ev.type !== 'RUN_ERROR') begun = true
    const sse = aguiToSse(ev)
    if (!sse) return
    const step = applyEvent(shown, sse)
    if (step.retrieved !== undefined) retrieved = step.retrieved
    if (step.phase) phase = step.phase
    const cleared = sse.event === 'replace' && step.text === ''
    if (cleared) phase = 'thinking'
    const changed = step.text !== shown
    if (changed) { shown = step.text; if (firstTokenMs === undefined && shown) firstTokenMs = elapsed() }
    if (changed || step.phase || cleared) onText(shown, shown ? null : phase)
    if (step.status !== 'streaming') {
      outcome = { ...finish(step.status), ...(step.reason ? { reason: step.reason } : {}), ...(step.remaining !== undefined && { remaining: step.remaining }), ...(step.threadId && { threadId: step.threadId }), ...(step.turnId && { turnId: step.turnId }), ...(step.fixed && { fixed: true as const }), ...(step.provider && { provider: step.provider }), ...(step.status === 'done' && calls.some(c => c.done) && { toolCalls: calls.filter(c => c.done) }) }
    }
  }
  const stopped = (): ChatOutcome => ({ status: 'stopped', text: shown, ...(retrieved !== undefined && { retrieved }) })
  // A stop settles the question at once, as on the old route: the run may take a moment to wind down, and nothing it still
  // sends is shown (emit drops it).
  let onAbort = () => {}
  const aborted = new Promise<'aborted'>(resolve => { onAbort = () => resolve('aborted'); signal.addEventListener('abort', onAbort, { once: true }) })
  try {
    if (signal.aborted) return stopped()
    const run = start(emit)
    run.catch(() => {}) // after a stop its failure is no longer anyone's to report
    if (await Promise.race([run.then(() => 'ran' as const), aborted]) === 'aborted') return outcome ?? stopped()
  } catch (error) {
    if (outcome) return outcome
    if (signal.aborted) return stopped()
    const missing = failedStatus(error)
    if (!shown && missing !== undefined && AGUI_MISSING_STATUSES.includes(missing)) return { status: 'refused', text: '', notice: refusal(missing, null), fallback: true } as ChatOutcome
    // An error before any output is a refusal (login, quota…); one after output is a cut-off answer.
    if (!shown && missing !== undefined) return aguiRefusal(error)
    if (!shown && firstTokenMs === undefined && (error as { status?: unknown } | null)?.status === undefined && /fetch|network/i.test(String((error as Error)?.message))) {
      return { status: 'refused', text: '', notice: { kind: 'failed', text: '网络连接失败，检查一下网络再试。' } }
    }
    return { status: 'failed', text: shown, ...(retrieved !== undefined && { retrieved }) }
  } finally { signal.removeEventListener('abort', onAbort) }
  // The run ended without `done`: the answer was cut off.
  return outcome ?? { status: signal.aborted ? 'stopped' : 'failed', text: shown, ...(retrieved !== undefined && { retrieved }) }
}
