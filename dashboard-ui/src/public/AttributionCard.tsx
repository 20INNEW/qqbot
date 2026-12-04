import { useState } from 'react'
import { BadgeCheck } from 'lucide-react'
import { toast } from 'sonner'
import { api, isObject } from '@/api'
import { useResource } from '@/use-resource'
import type { AttributionSetting } from '@/types'
import { contributorHref } from './route'

const field = 'h-11 w-full rounded-xl border bg-card px-3.5 text-[15px] outline-none focus-visible:border-ring pointer-coarse:text-base'

/** /account setting for opt-in attribution (#734; moved from the workspace in #823). Off by default. Bound members can turn it on;
 * anyone who has it on can turn it off, even after leaving the group. */
export function AttributionCard() {
  const res = useResource<AttributionSetting>('/api/workspace/attribution', { validate: isObject })
  // The form starts from the first answer; later background refreshes do not overwrite what is being typed.
  return res.data ? <AttributionForm initial={res.data} /> : null
}

function AttributionForm({ initial }: { initial: AttributionSetting }) {
  const [saved, setSaved] = useState(initial.attribution)
  const [name, setName] = useState(initial.attribution?.name ?? ''), [link, setLink] = useState(initial.attribution?.link ?? ''), [busy, setBusy] = useState(false)
  if (!initial.canEnable && !saved?.enabled) return null
  const on = saved?.enabled === true
  const save = async (enabled: boolean) => {
    setBusy(true)
    try {
      const r = await api<{ ok: true; attribution: AttributionSetting['attribution'] }>('/api/workspace/attribution', enabled ? { enabled, name: name.trim(), link: link.trim() || null } : { enabled })
      setSaved(r.attribution)
      toast.success(enabled ? '署名已开启' : '署名已关闭，公开页面恢复显示化名')
    } catch (e) { toast.error(e instanceof Error ? e.message : '没有保存成功，请稍后再试') } finally { setBusy(false) }
  }
  return (
    <section className="flex flex-col gap-4 rounded-[24px] border bg-card px-8 py-7">
      <div className="flex flex-wrap items-center gap-3">
        <BadgeCheck className="size-5 text-filo-sky" />
        <span className="font-heading text-[22px]">署名</span>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${on ? 'bg-sky-soft text-foreground' : 'bg-secondary text-muted-foreground'}`}>{on ? '已开启' : '未开启'}</span>
        {on && saved && <a href={contributorHref(saved.name)} className="ml-auto text-sm font-bold text-link">我的贡献者主页</a>}
      </div>
      <p className="text-[15px] leading-relaxed text-muted-foreground">
        默认你在网站上显示为化名。开启后，你公开的提问和发言、答案页的贡献者里都显示这个名字，还会有一个自己的主页；周报会点名被引用最多的发言。随时可以关闭，关闭后立刻恢复化名。QQ 号和邮箱任何时候都不会公开。
      </p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); void save(true) }}>
        <label className="flex flex-[1_1_200px] flex-col gap-1.5 text-sm font-bold">显示名
          <input value={name} onChange={e => setName(e.target.value)} maxLength={20} required placeholder="2–20 个字，不能是 QQ 号或手机号" className={field} />
        </label>
        <label className="flex flex-[2_1_260px] flex-col gap-1.5 text-sm font-bold">链接（可选）
          <input value={link} onChange={e => setLink(e.target.value)} maxLength={200} type="url" placeholder="https://github.com/你的名字 或博客" className={field} />
        </label>
        <div className="flex gap-2">
          {initial.canEnable && <button type="submit" disabled={busy} className="flex h-11 items-center rounded-xl bg-primary px-5 text-[15px] font-bold text-primary-foreground disabled:opacity-60">{on ? '保存' : '开启署名'}</button>}
          {on && <button type="button" disabled={busy} onClick={() => void save(false)} className="flex h-11 items-center rounded-xl border px-5 text-[15px] font-bold text-foreground disabled:opacity-60">关闭</button>}
        </div>
      </form>
    </section>
  )
}
