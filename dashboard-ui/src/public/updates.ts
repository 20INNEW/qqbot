// 更新公告（#1002）。版本列表在构建时从 release-notes/ 和 release-history/ 打包进来（release-notes.ts），
// 这里只放浏览器和构建都要用的规则：版本排序、标题、「有新版本」提示什么时候出现。

export type Release = { version: string; name: string; date?: string; body: string }

const VERSION = /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

/** semver 2.0.0 precedence for `v<major>.<minor>.<patch>[-pre]`: negative when a is older. */
export function compareVersions(a: string, b: string): number {
  const x = VERSION.exec(a), y = VERSION.exec(b)
  if (!x || !y) throw new Error(`不是版本号：${!x ? a : b}`)
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i])
    if (d) return d
  }
  if (!x[4] || !y[4]) return x[4] ? -1 : y[4] ? 1 : 0
  const p = x[4].split('.'), q = y[4].split('.')
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined) return -1
    if (q[i] === undefined) return 1
    const pn = /^\d+$/.test(p[i]), qn = /^\d+$/.test(q[i])
    if (pn && qn) { const d = Number(p[i]) - Number(q[i]); if (d) return d; continue }
    if (pn !== qn) return pn ? -1 : 1
    if (p[i] !== q[i]) return p[i] < q[i] ? -1 : 1
  }
  return 0
}

export const isVersion = (value: unknown): value is string => typeof value === 'string' && VERSION.test(value)

/** Newest first. */
export const newestFirst = (releases: readonly Release[]): Release[] => [...releases].sort((a, b) => compareVersions(b.version, a.version))

/** The heading of one release: its name, which already starts with the version when the file wrote one. */
export function releaseHeading(release: Release): { version: string; title: string } {
  const rest = release.name.startsWith(release.version) ? release.name.slice(release.version.length).replace(/^\s*[·:：-]\s*/, '').trim() : release.name.trim()
  return { version: release.version, title: rest }
}

/** `v0.2.4` → `v0-2-4`, an id an address can jump to. */
export const releaseAnchor = (version: string) => version.replace(/[^0-9A-Za-z-]/g, '-')

/** 2026-10-21 → 2026 年 10 月 21 日. */
export function releaseDate(date: string | undefined): string {
  const m = date ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null
  return m ? `${m[1]} 年 ${Number(m[2])} 月 ${Number(m[3])} 日` : ''
}

export const SEEN_KEY = 'qqbot.updates.seen'
/** A visitor who never opened /updates sees the hint only while the newest release is this fresh. */
export const FRESH_DAYS = 14
const DAY = 86_400_000

/**
 * The release to point at, or null. Shown when the newest release is newer than the one this
 * browser last saw on /updates. A browser that never saw any is told only about a release from the
 * last FRESH_DAYS days (Beijing date), so a new visitor is not told about an old one.
 */
export function unseenRelease(releases: readonly Release[], seen: string | null, now: number): Release | null {
  const latest = newestFirst(releases)[0]
  if (!latest) return null
  if (isVersion(seen)) return compareVersions(latest.version, seen) > 0 ? latest : null
  if (!latest.date) return null
  const released = Date.parse(`${latest.date}T00:00:00+08:00`)
  return Number.isFinite(released) && now - released < FRESH_DAYS * DAY && now >= released ? latest : null
}

type Store = Pick<Storage, 'getItem' | 'setItem'>
const storage = (): Store | null => { try { return globalThis.localStorage ?? null } catch { return null } }

/** The version this browser last saw, or null; storage that throws (private mode) reads as nothing. */
export function readSeen(store: Store | null = storage()): string | null {
  try { return store?.getItem(SEEN_KEY) ?? null } catch { return null }
}

/** Remember the newest release as seen. Never moves backwards; a failing store is ignored. */
export function markSeen(releases: readonly Release[], store: Store | null = storage()): void {
  const latest = newestFirst(releases)[0]
  if (!latest || !store) return
  try {
    const seen = store.getItem(SEEN_KEY)
    if (isVersion(seen) && compareVersions(seen, latest.version) >= 0) return
    store.setItem(SEEN_KEY, latest.version)
  } catch { /* private mode: the hint just shows again next time */ }
}
