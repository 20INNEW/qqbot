import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { COPY_RESET_MS, writeClipboard, type CopyState } from './copy'

/** Copies and keeps the result on the button for a moment; a failure also explains what to do. */
export function useCopy(failHint: string) {
  const [state, setState] = useState<CopyState>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = useCallback(async (text: string) => {
    const ok = await writeClipboard(text)
    if (!ok) toast.error(failHint)
    setState(ok ? 'copied' : 'failed')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setState('idle'), COPY_RESET_MS)
    return ok
  }, [failHint])
  return { state, copy }
}
