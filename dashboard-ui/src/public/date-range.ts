// The picker works in calendar days; the API takes "YYYY-MM-DD" days counted in Beijing time
// (dashboard.reportTimeZone). A picked day is a plain local calendar day, so no zone math here.
const pad = (n: number) => String(n).padStart(2, '0')
export const dayOf = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
export function dateOf(day: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : undefined
}

/** Button text for a range: "09-01 – 09-30", "09-01 以后", "全部日期". */
export function rangeLabel(from: string, to: string) {
  if (!from && !to) return '全部日期'
  if (from && to) return from === to ? from.slice(5) : `${from.slice(5)} – ${to.slice(5)}`
  return from ? `${from.slice(5)} 以后` : `${to.slice(5)} 以前`
}
