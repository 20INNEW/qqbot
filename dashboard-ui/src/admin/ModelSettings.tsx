import { useEffect, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { api, isObject } from '@/api'
import { useResource } from '@/use-resource'
import { beijingTime } from '@/public/present'

/** The environment's default model (#960): GET/POST /api/model-settings (gateway/worker/admin-models-route.js). */
type Setting = { primary: string; backup: string[] }
/** #988: `available` is whether this environment's group Worker can call it; `note` says why not. */
type Choice = { alias: string; provider: string; id: string; name: string; available?: boolean; note?: string }
type Used = { alias: string | null; provider: string; id: string; name: string; available?: boolean; note?: string }
type Surface = { key: string; label: string; follows: boolean; models: Used[]; note: string }
type GroupChoice = { group: string; alias: string | null }
type Audit = { at: string; actor: string; before: Setting | GroupChoice; after: Setting | GroupChoice }
export type ModelState = {
  setting: Setting; source: 'row' | 'default' | 'invalid'; updatedAt: string | null; updatedBy: string | null; availability?: 'checked' | 'unknown'
  choices: { primary: Choice[]; backup: Choice[] }; surfaces: Surface[]
  groups: { groupId: string; alias: string | null; switchedAt: string | null }[]; audit: Audit[]
}

const isState = (v: unknown): v is ModelState => isObject(v) && isObject((v as ModelState).setting) && Array.isArray((v as ModelState).surfaces) && Array.isArray((v as ModelState).audit)
export const actorLabel = (actor: string | null) => !actor ? '—' : actor === 'password' ? '管理员（密码登录）' : actor.startsWith('access:') ? actor.slice(7) : actor
const chainText = (s: Setting) => `${s.primary}${s.backup.length ? `，备用 ${s.backup.join('、')}` : '，无备用'}`
const auditText = (v: Setting | GroupChoice) => 'group' in v ? v.alias ?? '跟随默认' : chainText(v)
const auditScope = (a: Audit) => 'group' in a.after ? `群 ${a.after.group}` : '默认模型'
/** Select value for a group that follows the default. */
const FOLLOW = 'default'

export function ModelSettings() {
  const [rev, setRev] = useState(0)
  const res = useResource<ModelState>('/api/model-settings', { revision: rev, validate: isState })
  const [draft, setDraft] = useState<Setting | null>(null)
  const [busy, setBusy] = useState(false)
  const data = res.data
  useEffect(() => { if (data) setDraft({ primary: data.setting.primary, backup: [...data.setting.backup] }) }, [data])

  if (res.loading && !data) return <div className="grid gap-5"><Skeleton className="h-48" /><Skeleton className="h-64" /></div>
  if (!data || !draft) return <p role="alert" className="text-sm text-destructive">{res.error?.message ?? '模型设置暂不可用'}<Button variant="link" size="sm" onClick={res.retry}>重试</Button></p>

  const all = [...data.choices.primary, ...data.choices.backup]
  const nameOf = (alias: string) => all.find(c => c.alias === alias)?.name ?? alias
  const choiceOf = (alias: string) => all.find(c => c.alias === alias)
  const usable = (alias: string) => choiceOf(alias)?.available !== false
  const itemText = (c: Choice) => c.available === false ? `${c.name}（调不了：${c.note ?? '缺凭据'}）` : c.name
  const blocked = [draft.primary, ...draft.backup].filter(a => !usable(a))
  const usedBackups = (except: number) => new Set([draft.primary, ...draft.backup.filter((_, i) => i !== except)])
  const free = data.choices.backup.filter(c => c.available !== false && !usedBackups(-1).has(c.alias)).sort((a, b) => Number(b.provider === 'deepseek-official') - Number(a.provider === 'deepseek-official'))
  const changed = draft.primary !== data.setting.primary || draft.backup.join(',') !== data.setting.backup.join(',')
  const setBackup = (i: number, alias: string) => setDraft({ ...draft, backup: draft.backup.map((b, n) => n === i ? alias : b) })
  const setPrimary = (alias: string) => setDraft({ primary: alias, backup: draft.backup.filter(b => b !== alias) })

  const saveGroup = async (group: string, alias: string) => {
    setBusy(true)
    try {
      await api('/api/model-settings', { group, alias }, undefined, false, { validate: isState })
      toast.success(`群 ${group} 已保存，下一轮生效`)
      setRev(r => r + 1)
    } catch (e) {
      toast.error(`没保存：${(e as Error).message}`)
    } finally { setBusy(false) }
  }

  const save = async () => {
    setBusy(true)
    try {
      await api('/api/model-settings', draft, undefined, false, { validate: isState })
      toast.success('已保存，下一轮生效')
      setRev(r => r + 1)
    } catch (e) {
      toast.error(`没保存：${(e as Error).message}`)
    } finally { setBusy(false) }
  }

  return <section className="grid gap-5">
    <div>
      <h2 className="text-lg font-semibold">模型</h2>
      <p className="mt-1 text-sm text-muted-foreground">这个环境的默认模型，以及每个云上群的模型。群回答、后台任务和 Mac mini 上的 bot 都跟着默认模型；单独选了模型的群用自己的。</p>
    </div>

    <Card><CardContent className="p-6">
      <div className="flex flex-wrap items-center gap-2"><h3 className="font-semibold">默认模型</h3>{data.source === 'default' && <Badge variant="outline">未改过，用代码默认</Badge>}{data.source === 'invalid' && <Badge variant="destructive">存的值无效，正在用代码默认</Badge>}</div>
      <p className="text-xs text-muted-foreground mt-2">{data.updatedAt ? `${beijingTime(data.updatedAt)} 由 ${actorLabel(data.updatedBy)} 修改` : '还没有人改过'}</p>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 mt-5 max-w-md">
        <label className="grid gap-1.5 text-sm"><span className="text-muted-foreground text-xs">主模型</span>
          <Select value={draft.primary} onValueChange={setPrimary}>
            <SelectTrigger className="w-full min-w-0" aria-label="主模型"><SelectValue /></SelectTrigger>
            <SelectContent>{data.choices.primary.map(c => <SelectItem key={c.alias} value={c.alias} disabled={c.available === false && c.alias !== draft.primary}>{itemText(c)}</SelectItem>)}</SelectContent>
          </Select>
        </label>
        {draft.backup.map((alias, i) => <div key={i} className="grid gap-1.5 text-sm"><span className="text-muted-foreground text-xs">备用 {i + 1}（主模型失败时按顺序试）</span>
          <div className="flex min-w-0 items-center gap-2">
            <Select value={alias} onValueChange={v => setBackup(i, v)}>
              <SelectTrigger className="w-full min-w-0 flex-1" aria-label={`备用 ${i + 1}`}><SelectValue /></SelectTrigger>
              <SelectContent>{data.choices.backup.filter(c => c.alias === alias || !usedBackups(i).has(c.alias)).map(c => <SelectItem key={c.alias} value={c.alias} disabled={c.available === false && c.alias !== alias}>{itemText(c)}</SelectItem>)}</SelectContent>
            </Select>
            <Button variant="ghost" size="icon" aria-label={`去掉备用 ${i + 1}`} onClick={() => setDraft({ ...draft, backup: draft.backup.filter((_, n) => n !== i) })}><X className="size-4" /></Button>
          </div>
        </div>)}
        {free.length > 0 && draft.backup.length < 3 && <Button variant="outline" size="sm" className="w-fit" onClick={() => setDraft({ ...draft, backup: [...draft.backup, free[0].alias] })}><Plus className="size-3.5" />加一个备用</Button>}
        {draft.backup.length === 0 && <p className="text-xs text-muted-foreground">没有备用：主模型失败时这一轮直接回失败提示。</p>}
        {data.availability === 'unknown' && <p role="alert" className="text-xs text-destructive">连不上群 Worker，确认不了哪些模型能调用，现在不能保存。</p>}
        {data.availability !== 'unknown' && blocked.length > 0 && <p role="alert" className="text-xs text-destructive">{blocked.map(nameOf).join('、')} 在这个环境调不了（{choiceOf(blocked[0])?.note ?? '缺凭据'}），换一个再保存。</p>}
        <div className="flex gap-2"><Button disabled={!changed || busy || blocked.length > 0 || data.availability === 'unknown'} onClick={() => void save()}>{busy ? '保存中…' : '保存'}</Button>{changed && <Button variant="ghost" disabled={busy} onClick={() => setDraft({ primary: data.setting.primary, backup: [...data.setting.backup] })}>还原</Button>}</div>
      </div>
    </CardContent></Card>

    <Card><CardContent className="p-6">
      <h3 className="font-semibold">各处实际用的模型</h3>
      <p className="text-xs text-muted-foreground mt-2">箭头后面是备用，按顺序试。</p>
      <ul className="mt-4 divide-y">{data.surfaces.map(s => <li key={s.key} className="py-3 grid gap-1 sm:grid-cols-[12rem_1fr] sm:gap-4">
        <div className="text-sm font-medium flex items-center gap-2">{s.label}{!s.follows && <Badge variant="outline" className="text-[10px]">不跟随</Badge>}</div>
        <div className="min-w-0"><p className="text-sm break-words">{s.models.length ? s.models.map(m => m.available === false ? `${m.name}（调不了）` : m.name).join(' → ') : '—'}</p><p className="text-xs text-muted-foreground mt-0.5">{s.note}</p></div>
      </li>)}</ul>
    </CardContent></Card>

    <Card><CardContent className="p-6">
      <h3 className="font-semibold">每个群的模型</h3>
      <p className="text-xs text-muted-foreground mt-2">云上群。选「跟随默认」就用上面的默认模型；群里管理员的切换模型命令改的也是这里。改完下一轮生效。</p>
      {data.groups.length ? <ul className="mt-4 divide-y">{data.groups.map(g => <li key={g.groupId} className="py-3 grid gap-2 sm:grid-cols-[12rem_minmax(0,1fr)] sm:items-center sm:gap-4">
        <div className="text-sm"><p className="font-medium">群 {g.groupId}</p><p className="text-xs text-muted-foreground">{g.alias ? `单独设置${g.switchedAt ? ` · ${beijingTime(g.switchedAt)}` : ''}` : `跟随默认（${nameOf(data.setting.primary)}）`}</p>{g.alias && !usable(g.alias) && <p className="text-xs text-destructive">这个模型现在调不了（{choiceOf(g.alias)?.note ?? '缺凭据'}），会走备用</p>}</div>
        <Select value={g.alias ?? FOLLOW} disabled={busy} onValueChange={v => void saveGroup(g.groupId, v)}>
          <SelectTrigger className="w-full min-w-0 max-w-md" aria-label={`群 ${g.groupId} 的模型`}><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value={FOLLOW}>跟随默认</SelectItem>{data.choices.primary.map(c => <SelectItem key={c.alias} value={c.alias} disabled={c.available === false && c.alias !== g.alias}>{itemText(c)}</SelectItem>)}</SelectContent>
        </Select>
      </li>)}</ul> : <p className="text-sm text-muted-foreground mt-4">还没有云上群。</p>}
    </CardContent></Card>

    <Card><CardContent className="p-6">
      <h3 className="font-semibold">修改记录</h3>
      {data.audit.length ? <ul className="mt-4 divide-y">{data.audit.map((a, i) => <li key={i} className="py-3 grid gap-1">
        <p className="text-xs text-muted-foreground tabular-nums break-all">{beijingTime(a.at)}（北京时间）· {actorLabel(a.actor)} · {auditScope(a)}</p>
        <p className="text-sm"><span className="text-muted-foreground">{auditText(a.before)}</span><span className="mx-2 text-muted-foreground">改成</span>{auditText(a.after)}</p>
      </li>)}</ul> : <p className="text-sm text-muted-foreground mt-4">还没有修改。</p>}
    </CardContent></Card>
  </section>
}
