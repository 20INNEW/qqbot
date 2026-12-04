import { lazy, Suspense } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { isStatsShape } from '@/api'
import { useResource } from '@/use-resource'
import type { Stats } from '@/types'
import { Loaded, PageHead } from './ui'

const TrendChart = lazy(() => import('../TrendChart'))

export function TrendsPage() {
  const res = useResource<Stats>('/api/public/stats', { publicOnly: true, validate: isStatsShape })
  const s = res.data
  return (
    <div className="flex flex-col gap-8">
      <PageHead title="讨论趋势" description="只统计已经公开的记录，不代表群聊的全部。按北京时间自然日聚合。" />
      <Loaded res={res} skeleton={2}>
        {s && <>
          <section className="grid border-y border-t-[1.5px] border-t-foreground" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))' }}>
            {([['群友提问与讨论', s.totalUser], ['夹夹的回答', s.totalBot], ['参与过的群友', s.activeSpeakers]] as const).map(([label, value]) => (
              <div key={label} className="flex flex-col gap-2 py-6"><span className="text-sm text-muted-foreground">{label}</span><span className="font-heading text-[40px] tabular-nums">{value.toLocaleString()}</span></div>
            ))}
          </section>
          <section className="rounded-[22px] border bg-card p-6">
            <h2 className="font-heading text-2xl">讨论活跃度</h2>
            <Suspense fallback={<Skeleton className="mt-8 h-75" />}><TrendChart stats={s} large /></Suspense>
            <div className="mt-4 flex justify-center gap-5 text-xs text-muted-foreground"><span><i className="mr-2 inline-block size-2 rounded-full bg-[var(--chart-1)]" />群友消息</span><span><i className="mr-2 inline-block size-2 rounded-full bg-[var(--chart-2)]" />夹夹的回答</span></div>
          </section>
        </>}
      </Loaded>
    </div>
  )
}
