// Lazy chunk (#1393): the only module that imports CopilotKit. PublicSite mounts it only when 问夹夹 is available and the
// panel asks over AG-UI (the server offers the runtime, or this browser forced it), so no other page loads it. It renders
// nothing: the panel UI stays AgentPanel. It registers the AG-UI transport that `useAgentChat` sends questions over.
// The core talks to the CopilotKit runtime on the gateway (`runtimeUrl`), the production setup; `agents__unsafe_dev_only`
// (an agent wired straight to an endpoint from the browser) is for development only, per CopilotKit's own docs.
// Only the headless entry (`v2/headless`, `v2/context`) is imported: not the chat components, not the stylesheet, not
// `selfManagedAgents` (a license-key feature, and we run no Intelligence), and not the provider with its UI dependencies.
import { useEffect, useMemo } from 'react'
import { CopilotKitContext, CopilotKitCoreReact } from '@copilotkit/react-core/v2/context'
import { useAgent, useCopilotKit } from '@copilotkit/react-core/v2/headless'
import { COPILOT_RUNTIME_PATH } from './agui'
import { runOverAgui } from './agui-run'
import { registerTransport } from './agent-transport-copilot.ts'
import type { Transport } from './agent-transport.ts'

/** The one agent the runtime serves (`AGENT_ID` in gateway/worker/copilot-runtime.js). */
const AGENT_ID = 'default'

function Bridge() {
  const { agent } = useAgent({ agentId: AGENT_ID, updates: [] })
  const { copilotkit } = useCopilotKit()
  useEffect(() => {
    const transport: Transport = (text, at, signal, onText) => runOverAgui(copilotkit as never, agent as never, text, at, signal, onText)
    registerTransport(transport)
    return () => registerTransport(null)
  }, [agent, copilotkit])
  return null
}

export default function CopilotBridge() {
  // The `/info` request starts from the effect below, not from the constructor: a render that React throws away
  // (StrictMode, Suspense) must not send its own.
  const value = useMemo(() => ({
    copilotkit: new CopilotKitCoreReact({ runtimeUrl: COPILOT_RUNTIME_PATH, credentials: 'same-origin', deferInitialConnection: true }),
    executingToolCallIds: new Set<string>(), showIntelligenceIndicator: false,
  }), [])
  useEffect(() => { value.copilotkit.connect() }, [value])
  return <CopilotKitContext.Provider value={value}><Bridge /></CopilotKitContext.Provider>
}
