/** `/login?next=<current page>`. The login page already follows that same-site path. The header's 登录 uses it; the
 * home page no longer has its own login banner (#475, removed in PR #1472). */
export function loginHrefFor(pathname: string, search: string): string {
  return `/login?${new URLSearchParams({ next: pathname + search })}`
}
