/** A bar or sidebar link. Structural so this stays importable from the node test runner. */
type Destination = { label: string; href: string }

/** One destination in the phone drawer. `children` is the hook for #496: 面经 can grow a
 * list underneath it without a new menu. An empty list is the same as no children. */
export type NavNode = {
  label: string
  href: string
  children?: readonly NavNode[]
}

/** Order of the phone drawer (#494). Names that are not in the current nav are skipped.
 * Anything else (工作台) follows, in the order it was given. */
export const DRAWER_ITEMS = ['原始讨论', '答案', '社区讨论', '话题', '关于', '面经', '周报'] as const

export function drawerNodes(
  primary: readonly Destination[],
  more: readonly Destination[] = [],
  groups: Readonly<Record<string, readonly NavNode[]>> = {},
): NavNode[] {
  const all = [...primary, ...more]
  const seen = new Set<string>()
  const nodes: NavNode[] = []
  const push = (link: Destination) => {
    if (seen.has(link.href)) return
    seen.add(link.href)
    const children = groups[link.label]?.filter(child => child.href !== link.href)
    nodes.push(children?.length ? { label: link.label, href: link.href, children } : { label: link.label, href: link.href })
  }
  for (const label of DRAWER_ITEMS) {
    const link = all.find(item => item.label === label)
    if (link) push(link)
  }
  for (const link of all) push(link)
  return nodes
}
