import { DropdownMenu as Menu } from 'radix-ui'
import type { NavLink } from '@/site-nav'

/** Links taken out of the main nav (#449). Renders nothing when the list is empty.
 * Opening this menu is not a destination. `onNavigate` runs only when a link inside it is clicked. */
export function MoreNav({ links, active, variant = 'bar', onNavigate }: { links: NavLink[]; active?: string; variant?: 'bar' | 'side'; onNavigate?: (label: string, href?: string) => void }) {
  if (!links.length) return null
  const here = links.some(link => link.label === active)
  const trigger = variant === 'side'
    ? `flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[15px] outline-none ${here ? 'bg-secondary font-bold text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'}`
    : `shrink-0 rounded-[10px] px-3.5 py-2 text-[15px] outline-none max-sm:px-2 max-sm:py-1.5 max-sm:text-[13px] ${here ? 'bg-secondary font-bold text-foreground' : 'text-muted-foreground hover:text-foreground'}`
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger className={trigger}>更多</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="start" side={variant === 'side' ? 'right' : 'bottom'} sideOffset={6} className="z-50 min-w-36 rounded-2xl border bg-popover p-1.5 text-popover-foreground shadow-lg">
          {links.map(link => (
            <Menu.Item key={link.href} asChild>
              <a href={link.href} aria-current={link.label === active ? 'page' : undefined} onClick={() => onNavigate?.(link.label, link.href)} className={`block cursor-pointer rounded-xl px-3.5 py-2.5 text-[15px] text-foreground no-underline outline-none data-highlighted:bg-muted ${link.label === active ? 'font-bold' : ''}`}>{link.label}</a>
            </Menu.Item>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}
