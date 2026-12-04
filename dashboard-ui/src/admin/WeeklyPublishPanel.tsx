import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { WeeklyArticle } from '../public/WeeklyArticle'
import { api, toApiError } from '../api'
import { useResource } from '../use-resource'
import {
  STATE_LABEL, WEEKLY_PUBLISH_PATH, canPublish, canWithdraw, isWeeklyPublishList, weeklyPreviewPath,
  type WeeklyPublishRow,
} from './weekly-publish'

/** 数据页 → 内容与知识库 → 每周精选待发布 (#1208). A pending draft is not public until an admin publishes it; the preview below is the public page's own component fed by the same server view. */
export function WeeklyPublishPanel() {
  const list = useResource<{ items: WeeklyPublishRow[] }>(WEEKLY_PUBLISH_PATH, { validate: isWeeklyPublishList, keep: true })
  const [open, setOpen] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const detail = useResource<{ items: WeeklyPublishRow[] }>(open ? weeklyPreviewPath(open) : null, { validate: isWeeklyPublishList, keep: false })
  const row = detail.data?.items[0]

  const act = async (target: WeeklyPublishRow, action: 'publish' | 'withdraw') => {
    setSaving(true)
    try {
      // generatedAt 是管理员看到的那一版；期间草稿被重新生成，服务端会拒绝。
      await api(WEEKLY_PUBLISH_PATH, { week: target.week, action, generatedAt: target.generatedAt }, undefined, false, { validate: isWeeklyPublishList })
      toast.success(action === 'publish' ? '已发布，公开页马上能看到' : '已撤回，公开页不再显示')
      list.retry()
      detail.retry()
    } catch (e) {
      toast.error(`没成功：${toApiError(e).message}`)
    } finally { setSaving(false) }
  }

  const items = list.data?.items ?? []
  return <div data-card="weekly-publish" data-tone={list.loading && !list.data ? 'loading' : list.error ? 'error' : items.length ? 'ready' : 'zero'}>
    <Card aria-label="每周精选待发布" className="min-w-0">
      <CardContent className="p-6">
        <h2 className="font-semibold">每周精选待发布</h2>
        <p className="text-xs text-muted-foreground mt-2">生成好的精选不会自动公开。先预览，确认后点「发布」才会出现在公开的每周精选页；发布后也可以撤回。</p>
        {list.loading && !list.data ? <Skeleton className="h-16 mt-5" />
          : list.error ? <p className="text-sm text-muted-foreground mt-5">{list.error.message}<Button variant="link" size="sm" className="h-auto p-0 ml-2 text-xs" onClick={list.retry}>重试</Button></p>
          : !items.length ? <p className="text-sm text-muted-foreground mt-5 p-5 border rounded-xl">还没有生成好的每周精选。</p>
          : <ul className="mt-5 grid gap-3">{items.map(item => <li key={item.week} data-weekly-row={item.week} className="border rounded-xl p-4 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-mono text-sm">{item.week}</p>
                <p className="text-sm text-muted-foreground break-words">{item.summary ? `${item.summary.title} · ${item.summary.count} 条` : '没通过脱敏检查，暂时不能发布'}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={item.state === 'published' ? 'default' : 'secondary'} data-state={item.state}>{STATE_LABEL[item.state]}</Badge>
                <Button size="sm" variant="outline" aria-label={`预览 ${item.week}`} onClick={() => setOpen(open === item.week ? null : item.week)}>{open === item.week ? '收起' : '预览'}</Button>
              </div>
            </div>
            {open === item.week && <div className="mt-4 border-t pt-4" data-weekly-preview={item.week}>
              {detail.loading ? <Skeleton className="h-24" />
                : detail.error ? <p className="text-sm text-muted-foreground">{detail.error.message}<Button variant="link" size="sm" className="h-auto p-0 ml-2 text-xs" onClick={detail.retry}>重试</Button></p>
                : row?.preview ? <>
                  <p className="text-xs text-muted-foreground mb-4">下面就是公开后访客看到的样子（同一套渲染和脱敏，昵称已换成群友N）。</p>
                  <WeeklyArticle data={row.preview} />
                </> : <p className="text-sm text-muted-foreground">这份草稿没通过脱敏检查，不能预览，也不能发布。</p>}
              {row && <div className="flex flex-wrap gap-2 mt-5">
                {canPublish(row) && <Button size="sm" disabled={saving} onClick={() => act(row, 'publish')}>{row.state === 'withdrawn' ? '重新发布' : '发布'}</Button>}
                {canWithdraw(row) && <Button size="sm" variant="outline" disabled={saving} onClick={() => act(row, 'withdraw')}>撤回发布</Button>}
              </div>}
            </div>}
          </li>)}</ul>}
      </CardContent>
    </Card>
  </div>
}
