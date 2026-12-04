import { Check, ChevronDown } from 'lucide-react'
import { DropdownMenu as Menu } from 'radix-ui'

/** A single-choice dropdown with a fixed width, so picking a longer option never reflows the
 * toolbar. It is a non-modal menu: opening it neither locks scrolling nor shifts the page. '' is
 * "all". */
export function ChoiceSelect({ label, value, onChange, options, allLabel, width = 'w-48', height = 'h-10', trigger = 'rounded-xl border bg-card hover:border-foreground/30 data-[state=open]:border-foreground/40', align = 'end' }: {
  label: string; value: string; onChange: (value: string) => void; options: { value: string; label: string }[]; allLabel?: string
  width?: string; height?: string; trigger?: string; align?: 'start' | 'end'
}) {
  const all = allLabel === undefined ? options : [{ value: '', label: allLabel }, ...options]
  const current = all.find(o => o.value === value) ?? all[0]
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger aria-label={`${label}：${current.label}`} className={`flex ${height} ${width} shrink-0 items-center justify-between gap-2 px-3.5 text-sm text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${trigger}`}>
        <span className="truncate">{current.label}</span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align={align} sideOffset={6} className="z-50 max-h-80 min-w-(--radix-dropdown-menu-trigger-width) overflow-y-auto rounded-2xl border bg-popover p-1.5 text-popover-foreground shadow-lg origin-(--radix-dropdown-menu-content-transform-origin) duration-150 ease-out data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:duration-100">
          <Menu.RadioGroup value={value} onValueChange={onChange}>
            {all.map(o => (
              <Menu.RadioItem key={o.value} value={o.value} className="flex cursor-pointer items-center justify-between gap-6 rounded-xl px-3.5 py-2.5 text-sm outline-none select-none data-highlighted:bg-muted data-[state=checked]:font-bold">
                <span className="truncate">{o.label}</span>
                <Menu.ItemIndicator><Check className="size-4 text-primary" /></Menu.ItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}
