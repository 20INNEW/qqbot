import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import type { AccountView } from './use-account'

/** Only an explicit signed-out answer may ask the reader to log in. */
export function AccountGate({ account, login, children }: { account: AccountView; login: ReactNode; children: ReactNode }) {
  if (account.state === 'in') return children
  if (account.loading) return <p role="status" className="text-sm text-muted-foreground">正在确认登录状态…</p>
  if (account.state === 'out') return login
  if (account.state === 'off') return <p role="status" className="text-sm text-muted-foreground">账号功能暂时不可用，请稍后再来。</p>
  return <div className="flex flex-col items-start gap-2"><p role="status" className="text-sm text-muted-foreground">暂时无法确认登录状态，你的草稿会保留。</p><Button variant="outline" size="sm" onClick={account.retry}>重新检查登录状态</Button></div>
}
