// #1393: catches a failed CopilotBridge chunk (offline, stale hashed file after a deploy) or a crash inside it, so the
// whole site never goes blank. The switch is cleared and questions go over the old route. No CopilotKit import here.
import { Component, type ReactNode } from 'react'
import { COPILOT_FLAG } from './agent-transport.ts'

export default class BridgeBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })
  componentDidCatch() {
    // Clear a forced switch at once (the transport module may be the thing that failed), then release the questions waiting for the bridge.
    try { if (localStorage.getItem(COPILOT_FLAG) === '1') localStorage.removeItem(COPILOT_FLAG) } catch {}
    import('./agent-transport-copilot.ts').then(m => m.bridgeFailed(), () => {})
  }
  render() { return this.state.failed ? null : this.props.children }
}
