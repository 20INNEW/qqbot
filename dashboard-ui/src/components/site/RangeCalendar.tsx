import { zhCN } from 'react-day-picker/locale'
import type { DateRange, Matcher } from 'react-day-picker'
import { Calendar } from '@/components/ui/calendar'

/** The calendar inside DateRangePicker, split out so the date library loads only when a picker opens. */
export default function RangeCalendar({ selected, onSelect, defaultMonth, disabled }: { selected: Partial<DateRange>; onSelect: (range?: DateRange) => void; defaultMonth: Date; disabled: Matcher }) {
  return <Calendar mode="range" locale={zhCN} weekStartsOn={1} selected={selected.from ? { from: selected.from, to: selected.to } : undefined} onSelect={onSelect} defaultMonth={defaultMonth} disabled={disabled} />
}
