// Which transport 问夹夹 sends a question over (#1393). The server decides: `/api/agent/quota` says `copilotkit: true`
// when this Worker serves the CopilotKit runtime (COPILOTKIT_AT_EDGE), and the panel then asks over AG-UI through the
// lazily loaded bridge (CopilotBridge.tsx). Otherwise, and whenever that path is missing or fails to load, the old SSE
// route (`streamChat`) answers. A browser can override the server with `?agent=copilotkit` / `?agent=legacy`.
// Nothing in this file imports CopilotKit, so the public first screen does not pay for it.
import { streamChat, type AgentContext, type AgentQuota, type ChatOutcome, type WaitPhase } from './agent.ts'

/** localStorage key of the per-browser override: "1" forces CopilotKit, "0" forces the old route, absent follows the server. */
export const COPILOT_FLAG = 'qqbot.agentCopilotkit'

export type ChatAt = { context?: AgentContext | null; threadId?: string | null; turnId?: string }
export type Transport = (text: string, at: ChatAt, signal: AbortSignal, onText: (text: string, phase: WaitPhase | null) => void) => Promise<ChatOutcome>
export type Override = 'on' | 'off' | null

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const browserStorage = (): Store | null => { try { return localStorage } catch { return null } }

/** The per-browser override, read once per page. A query value is remembered so it survives navigation; `?agent=auto` forgets it. */
export function copilotOverride(search = typeof location === 'undefined' ? '' : location.search, storage: Store | null = browserStorage()): Override {
  const asked = new URLSearchParams(search).get('agent')
  try {
    if (asked === 'copilotkit') storage?.setItem(COPILOT_FLAG, '1')
    else if (asked === 'legacy') storage?.setItem(COPILOT_FLAG, '0')
    else if (asked === 'auto') storage?.removeItem(COPILOT_FLAG)
    const kept = storage?.getItem(COPILOT_FLAG)
    return kept === '1' ? 'on' : kept === '0' ? 'off' : null
  } catch { return asked === 'copilotkit' ? 'on' : asked === 'legacy' ? 'off' : null }
}

/** Ask over AG-UI? The override wins; otherwise the server's word. Without a quota read yet, the old route. */
export const copilotWanted = (override: Override, quota: AgentQuota | null | undefined) => override === 'on' || (override !== 'off' && quota?.copilotkit === true)

/** The transport for one question, decided when it is sent. With CopilotKit wanted, the waiting logic (agent-transport-copilot.ts)
 * is itself a lazy chunk, so the first screen carries only this switch; if that chunk fails to load the question still goes over the old route. */
export function pickTransport(wanted: () => boolean, wait?: number): Transport {
  return (...a) => !wanted() ? streamChat(...a) : import('./agent-transport-copilot.ts').then(m => m.copilotTransport(streamChat, wait)(...a), () => streamChat(...a))
}
