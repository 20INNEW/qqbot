// Top bar or sidebar navigation, chosen by the visitor so the two can be compared (#205 review).
// Kept per browser; the top bar is the default.
import { useSyncExternalStore } from 'react'

export type NavLayout = 'top' | 'side'
const KEY = 'qqbot.navLayout'
const listeners = new Set<() => void>()
const read = (): NavLayout => { try { return localStorage.getItem(KEY) === 'side' ? 'side' : 'top' } catch { return 'top' } }
export function setNavLayout(layout: NavLayout) {
  try { localStorage.setItem(KEY, layout) } catch { /* storage blocked: applies to this page only */ }
  current = layout
  for (const listener of listeners) listener()
}
let current: NavLayout | undefined
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export const useNavLayout = () => useSyncExternalStore(subscribe, () => current ??= read())
