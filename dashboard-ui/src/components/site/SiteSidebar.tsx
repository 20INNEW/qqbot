import type { ReactNode } from 'react'
import { BookOpen, Briefcase, ChartLine, Info, Library, Megaphone, MessagesSquare, Newspaper, Sparkles, type LucideIcon } from 'lucide-react'
import type { NavLink } from '@/site-nav'
import { navClickEvent, report } from '@/public/analytics'
import { topicListViewForHref } from '@/public/topic-analytics'
import { usageAdmin } from '@/public/is-admin'
import { Mascot } from './Mascot'
import { MoreNav } from './MoreNav'

const ICONS: Record<string, LucideIcon> = {
  '/entries': Library, '/discussions': MessagesSquare, '/knowledge': BookOpen,
  '/interviews': Briefcase, '/reports': Newspaper, '/about': Info, '/trends': ChartLine, '/updates': Megaphone,
}

/** Sidebar alternative to SiteHeader, for comparing the two layouts (see layout-pref.ts). Shown on
 * wide screens only; narrow screens always use the top bar. */
export function SiteSidebar({ links, active, search, footer, more = [] }: { links: NavLink[]; active?: string; search?: ReactNode; footer?: ReactNode; more?: NavLink[] }) {
  return (
    <aside className="sticky top-0 hidden h-svh w-64 shrink-0 flex-col gap-6 border-r bg-background px-4 py-6 lg:flex">
      <a href="/" className="flex items-center gap-3 px-2 text-foreground no-underline">
        <Mascot mood="calm" size={40} />
        <span className="flex flex-col">
          <span className="font-heading text-lg leading-tight">夹夹</span>
          <span className="text-xs text-muted-foreground">Agent 工程踩坑问答</span>
        </span>
      </a>
      {search}
      <nav aria-label="主导航" className="flex flex-col gap-1">
        {links.map(link => {
          const Icon = ICONS[link.href] ?? Sparkles, on = link.label === active
          return (
            <a key={link.href} href={link.href} aria-current={on ? 'page' : undefined} onClick={() => { report(navClickEvent(link.label, 'sidebar', usageAdmin())); report(topicListViewForHref(link.href, 'desktop', usageAdmin())) }}
              className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-[15px] no-underline ${on ? 'bg-secondary font-bold text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'}`}>
              <Icon className="size-[18px]" />{link.label}
            </a>
          )
        })}
        <MoreNav links={more} active={active} variant="side" onNavigate={(label, href = '') => { report(navClickEvent(label, 'sidebar', usageAdmin())); report(topicListViewForHref(href, 'desktop', usageAdmin())) }} />
      </nav>
      <div className="mt-auto flex items-center justify-between gap-2 border-t px-2 pt-4 text-xs text-muted-foreground">{footer}</div>
    </aside>
  )
}
