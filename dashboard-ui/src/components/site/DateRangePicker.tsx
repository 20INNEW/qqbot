import { useEffect, useRef, useState } from 'react'
import { CalendarDays, X } from 'lucide-react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { dateOf, dayOf, rangeLabel } from '@/public/date-range'

// 7 day cells (--cell-size is --spacing * 7) plus the calendar's horizontal padding (--spacing * 2 on each side).
// The button keeps the caller's width: the discussion filter is one row in a 440px column (#507).
const CALENDAR_WIDTH = 'calc(var(--spacing)*53)'

type RangeCalendarComponent = typeof import('./RangeCalendar').default

let rangeCalendar: Promise<RangeCalendarComponent> | null = null
function loadRangeCalendar() {
  // The date library stays out of the page bundle. The popover waits for it instead of painting a
  // Suspense skeleton: that placeholder was a different size, so the panel flashed and then jumped (#500).
  rangeCalendar ??= import('./RangeCalendar').then(mod => mod.default).catch(error => {
    rangeCalendar = null
    throw error
  })
  return rangeCalendar
}

const CALENDAR_LABEL = { beijing: '按北京时间自然日', melbourne: '按墨尔本时间自然日' } as const

/** Date range filter with the site's own calendar instead of the browser's date inputs. The picked
 * day is a plain YYYY-MM-DD. Public stats read it as a Beijing day; admin /api/stats reads it as a
 * Melbourne day (src/sessions/daily-stats-read.ts DAY_ZONE), so the admin shell passes melbourne. */
export function DateRangePicker({ from, to, onChange, className = '', labelClassName = '', calendar = 'beijing' }: { from: string; to: string; onChange: (from: string, to: string) => void; className?: string; labelClassName?: string; calendar?: keyof typeof CALENDAR_LABEL }) {
  const selected = { from: dateOf(from), to: dateOf(to) }
  const set = (range?: { from?: Date; to?: Date }) => onChange(range?.from ? dayOf(range.from) : '', range?.to ? dayOf(range.to) : '')
  const wantOpen = useRef(false)
  const [open, setOpen] = useState(false)
  const [Calendar, setCalendar] = useState<RangeCalendarComponent | null>(null)
  useEffect(() => { void loadRangeCalendar() }, [])
  const onOpenChange = (next: boolean) => {
    wantOpen.current = next
    if (!next) { setOpen(false); return }
    void loadRangeCalendar().then(Comp => {
      if (!wantOpen.current) return
      setCalendar(() => Comp)
      setOpen(true)
    }).catch(() => { /* the next open tries again */ })
  }
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button variant="outline" className={cn('h-11 justify-start bg-card max-lg:mr-3', className)} aria-label={`日期范围：${rangeLabel(from, to)}`}>
          <CalendarDays className="size-4" /><span className={cn('truncate', labelClassName)}>{rangeLabel(from, to)}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={16} className="w-max gap-0 p-0" style={{ minWidth: `max(var(--radix-popover-trigger-width, ${CALENDAR_WIDTH}), ${CALENDAR_WIDTH})`, animation: 'none' }}>
        {Calendar && <>
          <Calendar selected={selected} onSelect={set} defaultMonth={selected.from ?? new Date()} disabled={{ after: new Date() }} />
          <div className="flex items-center justify-between gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
            <span>{CALENDAR_LABEL[calendar]}</span>
            {(from || to) && <Button variant="ghost" size="sm" onClick={() => onChange('', '')}><X className="size-3.5" />清除</Button>}
          </div>
        </>}
      </PopoverContent>
    </Popover>
  )
}
