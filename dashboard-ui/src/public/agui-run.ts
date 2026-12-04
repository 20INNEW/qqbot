// One AG-UI run through CopilotKit's `runAgent` (#1393). No React and no side effects, so the test drives the real
// `runAgent` + `HttpAgent` with a fake fetch. CopilotKit's `runAgent` swallows a failed request (HTTP 503/404/429…): it reports
// it to its error subscribers and resolves normally. The failure is only visible to the agent subscriber's `onRunFailed`, so it is captured there and rethrown
// (it carries `status` and `payload`), and `streamAgui` turns it into the old refusal or the fallback to the old route.
import { streamAgui, THREAD_STATE_KEY, type AguiEvent } from './agui.ts'
import type { AgentContext, WaitPhase, ChatOutcome } from './agent.ts'

type Sub = { unsubscribe: () => void }
/** The slice of an AG-UI agent and of CopilotKit core the run uses. */
export type RunAgent = {
  threadId?: string; setState: (s: Record<string, unknown>) => void; setMessages: (m: { id: string; role: 'user'; content: string }[]) => void
  subscribe: (s: { onEvent?: (p: { event: unknown }) => void; onRunFailed?: (p: { error: unknown }) => void }) => Sub
  /** HttpAgent's controller for the run's request; `HttpAgent.runAgent` makes a new one at the start of each run, before the
   * proxied agent reads the runtime's /info, so aborting it also stops a run whose request has not gone out yet. */
  abortController?: AbortController
  detachActiveRun?: () => Promise<void>
}
export type RunCore = { runAgent: (p: { agent: never; forwardedProps: Record<string, unknown> }) => Promise<unknown> }

/** The run in progress on each agent. The bridge has one shared agent: its thread id, state, messages and subscribers belong
 * to one run at a time, so a run starts only after the previous one on that agent has wound down (review of #1585: two
 * questions released together both sent the second question and mixed their events). */
const busy = new WeakMap<object, Promise<void>>()

/** Stop this run for real: abort its HTTP request, sent or not yet sent (the runtime then aborts the endpoint in the Worker), and detach it. The
 * proxied agent's own `abortRun` only POSTs `/stop/<threadId>`, which our runtime answers with "nothing running" (a run lives
 * only in its request), so it is not used. The server's turn is freed by the panel's POST /api/agent/stop, as on the old route. */
function stopRun(agent: RunAgent) {
  try { agent.abortController?.abort() } catch { /* already over */ }
  void agent.detachActiveRun?.().catch(() => {})
}

export function runOverAgui(
  core: RunCore, agent: RunAgent, text: string, at: { context?: AgentContext | null; threadId?: string | null; turnId?: string },
  signal: AbortSignal, onText: (text: string, phase: WaitPhase | null) => void, now?: () => number,
): Promise<ChatOutcome> {
  return streamAgui(async emit => {
    const previous = busy.get(agent) ?? Promise.resolve()
    let release = () => {}
    const mine = new Promise<void>(resolve => { release = resolve })
    busy.set(agent, previous.then(() => mine))
    await previous
    try {
      // Stopped while waiting for the previous run: this question is never sent.
      if (signal.aborted) return
      // Memory lives in the D1 thread (#1391): only the new question is sent. The D1 thread rides in `state.jiajiaThreadId` (#1418);
      // without one the server opens a thread and reports it in `RUN_FINISHED.result.jiajiaThreadId`. The AG-UI thread id is only this run's.
      agent.threadId = crypto.randomUUID()
      agent.setState(at.threadId ? { [THREAD_STATE_KEY]: at.threadId } : {})
      agent.setMessages([{ id: crypto.randomUUID(), role: 'user', content: text }])
      let failure: unknown
      const sub = agent.subscribe({ onEvent: ({ event }) => emit(event as AguiEvent), onRunFailed: ({ error }) => { failure = error ?? new Error('run failed') } })
      const stop = () => stopRun(agent)
      signal.addEventListener('abort', stop)
      try {
        // turnId: the id the stop button frees (#1331); the AG-UI endpoint passes it to the chat route as the old transport does.
        await core.runAgent({ agent: agent as never, forwardedProps: { ...(at.context ? { context: { kind: at.context.kind, id: at.context.id } } : {}), ...(at.turnId ? { turnId: at.turnId } : {}) } })
      } finally { signal.removeEventListener('abort', stop); sub.unsubscribe() }
      if (failure !== undefined) throw failure
    } finally { release() }
  }, signal, onText, now)
}
