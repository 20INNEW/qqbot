import { useEffect, useState } from 'react'
import { Award } from 'lucide-react'
import { toast } from 'sonner'
import { api, isObject } from '@/api'
import { useResource } from '@/use-resource'
import type { WorkspaceLevel } from '@/types'
import { monthsLabel } from './present'

/** /account card for contributor levels (#741, moved from the workspace in #823): my level, how the score adds up, what the next level needs,
 * and the switch that hides the badge on public pages. A level-up is congratulated once (the server marks it). */
export function LevelCard() {
  const res = useResource<WorkspaceLevel>('/api/workspace/level', { validate: isObject })
  const [hidden, setHidden] = useState<boolean | null>(null), [busy, setBusy] = useState(false)
  const data = res.data
  const up = data?.levelUp, upName = up?.name
  useEffect(() => { if (upName) toast.success(`升级了：你现在是「${upName}」`) }, [upName])
  // No level (an email account, or a member no longer in the group): no card at all (#823).
  const l = data?.level
  if (!data || !l) return null
  const off = hidden ?? data.hidden
  const toggle = async () => {
    setBusy(true)
    try {
      const r = await api<{ ok: true; hidden: boolean }>('/api/workspace/level', { hidden: !off })
      setHidden(r.hidden)
      toast.success(r.hidden ? '公开页面不再显示你的等级' : '公开页面会显示你的等级')
    } catch (e) { toast.error(e instanceof Error ? e.message : '没有保存成功，请稍后再试') } finally { setBusy(false) }
  }
  return (
    <section className="flex flex-col gap-4 rounded-[24px] border bg-card px-8 py-7">
      <div className="flex flex-wrap items-center gap-3">
        <Award className="size-5 text-filo-sky" />
        <span className="font-heading text-[22px]">贡献者等级</span>
        <span className="rounded-full bg-sky-soft px-2.5 py-0.5 text-xs font-bold text-foreground">第 {l.rank} 级「{l.name}」</span>
        <span className="text-sm text-muted-foreground">{l.score} 分 · {monthsLabel(l.months)}</span>
      </div>
      {up && <p className="rounded-xl bg-sky-soft px-4 py-3 text-[15px] font-bold">恭喜升级！你现在是「{up.name}」。</p>}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] gap-2.5">
        {l.items.map(i => (
          <li key={i.label} className="flex items-baseline justify-between gap-3 rounded-xl bg-secondary/60 px-3.5 py-2.5 text-sm">
            <span className="text-muted-foreground">{i.label}</span><span className="shrink-0 font-bold">{i.points} 分</span>
          </li>
        ))}
      </ul>
      <p className="text-[15px] leading-relaxed text-muted-foreground">
        {l.next ? `离「${l.next.name}」还差 ${l.next.need} 分。` : '你已经是最高一级。'}
        只有被整理进答案的发言、被公开的面经和入群时间算分，发消息多不加分。等级只升不降。
      </p>
      {!!l.perks.length && <p className="text-[15px] leading-relaxed">这一级可以：{l.perks.join('、')}。</p>}
      <div className="flex flex-wrap items-center gap-3 border-t pt-4">
        <span className="flex-[1_1_260px] text-[15px] text-muted-foreground">{off ? '公开页面上不显示你的等级。' : '公开页面上，你的名字或化名旁会显示等级和入群时长；分数只有你自己看得到。'}</span>
        <button type="button" disabled={busy} onClick={() => void toggle()} className="flex h-11 items-center rounded-xl border px-5 text-[15px] font-bold text-foreground disabled:opacity-60">{off ? '显示等级' : '不显示等级'}</button>
      </div>
    </section>
  )
}
