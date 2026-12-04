import { StateView } from '@/components/site/StateView'
import type { WeeklyPicks } from '@/types'
import { weeklyHref } from './route'
import { WEEKLY_EMPTY_WEEK, weeklyRange, weeklySource } from './weekly'

/** One week as visitors see it at /weekly/<Monday> (#1208). The admin preview (#1208 release confirmation) renders this same component from the same view. */
export function WeeklyArticle({ data }: { data: WeeklyPicks }) {
  return (
    <article className="flex max-w-3xl flex-col gap-6">
      <header className="flex flex-col gap-3">
        <a href={weeklyHref()} className="text-[15px] text-link">每周精选</a>
        <h1 className="font-heading text-[40px] leading-tight max-sm:text-[30px]">{data.title}</h1>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <time dateTime={data.week} className="font-mono">{weeklyRange(data.week, data.weekEnd)}</time>
          {data.generatedAt && <span>生成于 <time dateTime={data.generatedAt}>{data.generatedAt}</time></span>}
        </p>
        {data.intro && <p className="text-[17px] leading-relaxed">{data.intro}</p>}
      </header>
      {data.items.length ? (
        <ol className="flex flex-col">
          {data.items.map((item, i) => {
            const href = weeklySource(item.path)
            return (
              <li key={item.path} className="flex flex-col gap-1.5 border-t py-5">
                <h2 className="font-heading text-2xl leading-snug"><span className="mr-2 font-mono text-base text-muted-foreground">{i + 1}.</span>{href ? <a href={href} className="text-foreground">{item.title}</a> : item.title}</h2>
                {item.summary && <p className="text-base leading-7 text-muted-foreground">{item.summary}</p>}
                <p className="flex flex-wrap items-center gap-x-4 text-sm text-muted-foreground">
                  {item.date && <time dateTime={item.date}>{item.date}</time>}
                  {href && <a href={href} className="text-link">看原文 →</a>}
                </p>
              </li>
            )
          })}
        </ol>
      ) : <StateView kind="no-results" title={WEEKLY_EMPTY_WEEK} description="下一周会有新的精选。" />}
    </article>
  )
}
