import { ShieldCheck } from 'lucide-react'
import { MCP_PRIVACY_HREF, MCP_PRIVACY_LINK_TEXT, MCP_PRIVACY_NOTES, MCP_PRIVACY_TITLE } from '../../../gateway/lib/mcp-privacy-notes.js'
import { featureOn } from './account'
import { useAccount } from './use-account'

/** `ask` 这样的工具名用反引号写在说明里，显示成代码。 */
const withCode = (text: string) => text.split(/(`[^`]+`)/).map((part, i) => i % 2 ? <code key={i} className="rounded bg-secondary px-1 text-[13px]">{part.slice(1, -1)}</code> : part)

/** 隐私与权限说明 (#1538). The words live in gateway/lib/mcp-privacy-notes.js (the consent page reads the same file);
 * shown wherever the MCP cards are, i.e. when this Worker answers MCP keys or clients. */
export function McpPrivacyNote({ className }: { className: string }) {
  const { me } = useAccount()
  if (!me || !(featureOn(me, 'mcpKeys') || featureOn(me, 'mcpClients'))) return null
  return (
    <section id="mcp-privacy" className={className}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="flex items-center gap-2 text-base font-bold"><ShieldCheck className="size-5" />MCP {MCP_PRIVACY_TITLE}</span>
        <a href={MCP_PRIVACY_HREF} className="text-link text-sm">{MCP_PRIVACY_LINK_TEXT}</a>
      </div>
      <dl className="flex flex-col text-sm">
        {MCP_PRIVACY_NOTES.map(n => (
          <div key={n.key} className="flex flex-col gap-0.5 border-t py-2.5 first:border-t-0 first:pt-0 last:pb-0 sm:flex-row sm:gap-4">
            <dt className="shrink-0 font-bold sm:w-24">{n.label}</dt>
            <dd className="min-w-0 flex-1 text-muted-foreground">{withCode(n.text)}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
