import { createContext } from 'react'

/** #1188: the words of the entry to the /mcp introduction page. The same words as mcpEntryHtml in gateway/lib/qa-document.js. */
export const MCP_ENTRY_TEXT = '想在 Claude Code、Cursor 里直接问夹夹？接入夹夹 MCP'

/** Whether /mcp is on here (`mcpEnabled` of /api/public/meta). Off, or not known yet, the links to it are hidden:
 * production has no /mcp before launch, and a link to a 404 is worse than none. */
export const McpOn = createContext(false)
export const mcpOnFrom = (meta: { mcpEnabled?: unknown } | undefined) => meta?.mcpEnabled === true

/** What the /mcp route shows: the page where meta says MCP is on, the 404 page where it says off (or could not be read),
 * and `pending` until meta answers, so a fresh load never flashes the 404 page. */
export function mcpPageView(meta: { data?: { mcpEnabled?: unknown }; error?: unknown }): 'pending' | 'page' | 'notfound' {
  if (meta.data) return mcpOnFrom(meta.data) ? 'page' : 'notfound'
  return meta.error ? 'notfound' : 'pending'
}
