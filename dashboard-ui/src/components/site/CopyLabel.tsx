import { Check, Copy } from 'lucide-react'
import { copyLabel, type CopyState } from '@/lib/copy'

/** Icon and label inside a copy button (#349), announced when they change. */
export function CopyLabel({ state, idle, iconClassName = 'size-4' }: { state: CopyState; idle: string; iconClassName?: string }) {
  return <>{state === 'copied' ? <Check className={`${iconClassName} text-primary transition-[opacity,scale,filter] duration-200 ease-out starting:scale-80 starting:opacity-0 starting:blur-[2px]`} /> : <Copy className={iconClassName} />}<span aria-live="polite">{copyLabel(state, idle)}</span></>
}
