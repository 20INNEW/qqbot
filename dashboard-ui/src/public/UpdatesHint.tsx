import { useState } from 'react'
import { Megaphone } from 'lucide-react'
import { readSeen, releaseAnchor, unseenRelease, type Release } from './updates'

/** A small 「有新版本」 link in the header (#1002). Shown when the newest release is newer than the one
 * this browser last saw on /updates; gone on /updates itself and after it (UpdatesPage marks it seen).
 * The stored version is read on every render, and the site re-renders on every in-app navigation. */
export function UpdatesHint({ releases, onUpdatesPage, wide = false, now }: {
  releases: readonly Release[]; onUpdatesPage: boolean; wide?: boolean; now?: number
}) {
  // The 14-day window is judged once per page load; `now` is for tests.
  const [loaded] = useState(() => Date.now())
  const release = onUpdatesPage ? null : unseenRelease(releases, readSeen(), now ?? loaded)
  if (!release) return null
  return (
    <a href={`/updates#${releaseAnchor(release.version)}`} data-updates-hint={release.version} aria-label={`有新版本 ${release.version}，查看更新公告`}
      className={`flex h-11 shrink-0 items-center gap-2 rounded-xl border bg-card text-sm text-muted-foreground no-underline hover:border-foreground/30 hover:text-foreground max-sm:h-9 ${wide ? 'w-full px-3.5' : 'px-3 max-sm:w-9 max-sm:justify-center max-sm:px-0'}`}>
      <span className="relative flex">
        <Megaphone className="size-4" />
        <span aria-hidden className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-primary" />
      </span>
      <span className={wide ? '' : 'max-sm:hidden'}>新版本 {release.version}</span>
    </a>
  )
}
