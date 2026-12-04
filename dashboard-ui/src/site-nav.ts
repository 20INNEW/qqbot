// Navigation for the three signed-in states of the shared header (#205 tiers, #222).
export type Viewer = 'visitor' | 'email' | 'member'
export type NavLink = { label: string; href: string }

// Names follow #417: 答案 / 话题 / 面经 / 关于. 夹夹周报 moved to the footer. This is the only visitor
// nav (#900): it does not depend on whether any entry is published.
// 更新 (/updates) is its own item, so signed-in readers get it too (#1048); the footer keeps 更新公告.
const VISITOR: NavLink[] = [
  { label: '答案', href: '/entries' },
  { label: '社区讨论', href: '/community' },
  { label: '话题', href: '/topics' },
  { label: '面经', href: '/interviews' },
  { label: '更新', href: '/updates' },
  { label: '关于', href: '/about' },
]
// Signed-in readers get the workspace first; "about" is for visitors.
const SIGNED_IN: NavLink[] = [{ label: '工作台', href: '/home' }, ...VISITOR.filter(link => link.href !== '/about')]

export function navFor(viewer: Viewer): NavLink[] {
  return viewer === 'visitor' ? VISITOR : SIGNED_IN
}

const FOOTER: NavLink[] = [
  { label: '夹夹周报', href: '/reports' },
  { label: '更新公告', href: '/updates' },
  { label: '点子墙', href: '/ideas' },
  { label: '关于', href: '/about' },
  { label: '隐私说明', href: '/about#privacy' },
  { label: '讨论趋势', href: '/trends' },
]

const MCP: NavLink = { label: '接入 MCP', href: '/mcp' }

/** The public footer. `/admin` is a real route; the link is only for an admin account. 接入 MCP only where /mcp is on
 * (#1188, `mcpEnabled` of /api/public/meta): production has no /mcp before launch. */
export function footerLinks(isAdmin: boolean, mcp = false): NavLink[] {
  const links = mcp ? [...FOOTER.slice(0, 3), MCP, ...FOOTER.slice(3)] : FOOTER
  return isAdmin ? [...links, { label: '管理', href: '/admin' }] : links
}

/** The header button: visitors get 登录. A signed-in reader has none here; 问夹夹 is the AgentToggle
 * next to search (#900). Binding QQ only links the web and QQ, it does not gate the web chat. */
export function headerAction(viewer: Viewer): NavLink | null {
  return viewer === 'visitor' ? { label: '登录', href: '/login' } : null
}
