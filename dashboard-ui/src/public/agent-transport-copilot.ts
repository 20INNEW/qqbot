// The CopilotKit side of the transport switch (#1393): waiting for the lazily loaded bridge, giving up on it, falling back to the old
// route. A lazy chunk, loaded by `pickTransport` on the first question with the switch on. No CopilotKit import here either.
import type { ChatOutcome } from './agent.ts'
import { COPILOT_FLAG, type Transport } from './agent-transport.ts'

/** Set by the AG-UI transport on an outcome when this Worker has no AG-UI endpoint, so the old route answers instead. Lives here, not in agui.ts, to keep agui.ts out of the first screen. */
export const aguiEndpointMissing = (outcome: ChatOutcome) => (outcome as { fallback?: boolean }).fallback === true

/** How long a question waits for the bridge chunk before it goes over the old route. */
export const BRIDGE_WAIT_MS = 8000

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const browserStorage = (): Store | null => { try { return localStorage } catch { return null } }

let registered: Transport | null = null
/** Set once the bridge did not show up in time, or this Worker has no AG-UI endpoint: for the rest of this page every question goes over the old route at once, instead of waiting again. A page load starts clean. */
let givenUp = false
const waiting = new Set<(t: Transport | null) => void>()
/** Forget that the bridge was given up on (tests, and a fresh bridge). */
export function resetBridgeGiveUp() { givenUp = false }
export function registerTransport(t: Transport | null) {
  registered = t
  if (t) givenUp = false
  if (t) for (const resolve of waiting) resolve(t)
  if (t) waiting.clear()
}
/** A browser that forced CopilotKit on (`?agent=copilotkit`) goes back to following the server, so a missing runtime is not
 * asked again on every page load (#1503). An override to the old route is kept. */
export function forgetForcedOn(storage: Store | null = browserStorage()) {
  try { if (storage?.getItem(COPILOT_FLAG) === '1') storage.removeItem(COPILOT_FLAG) } catch { /* blocked storage: nothing to forget */ }
}
/** The bridge chunk failed to load or crashed: forget a forced switch, drop the transport and release every question that
 * waits for it, which then goes over the old route at once. */
export function bridgeFailed(storage: Store | null = browserStorage()) {
  forgetForcedOn(storage)
  registered = null
  givenUp = true
  for (const resolve of [...waiting]) resolve(null)
  waiting.clear()
}
/** The bridge's transport once it registers, or null after `ms` (the bridge is given up for this page) or as soon as the
 * question is stopped (it is then settled at once, not after the wait). */
const ready = (ms: number, signal?: AbortSignal) => new Promise<Transport | null>(resolve => {
  if (registered) return resolve(registered)
  const done = (t: Transport | null) => { clearTimeout(timer); signal?.removeEventListener('abort', stopped); resolve(t) }
  const stopped = () => { waiting.delete(done); done(null) }
  const timer = setTimeout(() => { waiting.delete(done); givenUp = true; signal?.removeEventListener('abort', stopped); resolve(null) }, ms)
  waiting.add(done)
  signal?.addEventListener('abort', stopped, { once: true })
})

/** The transport for one question with the switch on: the registered AG-UI transport, or `legacy` when the bridge is unavailable
 * (the chunk failed or is late), so the panel never stays silent. */
export function copilotTransport(legacy: Transport, wait = BRIDGE_WAIT_MS): Transport {
  return async (text, at, signal, onText) => {
    if (givenUp && !registered) return legacy(text, at, signal, onText)
    const t = await ready(wait, signal)
    // Stopped while the bridge was loading: the question is dropped, not sent late (review of #1585).
    if (signal.aborted) return { status: 'stopped', text: '' }
    if (!t) return legacy(text, at, signal, onText)
    const out = await t(text, at, signal, onText)
    // No runtime on this Worker (404/405/503): the old route answers, nothing was shown yet. Remember it for this page, and
    // a forced switch is dropped so the next page load follows the server again (#1503).
    if (aguiEndpointMissing(out) && !signal.aborted) { givenUp = true; registered = null; forgetForcedOn(); return legacy(text, at, signal, onText) }
    return out
  }
}
