import { ArrowUpRight } from 'lucide-react'
import { StateView } from '@/components/site/StateView'
import { Mascot } from '@/components/site/Mascot'
import { EntryCard } from '@/components/site/EntryCard'
import { isObject } from '@/api'
import { useResource } from '@/use-resource'
import type { ContributorProfile } from '@/types'
import { entryCard } from './entries'
import { Loaded } from './ui'
import { linkLabel } from './present'
import { LevelBadge } from './LevelBadge'

/** A contributor page (#734): only for someone who turned attribution on; off or unknown is 404.
 * Lists the answers their messages went into. No points, levels or rankings. */
export function ContributorPage({ name }: { name: string }) {
  const res = useResource<ContributorProfile>(name ? `/api/public/contributors?${new URLSearchParams({ name })}` : null, { publicOnly: true, validate: isObject })
  const p = res.data
  return (
    <div className="flex flex-col gap-8">
      <Loaded res={res} skeleton={3} missing={<StateView kind="not-found" title="没有这位贡献者" description="可能是名字写错了，或者本人已经关闭了署名。" action={<a href="/entries" className="text-link">去看知识库</a>} />}>
        {p && <>
          <div className="flex flex-wrap items-center gap-5">
            <Mascot mood="happy" size={88} />
            <div className="flex flex-[1_1_320px] flex-col gap-2">
              <span className="font-mono text-[13px] text-muted-foreground">贡献者</span>
              <h1 className="font-heading text-[40px] leading-tight [overflow-wrap:anywhere]">{p.name}</h1>
              {p.level && <LevelBadge level={p.level} />}
              <span className="text-[15px] text-muted-foreground">
                {p.total ? `TA 的提问和发言被整理进了 ${p.total} 个答案` : '还没有被整理进公开的答案'}
                {p.link && <> · <a href={p.link} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-link">{linkLabel(p.link)}<ArrowUpRight className="ml-0.5 inline size-3" /></a></>}
              </span>
            </div>
          </div>
          {!!p.entries.length && (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-4">
              {p.entries.map(e => <EntryCard key={e.id} entry={entryCard(e)} />)}
            </div>
          )}
          <p className="text-sm leading-relaxed text-muted-foreground">署名由本人在工作台开启，随时可以关闭；关闭后这一页不再存在，答案页恢复显示化名。</p>
        </>}
      </Loaded>
    </div>
  )
}
