import { useState, type FormEvent, type ReactNode } from 'react'
import { Check, EyeOff, Loader2, Pencil, RotateCcw, Search, SkipForward, Sparkles, TriangleAlert, Wand2 } from 'lucide-react'
import { toast } from 'sonner'
import { Skeleton } from '@/components/ui/skeleton'
import { StaleBadge, TypeChip } from '@/components/site/EntryCard'
import { StateView } from '@/components/site/StateView'
import { SafeText } from '@/components/site/SafeText'
import { api, hasItems } from '@/api'
import { useResource } from '@/use-resource'
import { ENTRY_TYPE_ORDER, typeLabel } from '@/site-presets'
import type { Message, TopicSummary } from '@/types'
import { beijingTime } from '@/public/present'
import { entryHref } from '@/public/route'
import { Pager } from '@/public/ui'
import {
  buildQueues, changedFields, CHECK_LABEL, checksOf, draftOf, editProblems, LIMITS, LIST_PAGE_SIZE, listUrl, nextKey, PUBLISH_METHOD_LABEL, QUEUE_LABEL, shownOf, skipKey, UPDATES_URL,
  type AdminEntry, type EditDraft, type EntryCheck, type ListKind, type Nomination, type QueueItem, type Tab, type WithdrawalRequest,
} from './review'

const opts = { validate: hasItems }
const button = 'flex h-11 items-center gap-2 rounded-xl px-5 text-[15px] font-bold disabled:opacity-60'

/** 条目审核 (#228): new drafts from distillation (#219), revisions waiting on published entries, pick
 * nominations (#220), and members' requests to withdraw their public Q&A. Drafts and updates can be
 * edited before approving; the server's automatic checks are shown beside each entry. 已发布 and 已隐藏
 * (#729) list every published or hidden entry, to take one down or put it back. */
export function EntryReview() {
  const [rev, setRev] = useState(0)
  const drafts = useResource<{ items: AdminEntry[] }>('/api/entries?status=draft', { ...opts, revision: rev })
  const published = useResource<{ items: AdminEntry[] }>(UPDATES_URL, { ...opts, revision: rev })
  const picks = useResource<{ items: Nomination[] }>('/api/entries/picks?undecided=1', { ...opts, revision: rev })
  const withdrawals = useResource<{ items: WithdrawalRequest[] }>('/api/withdrawals', { ...opts, revision: rev })
  const topics = useResource<{ items: TopicSummary[] }>('/api/public/topics', { publicOnly: true, validate: hasItems })
  const [tab, setTab] = useState<Tab>('draft'), [selected, setSelected] = useState(''), [busy, setBusy] = useState(false)
  const loading = drafts.loading || published.loading || picks.loading
  const queues = buildQueues(drafts.data?.items ?? [], published.data?.items ?? [], picks.data?.items ?? [])
  const counts: Partial<Record<Tab, number>> = { draft: queues[0].items.length, update: queues[1].items.length, pick: queues[2].items.length, withdrawal: withdrawals.data?.items.length ?? 0 }
  const queue = queues.find(q => q.kind === tab)
  const item = queue?.items.find(i => i.key === selected) ?? queue?.items[0]
  const keys = queue?.items.map(i => i.key) ?? []

  /** Runs the steps in order; `stay` keeps the current item (a plain save), otherwise moves on. */
  const act = async (steps: [string, unknown][], done: string, stay = false) => {
    if (!item) return false
    setBusy(true)
    let ran = 0
    try {
      for (const [url, body] of steps) { await api(url, body); ran++ }
      toast.success(done)
      if (!stay) setSelected(nextKey(keys, item.key) ?? '')
      setRev(r => r + 1)
      return true
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败，请稍后再试')
      if (ran) setRev(r => r + 1)
      return false
    } finally { setBusy(false) }
  }
  const run = async (url: string, what: string) => {
    if (!window.confirm(`${what}会调用模型，可能产生用量。继续？`)) return
    setBusy(true)
    try { const r = await api<{ status: string; reason?: string }>(url, {}); toast.success(r.status === 'ok' ? `${what}完成` : `${what}：${r.reason ?? r.status}`); setRev(v => v + 1) } catch (e) { toast.error(e instanceof Error ? e.message : `${what}失败`) } finally { setBusy(false) }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <div role="tablist" aria-label="审核队列" className="flex flex-wrap gap-1.5">
          {(['draft', 'update', 'pick', 'withdrawal', 'published', 'hidden'] as const).map(k => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setSelected('') }}
              className={`h-9.5 rounded-xl border px-3.5 text-sm ${tab === k ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:border-foreground/30'}`}>
              {QUEUE_LABEL[k]}{k in counts && <span className="ml-1.5 font-mono text-xs opacity-75">{(k === 'withdrawal' ? withdrawals.loading : loading) ? '…' : counts[k]}</span>}
            </button>
          ))}
        </div>
        <span className="ml-auto flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => void run('/api/entries/distill', '提炼一轮')} className="flex h-9.5 items-center gap-1.5 rounded-xl border bg-card px-3.5 text-sm hover:border-foreground/30 disabled:opacity-60"><Wand2 className="size-4" />立即提炼一轮</button>
          <button type="button" disabled={busy} onClick={() => void run('/api/entries/picks/nominate', '提名精选')} className="flex h-9.5 items-center gap-1.5 rounded-xl border bg-card px-3.5 text-sm hover:border-foreground/30 disabled:opacity-60"><Sparkles className="size-4" />立即提名精选</button>
        </span>
      </div>

      {tab === 'withdrawal' ? <Withdrawals res={withdrawals} onDone={() => setRev(r => r + 1)} />
        : tab === 'published' || tab === 'hidden' ? <EntryList key={tab} kind={tab} revision={rev} onDone={() => setRev(r => r + 1)} />
        : loading ? <div className="grid gap-5 lg:grid-cols-[300px_1fr]"><Skeleton className="h-96 rounded-2xl" /><Skeleton className="h-96 rounded-2xl" /></div>
        : drafts.error || published.error || picks.error ? <StateView kind="unavailable" title="条目接口暂时不可用" description={(drafts.error ?? published.error ?? picks.error)?.message} />
        : !queue?.items.length ? <StateView kind="no-results" title={`${QUEUE_LABEL[tab]}都处理完了`} description="新的条目、更新和提名会出现在这里。" />
        : (
          <div className="grid items-start gap-6 lg:grid-cols-[300px_1fr]">
            <ul aria-label={QUEUE_LABEL[tab]} className="flex flex-col gap-2">
              {queue.items.map(i => (
                <li key={i.key}>
                  <button type="button" aria-current={i.key === item?.key || undefined} onClick={() => setSelected(i.key)}
                    className={`flex w-full flex-col gap-1.5 rounded-2xl border px-4 py-3.5 text-left ${i.key === item?.key ? 'border-primary bg-card shadow-sm' : 'hover:bg-card'}`}>
                    <span className="flex items-center gap-2"><TypeChip type={i.entry.type} label={typeLabel(i.entry.type)} /><span className="font-mono text-xs text-muted-foreground">{beijingTime(i.at)}</span>{checksOf(i).some(c => !c.ok) && <TriangleAlert aria-label="自动检查有提醒" className="ml-auto size-3.5 text-coral-ink" />}</span>
                    <span className="text-[15px] leading-snug font-bold">{i.kind === 'update' ? i.entry.pending!.input.title : i.entry.title}</span>
                    <span className="truncate text-[13px] text-muted-foreground">{i.kind === 'update' ? i.entry.pending!.summary : i.kind === 'pick' ? `提名理由：${i.reason}` : `模型生成 · ${i.entry.sourceIds.length} 个来源`}</span>
                  </button>
                </li>
              ))}
            </ul>
            {item && <Detail key={item.key} item={item} topics={topics.data?.items ?? []} busy={busy} act={act} onSkip={skipKey(keys, item.key) ? () => setSelected(skipKey(keys, item.key)!) : undefined} />}
          </div>
        )}
    </div>
  )
}

type Act = (steps: [string, unknown][], done: string, stay?: boolean) => Promise<boolean>

function Detail({ item, topics, busy, act, onSkip }: { item: QueueItem; topics: TopicSummary[]; busy: boolean; act: Act; onSkip?: () => void }) {
  const e = item.entry, shown = shownOf(item)
  const [draft, setDraft] = useState<EditDraft | null>(null)
  const topic = topics.find(t => t.id === shown.topicId)?.name ?? null
  // A pick is a published entry: its content changes only through an update.
  const editable = item.kind !== 'pick'
  const problems = draft ? editProblems(draft, shown) : []
  const save = async (approve: boolean) => {
    if (!draft || problems.length) return
    const fields = changedFields(shown, draft)
    const steps: [string, unknown][] = []
    if (Object.keys(fields).length) steps.push(['/api/entries/edit', { id: e.id, fields, ...(item.kind === 'update' ? { pending: true } : {}) }])
    if (approve) steps.push(['/api/entries/review', item.kind === 'update' ? { id: e.id, pending: 'apply' } : { id: e.id, status: 'published' }])
    if (!steps.length) { setDraft(null); return }
    if (await act(steps, approve ? (item.kind === 'update' ? '已保存并应用更新' : '已保存并发布') : '已保存修改', !approve)) setDraft(null)
  }

  return (
    <article className="flex min-w-0 flex-col gap-5 rounded-[22px] border bg-card p-7">
      <div className="flex flex-wrap items-center gap-2.5 text-[13px] text-muted-foreground">
        <span className="rounded-md bg-secondary px-2 py-0.5 text-xs font-bold text-foreground">{QUEUE_LABEL[item.kind]}{item.kind === 'draft' ? ' · 模型生成' : ''}</span>
        <span>来自 {shown.sourceIds.length} 组问答 · 信息截至 {shown.asOf}</span>
        {e.status === 'published' && <span>当前已发布{e.featured ? ' · 已精选' : ''}</span>}
        {editable && !draft && <button type="button" disabled={busy} onClick={() => setDraft(draftOf(shown))} className="ml-auto flex h-8 items-center gap-1.5 rounded-lg border bg-card px-3 text-[13px] font-bold text-foreground hover:border-foreground/30 disabled:opacity-60"><Pencil className="size-3.5" />编辑</button>}
      </div>
      {item.kind === 'update' && <p className="rounded-xl bg-sky-soft px-4 py-3 text-sm"><strong>这次更新：</strong>{e.pending!.summary}</p>}
      {item.kind === 'pick' && <p className="rounded-xl bg-secondary px-4 py-3 text-sm"><strong>提名理由：</strong>{item.reason}</p>}

      <div className="grid items-start gap-6 2xl:grid-cols-[3fr_2fr]">
        {draft ? <EditForm draft={draft} setDraft={setDraft} original={shown} topics={topics} problems={problems} /> : (
          <section className="flex flex-col gap-4">
            <Field label="标题" changed={item.kind === 'update' && e.title !== shown.title ? e.title : undefined}><span className="text-lg leading-snug font-bold">{shown.title}</span></Field>
            <Field label="一句话结论" changed={item.kind === 'update' && e.conclusion !== shown.conclusion ? e.conclusion : undefined}><span className="text-[15px] leading-relaxed">{shown.conclusion}</span></Field>
            <Field label="要点" changed={item.kind === 'update' && e.points.join('\n') !== shown.points.join('\n') ? `原来 ${e.points.length} 条` : undefined}>
              <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[15px] leading-relaxed">{shown.points.map((p, i) => <li key={i}>{p}</li>)}</ol>
            </Field>
            {shown.discussion && <Field label="各方的理由"><div className="flex flex-col gap-2 text-sm">{shown.discussion.sides.map((s, i) => <p key={i}><strong>{s.label}：</strong>{s.reasons.join('；')}</p>)}{shown.discussion.consensus && <p><strong>共识：</strong>{shown.discussion.consensus}</p>}</div></Field>}
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <TypeChip type={shown.type} label={typeLabel(shown.type)} />
              <span className="rounded-full border px-2.5 py-0.5 text-xs">{topic ? `专题 · ${topic}${shown.step != null ? ` · 第 ${shown.step + 1} 步` : ''}` : '未归入专题'}</span>
              {shown.mayExpire && <StaleBadge />}
            </div>
          </section>
        )}
        <div className="flex min-w-0 flex-col gap-4">
          <Checks checks={checksOf(item)} edited={!!draft} />
          <Sources ids={shown.sourceIds} />
        </div>
      </div>

      <div className="flex flex-wrap gap-2.5 border-t pt-5">
        {draft ? <>
          <button type="button" disabled={busy || !!problems.length} onClick={() => void save(true)} className={`${button} bg-primary text-primary-foreground`}>{busy && <Loader2 className="size-4 animate-spin" />}{item.kind === 'update' ? '保存并应用更新' : '保存并通过'}</button>
          <button type="button" disabled={busy || !!problems.length} onClick={() => void save(false)} className={`${button} border-[1.5px] border-primary`}>只保存</button>
          <button type="button" disabled={busy} onClick={() => setDraft(null)} className={`${button} border`}>取消</button>
        </> : <>
          {item.kind === 'draft' && <>
            <button type="button" disabled={busy} onClick={() => void act([['/api/entries/review', { id: e.id, status: 'published' }], ['/api/entries/picks', { entryId: e.id, decision: 'confirm' }]], '已发布并加入精选')} className={`${button} bg-primary text-primary-foreground`}>{busy && <Loader2 className="size-4 animate-spin" />}通过并加入精选</button>
            <button type="button" disabled={busy} onClick={() => void act([['/api/entries/review', { id: e.id, status: 'published' }]], '已发布')} className={`${button} border-[1.5px] border-primary`}>只通过</button>
            <button type="button" disabled={busy} onClick={() => void act([['/api/entries/review', { id: e.id, status: 'hidden' }]], '已设为不公开')} className={`${button} border border-coral-ink/40 text-coral-ink`}>不公开</button>
          </>}
          {item.kind === 'update' && <>
            <button type="button" disabled={busy} onClick={() => void act([['/api/entries/review', { id: e.id, pending: 'apply' }]], '已应用更新')} className={`${button} bg-primary text-primary-foreground`}>{busy && <Loader2 className="size-4 animate-spin" />}应用更新</button>
            <button type="button" disabled={busy} onClick={() => void act([['/api/entries/review', { id: e.id, pending: 'discard' }]], '已丢弃更新')} className={`${button} border border-coral-ink/40 text-coral-ink`}>丢弃这次更新</button>
          </>}
          {item.kind === 'pick' && <>
            <button type="button" disabled={busy} onClick={() => void act([['/api/entries/picks', { entryId: e.id, decision: 'confirm' }]], '已加入精选')} className={`${button} bg-primary text-primary-foreground`}>{busy && <Loader2 className="size-4 animate-spin" />}确认精选</button>
            <button type="button" disabled={busy} onClick={() => void act([['/api/entries/picks', { entryId: e.id, decision: 'reject' }]], '已拒绝提名')} className={`${button} border border-coral-ink/40 text-coral-ink`}>拒绝</button>
          </>}
          {onSkip && <button type="button" disabled={busy} onClick={onSkip} className={`${button} border`}><SkipForward className="size-4" />跳过</button>}
        </>}
        <span className="ml-auto self-center text-[13px] text-muted-foreground">{item.kind === 'update' ? '应用前访客仍看到原来审核过的版本' : '来源问答都要先公开，否则发布会被拒绝'}</span>
      </div>
    </article>
  )
}

const input = 'w-full rounded-xl border bg-background px-4 py-3 text-[15px] outline-none focus:border-primary'

/** Edit before approving: title, conclusion, points (one per line), type, topic and step, "可能过期". */
function EditForm({ draft, setDraft, original, topics, problems }: { draft: EditDraft; setDraft: (d: EditDraft) => void; original: { type: string }; topics: TopicSummary[]; problems: string[] }) {
  const set = (patch: Partial<EditDraft>) => setDraft({ ...draft, ...patch })
  const steps = topics.find(t => t.id === draft.topicId)?.steps ?? []
  const count = (s: string, max: number) => <span className="font-normal">{[...s.trim()].length}/{max}</span>
  return (
    <section aria-label="编辑条目" className="flex flex-col gap-4">
      <label className="flex flex-col gap-1.5"><span className="flex justify-between text-[13px] font-bold text-muted-foreground">标题{count(draft.title, LIMITS.title)}</span>
        <input className={`${input} text-lg font-bold`} value={draft.title} onChange={ev => set({ title: ev.target.value })} /></label>
      <label className="flex flex-col gap-1.5"><span className="flex justify-between text-[13px] font-bold text-muted-foreground">一句话结论{count(draft.conclusion, LIMITS.conclusion)}</span>
        <textarea className={`${input} min-h-20 leading-relaxed`} value={draft.conclusion} onChange={ev => set({ conclusion: ev.target.value })} /></label>
      <label className="flex flex-col gap-1.5"><span className="text-[13px] font-bold text-muted-foreground">要点<span className="ml-2 font-normal">一行一条，最多 {LIMITS.points} 条</span></span>
        <textarea className={`${input} min-h-36 leading-relaxed`} value={draft.points} onChange={ev => set({ points: ev.target.value })} /></label>
      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1.5"><span className="text-[13px] font-bold text-muted-foreground">类型</span>
          <select className={input} value={draft.type} onChange={ev => set({ type: ev.target.value as EditDraft['type'] })}>
            {ENTRY_TYPE_ORDER.map(t => <option key={t} value={t} disabled={t === 'discussion' && original.type !== 'discussion'}>{typeLabel(t)}</option>)}
          </select></label>
        <label className="flex flex-col gap-1.5"><span className="text-[13px] font-bold text-muted-foreground">专题</span>
          <select className={input} value={draft.topicId} onChange={ev => set({ topicId: ev.target.value, step: '' })}>
            <option value="">不归入专题</option>
            {topics.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select></label>
        {steps.length > 0 && <label className="flex flex-col gap-1.5"><span className="text-[13px] font-bold text-muted-foreground">步骤</span>
          <select className={input} value={draft.step} onChange={ev => set({ step: ev.target.value })}>
            <option value="">不分步骤</option>
            {steps.map(s => <option key={s.index} value={String(s.index)}>第 {s.index + 1} 步 · {s.name}</option>)}
          </select></label>}
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={draft.mayExpire} onChange={ev => set({ mayExpire: ev.target.checked })} />标为“可能过期”</label>
      {problems.length > 0 && <ul className="flex flex-col gap-1 text-sm text-coral-ink">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
    </section>
  )
}

/** The server's automatic checks for what is shown; recomputed after saving. */
function Checks({ checks, edited }: { checks: EntryCheck[]; edited: boolean }) {
  if (!checks.length) return null
  return (
    <section aria-label="自动检查" className="flex flex-col gap-2.5 rounded-2xl border px-5 py-4">
      <span className="text-sm font-bold">自动检查{edited && <span className="ml-2 text-[13px] font-normal text-muted-foreground">保存后重新检查</span>}</span>
      <ul className="flex flex-col gap-2">
        {checks.map(c => (
          <li key={c.kind} className="flex items-start gap-2 text-sm leading-snug">
            {c.ok ? <Check aria-label="通过" className="mt-0.5 size-4 shrink-0 text-chip-career-ink" /> : <TriangleAlert aria-label="需要留意" className="mt-0.5 size-4 shrink-0 text-coral-ink" />}
            <span className="w-24 shrink-0 font-bold">{CHECK_LABEL[c.kind]}</span>
            <span className={`min-w-0 [overflow-wrap:anywhere] ${c.ok ? 'text-muted-foreground' : ''}`}>{c.note}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** 撤回申请: a member asked to withdraw their own public Q&A. Withdrawing takes the question and its
 * answer off the public site, and entries citing it go offline with it. */
function Withdrawals({ res, onDone }: { res: ReturnType<typeof useResource<{ items: WithdrawalRequest[] }>>; onDone: () => void }) {
  const [selected, setSelected] = useState(''), [busy, setBusy] = useState(false)
  if (res.loading && !res.data) return <div className="grid gap-5 lg:grid-cols-[300px_1fr]"><Skeleton className="h-96 rounded-2xl" /><Skeleton className="h-96 rounded-2xl" /></div>
  if (res.error) return <StateView kind="unavailable" title="撤回申请暂时读不到" description={res.error.message} />
  const items = res.data?.items ?? [], keys = items.map(i => i.id)
  const w = items.find(i => i.id === selected) ?? items[0]
  if (!w) return <StateView kind="no-results" title="撤回申请都处理完了" description="群友在「我的问答」里申请撤回后，会出现在这里。" />
  const decide = async (decision: 'withdraw' | 'reject') => {
    if (decision === 'withdraw' && !window.confirm('撤回后这组问答会从公开页面撤下，引用它的条目也会一起下线。继续？')) return
    setBusy(true)
    try {
      await api('/api/withdrawals', { id: w.id, decision })
      toast.success(decision === 'withdraw' ? '已撤回这组问答' : '已保留公开')
      setSelected(nextKey(keys, w.id) ?? '')
      onDone()
    } catch (e) { toast.error(e instanceof Error ? e.message : '操作失败，请稍后再试') } finally { setBusy(false) }
  }
  const skip = skipKey(keys, w.id)
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[300px_1fr]">
      <ul aria-label="撤回申请" className="flex flex-col gap-2">
        {items.map(i => (
          <li key={i.id}>
            <button type="button" aria-current={i.id === w.id || undefined} onClick={() => setSelected(i.id)}
              className={`flex w-full flex-col gap-1.5 rounded-2xl border px-4 py-3.5 text-left ${i.id === w.id ? 'border-primary bg-card shadow-sm' : 'hover:bg-card'}`}>
              <span className="font-mono text-xs text-muted-foreground">{beijingTime(i.createdAt)}</span>
              <span className="line-clamp-2 text-[15px] leading-snug font-bold">{i.qa?.question.text ?? '这组问答暂时读不到'}</span>
              <span className="truncate text-[13px] text-muted-foreground">{i.reason ? `理由：${i.reason}` : '没有写理由'}</span>
            </button>
          </li>
        ))}
      </ul>
      <article className="flex min-w-0 flex-col gap-5 rounded-[22px] border bg-card p-7">
        <div className="flex flex-wrap items-center gap-2.5 text-[13px] text-muted-foreground">
          <span className="rounded-md bg-secondary px-2 py-0.5 text-xs font-bold text-foreground">撤回申请</span>
          <span>{beijingTime(w.createdAt)} 提问人申请</span>
          <span>{w.public ? '现在仍公开' : '现在已不公开'}</span>
        </div>
        <p className="rounded-xl bg-sky-soft px-4 py-3 text-sm"><strong>理由：</strong>{w.reason ?? '没有写理由'}</p>
        {w.qa ? (
          <section className="flex flex-col gap-3 rounded-2xl bg-muted/60 p-5">
            {[w.qa.question, w.qa.answer].map((m, i) => (
              <div key={m.id} className="flex flex-col gap-1 border-t pt-3 first:border-t-0 first:pt-0">
                <span className="text-[13px] text-muted-foreground">{i ? '夹夹' : m.speaker} · {beijingTime(m.t)}</span>
                <div className="text-sm leading-relaxed"><SafeText text={m.text} /></div>
              </div>
            ))}
          </section>
        ) : <p className="text-sm text-muted-foreground">这组问答暂时读不到；撤回仍会把这条提问从公开页面撤下。</p>}
        <div className="flex flex-wrap gap-2.5 border-t pt-5">
          <button type="button" disabled={busy} onClick={() => void decide('withdraw')} className={`${button} bg-primary text-primary-foreground`}>{busy && <Loader2 className="size-4 animate-spin" />}撤回这组问答</button>
          <button type="button" disabled={busy} onClick={() => void decide('reject')} className={`${button} border border-coral-ink/40 text-coral-ink`}>不撤回</button>
          {skip && <button type="button" disabled={busy} onClick={() => setSelected(skip)} className={`${button} border`}><SkipForward className="size-4" />跳过</button>}
          <span className="ml-auto self-center text-[13px] text-muted-foreground">撤回会同时撤下回答，引用它的条目也会下线</span>
        </div>
      </article>
    </div>
  )
}

/** 已发布 / 已隐藏 (#729): search titles, page through, take an entry down or put it back.
 * Restoring is refused while a source is not public, the same check as publishing. */
function EntryList({ kind, revision, onDone }: { kind: ListKind; revision: number; onDone: () => void }) {
  const [draft, setDraft] = useState(''), [q, setQ] = useState(''), [page, setPage] = useState(1), [busy, setBusy] = useState('')
  const res = useResource<{ items: AdminEntry[]; total: number }>(listUrl(kind, q, page), { ...opts, revision, keep: true })
  const search = (ev: FormEvent) => { ev.preventDefault(); setQ(draft.trim()); setPage(1) }
  const act = async (e: AdminEntry) => {
    const hide = kind === 'published'
    if (hide && !window.confirm(`撤下后访客立刻看不到「${e.title}」，之后可以在「已隐藏」里恢复。继续？`)) return
    setBusy(e.id)
    try {
      await api('/api/entries/review', { id: e.id, status: hide ? 'hidden' : 'published' })
      toast.success(hide ? '已撤下' : '已恢复发布')
      onDone()
    } catch (err) { toast.error(err instanceof Error ? err.message : '操作失败，请稍后再试') } finally { setBusy('') }
  }
  const items = res.data?.items ?? [], total = res.data?.total ?? 0
  return (
    <section aria-label={QUEUE_LABEL[kind]} className="flex flex-col gap-4">
      <form role="search" onSubmit={search} className="flex max-w-xl gap-2">
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">按标题搜索</span>
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <input type="search" value={draft} onChange={ev => setDraft(ev.target.value)} placeholder="按标题搜索" maxLength={80} className="h-10 w-full rounded-xl border bg-card pr-3 pl-10 text-sm outline-none focus:border-primary" />
        </label>
        <button type="submit" className="h-10 shrink-0 rounded-xl border bg-card px-4 text-sm hover:border-foreground/30">搜索</button>
      </form>
      {res.loading && !res.data ? <Skeleton className="h-64 rounded-2xl" />
        : res.error && !res.data ? <StateView kind="unavailable" title="条目接口暂时不可用" description={res.error.message} />
        : !items.length ? <StateView kind="no-results" title={q ? '没有标题匹配的条目' : kind === 'published' ? '还没有已发布的条目' : '没有已隐藏的条目'} description={q ? '换个关键词试试。' : kind === 'hidden' ? '撤下或设为不公开的条目会出现在这里。' : undefined} />
        : <>
          <ul className={`flex flex-col gap-2 ${res.pending ? 'opacity-60' : ''}`}>
            {items.map(e => (
              <li key={e.id} className="flex flex-col gap-3 rounded-2xl border bg-card px-4 py-3.5 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <span className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
                    <TypeChip type={e.type} label={typeLabel(e.type)} />
                    {kind === 'published' && e.publishMethod && <span className="rounded-md bg-secondary px-2 py-0.5 text-xs font-bold text-foreground">{PUBLISH_METHOD_LABEL[e.publishMethod]}</span>}
                    {e.featured && <span className="rounded-md bg-secondary px-2 py-0.5 text-xs">精选</span>}
                    <span>{e.sourceIds.length} 个来源</span>
                    <span className="font-mono text-xs">{beijingTime(e.updatedAt)}</span>
                  </span>
                  {kind === 'published'
                    ? <a href={entryHref(e.id)} target="_blank" rel="noreferrer" className="text-[15px] leading-snug font-bold text-foreground [overflow-wrap:anywhere] hover:underline">{e.title}</a>
                    : <span className="text-[15px] leading-snug font-bold [overflow-wrap:anywhere]">{e.title}</span>}
                </div>
                <button type="button" disabled={!!busy} onClick={() => void act(e)}
                  className={`flex h-9.5 shrink-0 items-center justify-center gap-1.5 self-start rounded-xl border px-3.5 text-sm font-bold disabled:opacity-60 sm:self-center ${kind === 'published' ? 'border-coral-ink/40 text-coral-ink' : 'border-primary'}`}>
                  {busy === e.id ? <Loader2 className="size-4 animate-spin" /> : kind === 'published' ? <EyeOff className="size-4" /> : <RotateCcw className="size-4" />}
                  {kind === 'published' ? '撤下' : '恢复'}
                </button>
              </li>
            ))}
          </ul>
          <Pager page={page} total={total} size={LIST_PAGE_SIZE} onPage={setPage} unit="条" />
        </>}
    </section>
  )
}

function Field({ label, changed, children }: { label: string; changed?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex items-baseline gap-2 text-[13px] font-bold text-muted-foreground">{label}{changed && <span className="font-normal text-coral-ink">已修改</span>}</span>
      <div className="rounded-xl border bg-background px-4 py-3">{children}</div>
      {changed && <span className="text-[13px] text-muted-foreground line-through">{changed}</span>}
    </div>
  )
}

/** The source messages, as the admin sees them (admin API). */
function Sources({ ids }: { ids: string[] }) {
  const res = useResource<{ items: Message[] }>(ids.length ? `/api/messages?ids=${ids.map(encodeURIComponent).join(',')}` : null, opts)
  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-muted/60 p-5">
      <span className="text-sm font-bold">来源原文</span>
      {res.loading ? <Skeleton className="h-24 rounded-xl" /> : res.data?.items.length ? res.data.items.map(m => (
        <div key={m.id} className="flex flex-col gap-1 border-t pt-3 first:border-t-0 first:pt-0">
          <span className="text-[13px] text-muted-foreground">{m.role === 'bot' ? '夹夹' : m.speaker} · {beijingTime(m.t)}</span>
          <div className="text-sm leading-relaxed"><SafeText text={m.text} /></div>
        </div>
      )) : <p className="text-sm text-muted-foreground">来源暂时读不到。</p>}
    </section>
  )
}
