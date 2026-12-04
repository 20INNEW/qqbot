import type { ReactNode } from 'react'
import { STATE_PRESETS, type StateKind } from '@/site-presets'
import { Mascot } from './Mascot'

/** Empty, loading and error states: one Filo expression, what happened, and what to do next. */
export function StateView({ kind, title, description, action }: { kind: StateKind; title?: string; description?: ReactNode; action?: ReactNode }) {
  const preset = STATE_PRESETS[kind]
  return (
    <div role={kind === 'loading' ? 'status' : undefined} className="flex flex-col items-center gap-3 px-4 py-14 text-center">
      <Mascot mood={preset.mood} size={112} />
      <h3 className="font-heading text-xl leading-snug text-foreground">{title ?? preset.title}</h3>
      <p className="max-w-sm text-sm leading-7 text-muted-foreground">{description ?? preset.description}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
