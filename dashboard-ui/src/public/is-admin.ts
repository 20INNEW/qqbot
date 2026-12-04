/** Whether this viewer is an admin for usage events (#454).
 * Anything other than `true` is false: the server leaves it unset until `ADMIN_EMAILS` matches.
 * #456 imports this after rebasing instead of deciding again. */
export function isAdminFlag(value: unknown): boolean {
  return value === true
}

// One bit for every usage event. 问夹夹入口 and 回答反馈 read `agent.isAdmin`; 提问,
// 问夹夹回答成功, 滚动深度 and 页面停留 read this same value, and only after the account
// request has settled. Emitting earlier recorded the default false, which then looked
// like a missing field next to a later event that had `true`.
let admin = false
let ready = true
const waiters = new Set<() => void>()

/** `isReady` is false while `/api/auth/me` is still loading. */
export function setUsageAdmin(value: unknown, isReady: boolean) {
  admin = isAdminFlag(value)
  ready = isReady
  if (!ready || waiters.size === 0) return
  const pending = [...waiters]
  waiters.clear()
  queueMicrotask(() => { for (const waiter of pending) waiter() })
}

/** The admin bit 入口 and 反馈 already use. Always a boolean. */
export function usageAdmin(): boolean {
  return admin
}

export function usageAdminReady(): boolean {
  return ready
}

export function whenUsageAdminReady(): Promise<void> {
  if (ready) return Promise.resolve()
  return new Promise(resolve => { waiters.add(resolve) })
}
