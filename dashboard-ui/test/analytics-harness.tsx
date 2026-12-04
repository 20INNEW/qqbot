import { useAccount } from '../src/public/use-account'
import { setUsageAdmin } from '../src/public/is-admin'
import { useAgentChat } from '../src/public/use-agent'
import { AgentPanel } from '../src/public/AgentPanel'
import { usePageAnalytics } from '../src/public/page-analytics'
import { EntryPage } from '../src/public/EntryPage'

/** The same two lines PublicSite uses, then the real chat panel. */
export function ChatProbe() {
  const account = useAccount()
  const isAdmin = account.me?.isAdmin === true
  setUsageAdmin(isAdmin, !account.loading)
  const agent = useAgentChat(account.state === 'in', account.me?.tier, isAdmin)
  return <AgentPanel agent={agent} signedIn={account.state === 'in'} loginHref="/login" />
}

/** Detail page plus the site's scroll/dwell hook, sharing that admin bit. */
export function DetailProbe() {
  const account = useAccount()
  const isAdmin = account.me?.isAdmin === true
  setUsageAdmin(isAdmin, !account.loading)
  usePageAnalytics(location.pathname + location.search, isAdmin, account.loading)
  return <EntryPage id="e1" />
}
