import { useEffect } from 'react'
import { ArrowRight } from 'lucide-react'
import { toast } from 'sonner'
import { isObject } from '@/api'
import { useResource } from '@/use-resource'
import type { AttributionSetting, WorkspaceLevel } from '@/types'

/** One workspace line for attribution and level (#823). The settings and the score breakdown are on
 * /account#contributor. Nothing shows when the account can neither sign nor has a level, as for an
 * email account. The level-up toast stays here: the workspace is where a returning member lands. */
export function ContributorSummary() {
  const attribution = useResource<AttributionSetting>('/api/workspace/attribution', { validate: isObject })
  const level = useResource<WorkspaceLevel>('/api/workspace/level', { validate: isObject })
  const upName = level.data?.levelUp?.name
  useEffect(() => { if (upName) toast.success(`升级了：你现在是「${upName}」`) }, [upName])
  const a = attribution.data, l = level.data?.level
  const signs = !!a && (a.canEnable || a.attribution?.enabled === true)
  if (!signs && !l) return null
  const parts = [
    signs && `署名：${a?.attribution?.enabled ? `已开启（${a.attribution.name}）` : '未开启'}`,
    l && `等级：第 ${l.rank} 级「${l.name}」${level.data?.hidden ? '（公开页面不显示）' : ''}`,
  ].filter(Boolean)
  return (
    <p aria-label="署名和等级" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border bg-card px-5 py-3.5 text-[15px]">
      <span className="text-muted-foreground">{parts.join(' · ')}</span>
      <a href="/account#contributor" className="ml-auto flex min-h-11 items-center gap-1 font-bold text-link">去设置<ArrowRight className="size-3.5" /></a>
    </p>
  )
}
