import type { Level } from '@/types'
import { monthsLabel } from './present'

/** #741: a contributor's level and time in the group, next to their name. Absent when they hid it. */
export function LevelBadge({ level, months = true }: { level?: Level; months?: boolean }) {
  if (!level) return null
  const tone = level.rank >= 4 ? 'bg-primary text-primary-foreground' : level.rank === 3 ? 'bg-sky-soft text-foreground' : 'bg-secondary text-muted-foreground'
  return (
    <span className="inline-flex items-center gap-1.5 align-middle whitespace-nowrap" title={`贡献者等级：第 ${level.rank} 级「${level.name}」`}>
      <span className={`rounded-full px-2 py-px text-xs font-bold ${tone}`}>{level.name}</span>
      {months && <span className="text-xs text-muted-foreground">{monthsLabel(level.months)}</span>}
    </span>
  )
}
