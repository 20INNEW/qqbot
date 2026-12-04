/** Melbourne civil time for the admin 数据 page (#1091). The same zone as the nightly
 * report and the daily stats. A calendar day is the Melbourne date, including the
 * two days a year the offset changes. */

export const MELBOURNE_ZONE = 'Australia/Melbourne'

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: MELBOURNE_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
})
const clockFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: MELBOURNE_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

export function melbourneDay(instant: Date): string {
  return dayFormat.format(instant)
}

export function melbourneClock(instant: Date): string {
  return clockFormat.format(instant)
}

/** `YYYY-MM-DD HH:mm` in Melbourne, no zone suffix. The offset is separate so a
 * repeated wall time on the autumn changeover stays distinguishable. */
export function formatMelbourne(instant: Date): string {
  return `${melbourneDay(instant)} ${melbourneClock(instant)}`
}

/** Minutes east of UTC. Melbourne is +600 or +660. */
export function melbourneOffsetMinutes(instant: Date): number {
  const name = new Intl.DateTimeFormat('en-US', {
    timeZone: MELBOURNE_ZONE, timeZoneName: 'shortOffset', hour: '2-digit',
  }).formatToParts(instant).find(part => part.type === 'timeZoneName')?.value ?? ''
  const match = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(name)
  if (!match) throw new Error(`missing Melbourne offset for ${instant.toISOString()}`)
  const sign = match[1] === '-' ? -1 : 1
  return sign * (Number(match[2]) * 60 + Number(match[3] ?? 0))
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

export function isDay(value: string): boolean {
  const match = DAY.exec(value)
  if (!match) return false
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3])
  const utc = new Date(Date.UTC(year, month - 1, day))
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day
}

export function addCalendarDays(day: string, delta: number): string {
  const match = DAY.exec(day)
  if (!match || !isDay(day)) throw new Error('bad day')
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + delta)).toISOString().slice(0, 10)
}

export type RangeKey = 'today' | '7' | '30' | '90'

/** Inclusive Melbourne dates. `7` is today and the six days before it. */
export function presetRange(key: RangeKey, now: Date): { from: string; to: string } {
  const to = melbourneDay(now)
  const span = key === 'today' ? 1 : Number(key)
  return { from: addCalendarDays(to, 1 - span), to }
}
