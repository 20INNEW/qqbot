import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { api, toApiError } from '../api'
import { useResource } from '../use-resource'
import { ideasPageUrl, mergeById } from '../public/ideas'
import { IDEA_ADMIN_PATH, IDEA_STATE_LABEL, canHide, canShow, isIdeaAdminList, type IdeaAdminList, type IdeaAdminRow } from './idea-wall'

/** 数据页 → 内容与知识库 → 点子墙 (#1283). An idea starts as 待审 and is not on /ideas until an admin shows it; it can be withdrawn again. */
export function IdeaWallPanel() {
  const list = useResource<IdeaAdminList>(IDEA_ADMIN_PATH, { validate: isIdeaAdminList, keep: true })
  const [text, setText] = useState('')
  const [nick, setNick] = useState('')
  const [saving, setSaving] = useState(false)
  // 列表一页 200 条；更早的用「看更多」接在后面。录入或改状态后回到第一页重新读。
  const [more, setMore] = useState<{ items: IdeaAdminRow[]; next?: string } | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)

  const send = async (body: object, done: string) => {
    setSaving(true)
    try {
      await api(IDEA_ADMIN_PATH, body, undefined, false, { validate: isIdeaAdminList })
      toast.success(done)
      setMore(null)
      list.retry()
      return true
    } catch (e) {
      toast.error(`没成功：${toApiError(e).message}`)
      return false
    } finally { setSaving(false) }
  }
  const add = async () => {
    if (await send({ action: 'create', text, nick }, '已录入，待审')) { setText(''); setNick('') }
  }

  const items = mergeById(list.data?.items ?? [], more?.items ?? [])
  const nextUrl = ideasPageUrl(IDEA_ADMIN_PATH, more ? more.next : list.data?.next)
  const loadMore = async () => {
    if (!nextUrl) return
    setLoadingMore(true)
    try {
      const page = await api<{ items: IdeaAdminRow[]; next?: string }>(nextUrl, undefined, undefined, false, { validate: isIdeaAdminList })
      setMore(prev => ({ items: [...(prev?.items ?? []), ...page.items], next: page.next }))
    } catch (e) { toast.error(`没加载出来：${toApiError(e).message}`) } finally { setLoadingMore(false) }
  }
  return <div data-card="idea-wall" data-tone={list.loading && !list.data ? 'loading' : list.error ? 'error' : items.length ? 'ready' : 'zero'}>
    <Card aria-label="点子墙" className="min-w-0">
      <CardContent className="p-6">
        <h2 className="font-semibold">点子墙</h2>
        <p className="text-xs text-muted-foreground mt-2">群友的「想搭一个 xx 的 agent」。在这里录入一句话，审过之后点「展示」才会出现在公开的点子墙页；不要写 QQ 号、群号、邮箱和链接。</p>
        <form className="mt-5 grid gap-3 sm:grid-cols-[1fr_10rem_auto]" onSubmit={e => { e.preventDefault(); void add() }}>
          <Input aria-label="点子" placeholder="想搭一个……的 agent（最多 200 字）" value={text} maxLength={200} onChange={e => setText(e.target.value)} />
          <Input aria-label="昵称" placeholder="昵称（可留空）" value={nick} maxLength={20} onChange={e => setNick(e.target.value)} />
          <Button type="submit" size="sm" disabled={saving || !text.trim()}>录入</Button>
        </form>
        {list.loading && !list.data ? <Skeleton className="h-16 mt-5" />
          : list.error ? <p className="text-sm text-muted-foreground mt-5">{list.error.message}<Button variant="link" size="sm" className="h-auto p-0 ml-2 text-xs" onClick={list.retry}>重试</Button></p>
          : !items.length ? <p className="text-sm text-muted-foreground mt-5 p-5 border rounded-xl">还没有录入过点子。</p>
          : <ul className="mt-5 grid gap-3">{items.map(item => <li key={item.id} data-idea-row={item.id} className="border rounded-xl p-4 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm break-words [overflow-wrap:anywhere]">{item.text}</p>
                <p className="text-xs text-muted-foreground mt-1">{item.nick} · {item.submittedAt.slice(0, 10)}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={item.state === 'published' ? 'default' : 'secondary'} data-state={item.state}>{IDEA_STATE_LABEL[item.state]}</Badge>
                {canShow(item) && <Button size="sm" disabled={saving} aria-label={`展示点子 ${item.id}`} onClick={() => void send({ action: 'publish', id: item.id }, '已展示，公开页马上能看到')}>{item.state === 'withdrawn' ? '重新展示' : '展示'}</Button>}
                {canHide(item) && <Button size="sm" variant="outline" disabled={saving} aria-label={`撤回点子 ${item.id}`} onClick={() => void send({ action: 'withdraw', id: item.id }, '已撤回，公开页不再显示')}>撤回</Button>}
              </div>
            </div>
          </li>)}</ul>}
        {nextUrl && items.length > 0 && <Button variant="outline" size="sm" className="mt-4" disabled={loadingMore} onClick={() => void loadMore()} data-ideas-more>{loadingMore ? '加载中…' : '看更多'}</Button>}
      </CardContent>
    </Card>
  </div>
}
