import { Component, type ReactNode } from 'react'
import { claimAutoReload, failureCopy, isChunkLoadError } from '@/chunk-error'
import { Button } from '@/components/ui/button'

type Props = {
  children: ReactNode
  /** Full-page layout for the app root; inline for a section. */
  page?: boolean
  /** #1429: a changed key clears a render error (the user moved to another section). */
  resetKey?: string
  /** #1429: a render error can come from the data (a null item), which a bare re-render cannot fix: retry first asks the owner to load that data again. */
  onRetry?: () => void
  /** Freshly loaded data: when any entry changes identity, a render error is cleared so the new data gets its turn. */
  resetOn?: readonly unknown[]
  /** #1522: content shown above the failure notice (the server-rendered body of a public page) so a failed chunk does not blank it. */
  keep?: ReactNode
}
type State = { error: unknown; failed: boolean; autoReloaded: boolean }
export class ChunkErrorBoundary extends Component<Props, State> {
  state: State = { error: null, failed: false, autoReloaded: false }
  static getDerivedStateFromError(error: unknown) { return { error, failed: true } }
  componentDidCatch(error: unknown) {
    if (!isChunkLoadError(error)) { console.error(error); return }
    // The reload window is spent when this tab already reloaded: say so and offer a clear button instead of looping.
    if (claimAutoReload()) window.location.reload()
    else this.setState({ autoReloaded: true })
  }
  componentDidUpdate(prev: Props) {
    if (!this.state.failed || isChunkLoadError(this.state.error)) return
    const a = prev.resetOn ?? [], b = this.props.resetOn ?? []
    if (prev.resetKey !== this.props.resetKey || a.length !== b.length || a.some((x, i) => x !== b[i])) this.setState({ error: null, failed: false })
  }
  render() {
    if (!this.state.failed) return this.props.children
    const { kind, title, detail } = failureCopy(this.state.error, this.state.autoReloaded)
    const body = <div role="alert" data-failure={kind} className="grid gap-3 justify-items-start"><p className="text-sm font-semibold">{title}</p><p className="text-sm text-muted-foreground">{detail}</p>
      <div className="flex flex-wrap gap-2">
        {kind === 'render' && <Button size="sm" onClick={() => { this.props.onRetry?.(); this.setState({ error: null, failed: false }) }}>重试</Button>}
        <Button size="sm" variant={kind === 'render' ? 'outline' : 'default'} className={this.state.autoReloaded ? 'min-w-32' : undefined} onClick={() => window.location.reload()}>刷新页面</Button>
      </div></div>
    return this.props.page ? <div className="min-h-svh grid place-items-center px-5">{body}</div> : <div className="py-6">{this.props.keep}{body}</div>
  }
}
