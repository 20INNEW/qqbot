import { useContext } from 'react'
import { MCP_ENTRY_TEXT, McpOn } from './mcp-entry'

/** #1188: the entry to the MCP introduction page (/mcp, McpPage) at the bottom of an answer page. The words match
 * mcpEntryHtml in gateway/lib/qa-document.js. Nothing while /mcp is off (McpOn). */
export function McpEntry() {
  if (!useContext(McpOn)) return null
  return (
    <aside className="rounded-[20px] bg-secondary px-6 py-4 text-sm leading-relaxed text-muted-foreground">
      <a href="/mcp" className="hit-area text-link">{MCP_ENTRY_TEXT}</a>
    </aside>
  )
}
