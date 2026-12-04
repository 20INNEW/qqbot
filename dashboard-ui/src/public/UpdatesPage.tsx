import { useEffect } from 'react'
import { Mail } from 'lucide-react'
import { SafeText } from '@/components/site/SafeText'
import { StateView } from '@/components/site/StateView'
import { PageHead } from './ui'
import { ReleaseMailOffer } from './MailSettings'
import { markSeen, newestFirst, releaseAnchor, releaseDate, releaseHeading, type Release } from './updates'

/** 更新公告 (#1002): every release shipped to production, newest first. Opening it marks the newest one
 * as seen, which hides the header hint. The list is bundled at build time (release-notes.ts). */
export function UpdatesPage({ releases }: { releases: readonly Release[] }) {
  const list = newestFirst(releases)
  useEffect(() => { markSeen(releases) }, [releases])
  // A fresh load of /updates#v0-2-2: the sections exist on the first render, so only jump once.
  useEffect(() => { if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView() }, [])
  return (
    <div className="flex flex-col gap-10">
      <PageHead title="更新公告" description="夹夹每一版新增和改动了什么。最新的在最上面。" />
      {/* #1035: the release mail's switch once it is offered here; until then the old note. */}
      <ReleaseMailOffer loginHref={`/login?${new URLSearchParams({ next: '/updates' })}`} fallback={
        <p className="flex max-w-3xl items-start gap-2.5 rounded-2xl bg-sky-soft px-4 py-3 text-[15px] leading-7 text-muted-foreground">
          <Mail className="mt-1.5 size-4 shrink-0" />
          <span>邮件订阅还在做，做好之后会放在这里。在那之前，群里每次发版也会发一条更新提醒。</span>
        </p>
      } />
      {list.length ? (
        <ol className="flex max-w-3xl flex-col">
          {list.map((release, i) => {
            const { version, title } = releaseHeading(release)
            return (
              <li key={version} id={releaseAnchor(version)} className={`flex scroll-mt-6 flex-col gap-4 py-9 ${i ? 'border-t' : 'pt-2'}`}>
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    {title && <span className="rounded-full bg-secondary px-2.5 py-0.5 font-mono text-[13px] font-bold">{version}</span>}
                    {i === 0 && <span className="rounded-full bg-primary px-2.5 py-0.5 text-xs font-bold text-primary-foreground">最新</span>}
                    {release.date && <time dateTime={release.date} className="text-sm text-muted-foreground">{releaseDate(release.date)}</time>}
                  </div>
                  <h2 className="font-heading text-[28px] leading-snug">{title || version}</h2>
                </div>
                <div className="prose-roomy prose-release"><SafeText text={release.body} /></div>
              </li>
            )
          })}
        </ol>
      ) : <StateView kind="no-results" title="还没有更新公告" description="下一次发版之后会出现在这里。" />}
    </div>
  )
}
