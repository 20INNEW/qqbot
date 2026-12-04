import { useEffect, useState } from 'react'
import { Copy, Plug, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Skeleton } from '@/components/ui/skeleton'
import { grantedAt, mcpClients, revokePath, type McpClient } from './mcp-clients'
import { OAUTH_NOTE } from './mcp-config'
import { copy } from './McpKeys'
import { featureOn } from './account'
import { useAccount, useAccountRevision } from './use-account'

const PATH = '/api/account/mcp-clients'

/** 已授权的客户端 (#1297): the apps (Claude 网页版, ChatGPT …) that were connected to 夹夹 with this login. Hidden where MCP is off. */
export function McpClientsCard({ className }: { className: string }) {
  const [items, setItems] = useState<McpClient[] | null>(null), [hidden, setHidden] = useState(false)
  const [asking, setAsking] = useState<string | null>(null), [busy, setBusy] = useState(false)
  // Refetched after an account change too: unbinding QQ removes every grant (#1303).
  const revision = useAccountRevision()
  const { me } = useAccount(), on = featureOn(me, 'mcpClients')
  useEffect(() => {
    if (!on) return
    let live = true
    fetch(PATH, { credentials: 'same-origin' }).then(async r => {
      const list = r.ok ? mcpClients(await r.json().catch(() => null)) : null
      if (!live) return
      if (list) setItems(list); else setHidden(true)
    }).catch(() => { if (live) setHidden(true) })
    return () => { live = false }
  }, [revision, on])
  const revoke = async (id: string) => {
    setBusy(true)
    try {
      const r = await fetch(revokePath(id), { method: 'DELETE', credentials: 'same-origin' })
      if (r.ok || r.status === 404) { setItems(list => list && list.filter(c => c.id !== id)); toast.success('已吊销，这个应用马上不能再读夹夹') } else toast.error('吊销失败，请稍后再试')
    } catch { toast.error('吊销失败，请稍后再试') }
    setBusy(false); setAsking(null)
  }
  const endpoint = new URL('/mcp', window.location.origin).href
  if (hidden || (me && !on)) return null
  if (items === null) return <Skeleton className="h-28 rounded-[22px]" />
  return (
    <section id="mcp-clients" className={className}>
      <div className="flex flex-col gap-1">
        <span className="text-base font-bold">已授权的应用</span>
        <span className="text-sm text-muted-foreground">用这个账号登录授权过的应用（比如 Claude 网页版、ChatGPT）。它们能读到的内容和额度，和你自己的 key 一样；吊销后立刻失效。</span>
      </div>
      {items.length ? (
        <ul className="flex flex-col">
          {items.map(c => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t py-3 first:border-t-0">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-sky-soft"><Plug className="size-5" /></span>
              <span className="flex min-w-0 flex-[1_1_200px] flex-col"><span className="truncate text-[16px] font-bold">{c.name}</span><span className="font-mono text-xs text-muted-foreground">{c.host ? `${c.host} · ` : ''}授权于 <span data-testid="mcp-grant-time" className="whitespace-nowrap">{grantedAt(c.createdAt)}</span></span></span>
              {asking === c.id
                ? <span className="flex flex-wrap items-center gap-2 text-sm"><span className="text-muted-foreground">吊销后它不能再读夹夹，确定吗？</span><button type="button" disabled={busy} onClick={() => void revoke(c.id)} className="h-10 rounded-xl border border-coral-ink/40 px-4 font-bold text-coral-ink">吊销</button><button type="button" onClick={() => setAsking(null)} className="h-10 rounded-xl border px-4">取消</button></span>
                : <button type="button" onClick={() => setAsking(c.id)} className="flex h-11 items-center gap-2 rounded-xl border border-coral-ink/40 px-4.5 text-sm font-bold text-coral-ink"><Trash2 className="size-4" />吊销</button>}
            </li>
          ))}
        </ul>
      ) : (
        <div className="flex min-w-0 flex-col gap-3">
          <p className="text-sm text-muted-foreground">还没有授权过应用。在支持 OAuth 的客户端里添加夹夹的 MCP 地址，就会跳到这里授权。{OAUTH_NOTE}</p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-sky-soft px-4 py-3 text-sm">
            <span className="font-bold">服务地址</span>
            <code className="min-w-0 flex-1 break-all">{endpoint}</code>
            <button type="button" onClick={() => void copy(endpoint, '已复制服务地址')} className="flex h-10 items-center gap-1.5 rounded-xl border bg-card px-3 font-bold"><Copy className="size-4" />复制</button>
          </div>
        </div>
      )}
    </section>
  )
}
