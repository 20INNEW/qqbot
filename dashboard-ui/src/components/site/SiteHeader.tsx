import type { ReactNode } from 'react'
import { Search } from 'lucide-react'
import { headerAction, navFor, type NavLink, type Viewer } from '@/site-nav'
import { navClickEvent, report } from '@/public/analytics'
import { topicListViewForHref } from '@/public/topic-analytics'
import { usageAdmin } from '@/public/is-admin'
import { LoginCtaLink } from '@/public/LoginCtaLink'
import { drawerNodes } from '@/public/nav-nodes'
import { Mascot } from './Mascot'
import { MoreNav } from './MoreNav'
import { NavDrawer } from './NavDrawer'

export type HeaderUser = { name: string; initial: string; note: string }

/** Shared top bar for the three viewer tiers (visitor, email-only, bound member). Until the account
 * and entry APIs exist (#212, #218) the public site passes its own `links`, hides the account
 * action and supplies extra controls such as the theme menu. */
export function SiteHeader({ viewer, active, user, links, more = [], showAction = true, actionHref, searchHref = '/search', extra, drawerFooter }: {
  viewer: Viewer; active?: string; user?: HeaderUser; links?: NavLink[]; more?: NavLink[]; showAction?: boolean; actionHref?: string; searchHref?: string | null; extra?: ReactNode; drawerFooter?: ReactNode
}) {
  const action = headerAction(viewer)
  const bar = links ?? navFor(viewer)
  const go = (label: string, href = '') => {
    report(navClickEvent(label, 'sidebar', usageAdmin()))
    report(topicListViewForHref(href, 'desktop', usageAdmin()))
  }
  const actionClass = 'press flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-[15px] font-bold text-primary-foreground no-underline max-sm:h-9 max-sm:px-3 max-sm:text-sm'
  return (
    <header className="border-b bg-background">
      {/* Query this frame, not the header. The frame stops at 1240px; the header grows to the
          viewport once 问夹夹 undocks, and that wider query turned the account name on until
          flex-wrap dropped the tools onto a second row (#441). */}
      {/* Below sm the links move into a drawer. One scrolling row clipped 「精华」 and pushed
          search off the screen (#494). sm and up, including 1280 and 1440 with 「话题」, stay one row.
          When 问夹夹 is docked the frame is under 1080px, so the tagline yields that row. */}
      <div className="@container page-frame flex min-h-19 flex-wrap items-center gap-x-4 gap-y-3 py-3 max-sm:min-h-14 max-sm:flex-nowrap max-sm:gap-x-1.5 max-sm:py-2">
        <a href={viewer === 'visitor' ? '/' : '/home'} className="flex shrink-0 items-center gap-3 text-foreground no-underline max-sm:gap-2">
          <Mascot mood="calm" size={44} className="max-sm:h-8 max-sm:w-8" />
          <span className="flex flex-col">
            <span className="font-heading text-xl leading-tight whitespace-nowrap max-sm:text-sm">夹夹</span>
            <span className="text-xs text-muted-foreground max-sm:hidden @max-[1080px]:hidden">Agent 工程踩坑问答</span>
          </span>
        </a>
        <nav aria-label="主导航" className="flex min-w-0 flex-wrap gap-1 max-sm:hidden">
          {bar.map(link => <a key={link.href} href={link.href} aria-current={link.label === active ? 'page' : undefined} onClick={() => go(link.label, link.href)} className={`shrink-0 rounded-[10px] px-2 py-2 text-[15px] no-underline ${link.label === active ? 'bg-secondary font-bold text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>{link.label}</a>)}
          <MoreNav links={more} active={active} onNavigate={go} />
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-2.5 max-sm:gap-1.5">
          {searchHref && <a href={searchHref} aria-label="搜索" className="press flex size-11 items-center justify-center rounded-xl border bg-card text-foreground max-sm:size-9"><Search className="size-[18px]" /></a>}
          {extra}
          {showAction && action && <LoginCtaLink source="header" href={actionHref ?? action.href} className={actionClass}>{action.label}</LoginCtaLink>}
          {viewer !== 'visitor' && user && (
            <a href="/account" aria-label={`账号设置：${user.name}`} title={`${user.name} · ${user.note}`} className="flex h-11 items-center rounded-full border bg-card p-1 text-foreground no-underline max-sm:h-9 max-sm:p-0.5">
              <span className="flex size-[34px] items-center justify-center rounded-full bg-secondary text-sm font-bold max-sm:size-7">{user.initial}</span>
            </a>
          )}
          <NavDrawer nodes={drawerNodes(bar, more)} active={active} footer={drawerFooter} />
        </div>
      </div>
    </header>
  )
}
