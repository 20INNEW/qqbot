// #1358, #1437: the one answer to "is this the admin workspace?". The router (App.tsx), the umami
// before-send filter (public/analytics.ts) and the login redirect (public/account.ts) all call this.
// Exact match and case-sensitive: `/administrator`, `/admin2` and `/Admin` stay on the public site.
// Accepts a pathname, a path with query or hash, or an absolute URL.
export function isAdminPath(raw: string): boolean {
  let path = raw
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
    try { path = new URL(path).pathname } catch { return false }
  }
  const cut = path.search(/[?#]/)
  if (cut !== -1) path = path.slice(0, cut)
  return path === '/admin' || path.startsWith('/admin/')
}
