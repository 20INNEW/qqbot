import { useState, type ReactNode } from 'react'
import { ChevronDown, Menu, X } from 'lucide-react'
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { navClickEvent, report } from '@/public/analytics'
import { topicListViewForHref } from '@/public/topic-analytics'
import { usageAdmin } from '@/public/is-admin'
import type { NavNode } from '@/public/nav-nodes'

/** Phone navigation (#494). The trigger is hidden from sm up; the desktop bar and sidebar stay.
 * Opening, closing, and expanding a group do not report. Only a destination link does. */
export function NavDrawer({ nodes, active, footer }: { nodes: NavNode[]; active?: string; footer?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const choose = (label: string, href = '') => {
    report(navClickEvent(label, 'drawer', usageAdmin()))
    report(topicListViewForHref(href, 'mobile', usageAdmin()))
    setOpen(false)
  }
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger aria-label="打开菜单" className="flex size-9 items-center justify-center rounded-xl border bg-card text-foreground sm:hidden">
        <Menu className="size-[18px]" />
      </SheetTrigger>
      <SheetContent side="left" showCloseButton={false} className="w-[min(20rem,calc(100vw-2.5rem))] gap-0 p-0">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <SheetTitle className="font-heading text-lg">导航</SheetTitle>
          <SheetClose aria-label="关闭菜单" className="flex size-9 items-center justify-center rounded-xl text-foreground">
            <X className="size-[18px]" />
          </SheetClose>
        </div>
        <SheetDescription className="sr-only">答案、话题、面经和关于</SheetDescription>
        <nav aria-label="菜单" className="flex flex-col gap-1 overflow-y-auto p-3">
          {nodes.map(node => <DrawerBranch key={node.href} node={node} active={active} onChoose={choose} />)}
        </nav>
        {footer && <div className="mt-auto border-t p-4">{footer}</div>}
      </SheetContent>
    </Sheet>
  )
}

function DrawerBranch({ node, active, onChoose }: { node: NavNode; active?: string; onChoose: (label: string, href?: string) => void }) {
  const [expanded, setExpanded] = useState(false)
  const here = node.label === active
  const linkClass = `flex min-h-11 min-w-0 flex-1 items-center rounded-xl px-3 text-base no-underline ${here ? 'bg-secondary font-bold text-foreground' : 'text-foreground hover:bg-muted/60'}`
  const link = <a href={node.href} aria-current={here ? 'page' : undefined} className={linkClass} onClick={() => onChoose(node.label, node.href)}>{node.label}</a>
  if (!node.children?.length) return link
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        {link}
        <button type="button" aria-expanded={expanded} aria-label={`${expanded ? '收起' : '展开'}${node.label}`}
          className="flex size-11 shrink-0 items-center justify-center rounded-xl text-foreground hover:bg-muted/60"
          onClick={() => setExpanded(value => !value)}>
          <ChevronDown className={`size-4 transition-transform duration-200 ease-out ${expanded ? 'rotate-180' : ''}`} />
        </button>
      </div>
      {expanded && <div className="flex flex-col gap-1 pl-3">{node.children.map(child => <DrawerBranch key={child.href} node={child} active={active} onChoose={onChoose} />)}</div>}
    </div>
  )
}
