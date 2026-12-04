import { AgentCtx, type AgentApi } from '../src/public/use-agent'
import { WorkspacePage } from '../src/public/WorkspacePage'

/** Signed-in home with a stand-in for the side chat, so the checklist can open 问夹夹. */
export function WorkspaceProbe({ onAsk }: { onAsk: (prompt: string) => void }) {
  const agent = {
    available: false, status: 'on', isAdmin: false, activity: 0, ask: onAsk,
    setOpen() {}, reset() {}, openThread: async () => {}, remove: async () => ({ ok: true as const, deleted: 0 }),
  } as AgentApi
  return <AgentCtx.Provider value={agent}><WorkspacePage /></AgentCtx.Provider>
}
