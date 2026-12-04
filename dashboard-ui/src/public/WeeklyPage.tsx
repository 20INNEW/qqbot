import { useEffect } from 'react'
import { StateView } from '@/components/site/StateView'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import type { PageData, WeeklyPicks, WeeklyPicksRow } from '@/types'
import { contentTitle, weeklyHref } from './route'
import { Loaded, PageHead } from './ui'
import { WeeklyArticle } from './WeeklyArticle'
import { WEEKLY_EMPTY_LIST, isWeekDay, weeklyRange } from './weekly'

const opts = { publicOnly: true, validate: hasItems }

/** 每周精选 (#1208): the list of weeks at /weekly, one week at /weekly/<Monday>. Public picks only; text is already de-identified. */
export function WeeklyPage({ week }: { week: string }) {
  return week ? <WeeklyDetail week={week} /> : <WeeklyList />
}

function WeeklyList() {
  const res = useResource<PageData<WeeklyPicksRow>>('/api/public/weekly-picks', opts)
  const rows = (res.data?.items ?? []).filter(row => isWeekDay(row.week))
  useEffect(() => { document.title = '每周精选 · 夹夹' }, [])
  return (
    <div className="flex flex-col gap-8">
      <PageHead title="每周精选" description="每周从已公开的问答里挑出值得看的几条，每条都能回到原文。" />
      <Loaded res={res}>
        {rows.length ? (
          <ol className="flex max-w-3xl flex-col">
            {rows.map(row => (
              <li key={row.week} className="border-t py-5 first:border-t-0 first:pt-0">
                <a href={weeklyHref(row.week)} className="flex flex-col gap-1.5 text-foreground no-underline">
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1"><time dateTime={row.week} className="font-mono text-sm text-muted-foreground">{weeklyRange(row.week, row.weekEnd)}</time><span className="text-sm text-muted-foreground">{row.count} 条</span></span>
                  <span className="font-heading text-2xl leading-snug">{row.title}</span>
                  {row.intro && <span className="text-base leading-7 text-muted-foreground">{row.intro}</span>}
                </a>
              </li>
            ))}
          </ol>
        ) : <StateView kind="no-results" title={WEEKLY_EMPTY_LIST} description="生成并公开之后会出现在这里。" />}
      </Loaded>
    </div>
  )
}

function WeeklyDetail({ week }: { week: string }) {
  const valid = isWeekDay(week)
  const res = useResource<PageData<WeeklyPicks>>(valid ? `/api/public/weekly-picks?${new URLSearchParams({ week })}` : null, opts)
  const data = res.data?.items[0]
  useEffect(() => { document.title = data?.title ? contentTitle(data.title) : '每周精选 · 夹夹' }, [data?.title])
  const missing = <StateView kind="not-found" action={<a href={weeklyHref()} className="text-link">看全部每周精选</a>} />
  // 不存在的日期不请求接口，直接是「找不到」，不会落到「暂时连不上」。
  if (!valid) return <div className="flex flex-col gap-8">{missing}</div>
  return (
    <div className="flex flex-col gap-8">
      <Loaded res={res} missing={missing}>
        {data ? (
          <WeeklyArticle data={data} />
        ) : missing}
      </Loaded>
    </div>
  )
}
