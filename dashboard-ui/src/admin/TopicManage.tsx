import { useMemo, useState, type ReactNode } from 'react'
import { Check, ChevronLeft, ChevronRight, FolderOpen, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Skeleton } from '@/components/ui/skeleton'
import { StateView } from '@/components/site/StateView'
import { api, hasItems } from '@/api'
import { useResource } from '@/use-resource'

/** Admin topic folders (#531). Layout follows the topic pages in the proposal: cards on a
 * desktop width, a list on a phone, subfolders down the side or in a horizontal strip. */

type Child = { id: string; name: string; intro: string; position: number; pendingCount: number }
type Folder = { id: string; name: string; intro: string; position: number; qaCount: number; knowledgeCount: number; pendingCount: number; children: Child[] }
type Kind = 'qa' | 'knowledge'
type Item = {
  kind: Kind; id: string; title: string; excerpt: string; topicId: string; subId: string | null
  tags: string[]; status: 'applied' | 'pending'; source: 'model' | 'human'; confidence: number | null; locked: boolean; updatedAt: string
}
type Filter = 'all' | 'pending' | 'knowledge' | 'qa'
type Mode = 'folders' | 'pending' | 'catalog'

const opts = { validate: hasItems }
const keyOf = (item: { kind: string; id: string }) => `${item.kind}:${item.id}`
const counts = (folder: Folder) => `${folder.qaCount} 条问答 · ${folder.knowledgeCount} 篇精华${folder.pendingCount ? ` · ${folder.pendingCount} 待确认` : ''}`

export function TopicManage() {
  const [rev, setRev] = useState(0)
  const [mode, setMode] = useState<Mode>('folders')
  const [topicId, setTopicId] = useState<string | null>(null)
  const [subId, setSubId] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [page, setPage] = useState(1)
  const [picked, setPicked] = useState<string[]>([])
  const [dest, setDest] = useState('')
  const [busy, setBusy] = useState(false)
  const catalog = useResource<{ items: Folder[] }>('/api/topics', { ...opts, revision: rev })
  const folders = catalog.data?.items ?? []
  const topic = folders.find(folder => folder.id === topicId) ?? null
  const showItems = mode === 'pending' || (mode === 'folders' && !!topic)
  const query = new URLSearchParams({ page: String(page), pageSize: '8' })
  if (mode === 'pending') query.set('status', 'pending')
  if (mode === 'folders' && topic) {
    query.set('topic', topic.id)
    if (subId) query.set('sub', subId)
    if (filter === 'pending') query.set('status', 'pending')
    if (filter === 'knowledge') query.set('kind', 'knowledge')
    if (filter === 'qa') query.set('kind', 'qa')
  }
  const list = useResource<{ items: Item[]; total: number; page: number; pageSize: number }>(showItems ? `/api/topics/items?${query}` : null, { ...opts, revision: rev })
  const items = list.data?.items ?? []
  const total = list.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / 8))
  const pendingTotal = folders.reduce((sum, folder) => sum + folder.pendingCount, 0)
  const destinations = useMemo(() => folders.flatMap(folder => [
    { value: folder.id, label: folder.name },
    ...folder.children.map(child => ({ value: `${folder.id}/${child.id}`, label: `${folder.name} / ${child.name}` })),
  ]), [folders])

  const refresh = () => { setPicked([]); setRev(n => n + 1) }
  const run = async (body: unknown, done: string) => {
    setBusy(true)
    try { await api('/api/topics', body); toast.success(done); refresh(); return true }
    catch (e) { toast.error(e instanceof Error ? e.message : '没有保存'); return false }
    finally { setBusy(false) }
  }
  const open = (id: string) => { setMode('folders'); setTopicId(id); setSubId(null); setFilter('all'); setPage(1); setPicked([]) }
  const toggle = (key: string) => setPicked(current => current.includes(key) ? current.filter(item => item !== key) : [...current, key])
  const selected = items.filter(item => picked.includes(keyOf(item))).map(item => ({ kind: item.kind, id: item.id }))

  return (
    <div className="flex flex-col gap-5">
      <div>
        <p className="text-xs tracking-wide text-muted-foreground">话题</p>
        <h2 className="mt-1 text-2xl font-semibold tracking-tight">按文件夹管理</h2>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">改分类表、按文件夹查看、批量移动，以及确认模型还拿不准的归类。人工改过的结果不会被模型覆盖。</p>
      </div>
      <div role="tablist" aria-label="话题管理" className="flex gap-1.5 overflow-x-auto">
        {([['folders', '文件夹'], ['pending', `待确认${catalog.data ? ` ${pendingTotal}` : ''}`], ['catalog', '分类表']] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={mode === id} onClick={() => { setMode(id); setPage(1); setPicked([]); if (id !== 'folders') setTopicId(null) }}
            className={`h-9 shrink-0 rounded-xl border px-3.5 text-sm ${mode === id ? 'border-primary bg-primary text-primary-foreground' : 'bg-card'}`}>{label}</button>
        ))}
      </div>

      {mode === 'catalog' ? <CatalogGate loading={catalog.loading} error={catalog.error} onRetry={catalog.retry}><Catalog folders={folders} busy={busy} run={run} /></CatalogGate> : mode === 'folders' && !topic ? (
        catalog.loading ? <Skeleton className="h-64 rounded-2xl" /> : catalog.error ? <Failure text={catalog.error.message} onRetry={catalog.retry} /> : folders.length ? <FolderBoard folders={folders} onOpen={open} /> : <StateView kind="no-results" title="还没有话题" description="到分类表里添加第一个文件夹。" />
      ) : (
        <div className="flex flex-col gap-4">
          <nav aria-label="面包屑" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <button type="button" className="hover:text-foreground" onClick={() => { setTopicId(null); setSubId(null); setMode('folders'); setPage(1) }}>话题</button>
            {topic && <><span aria-hidden>›</span><span className="text-foreground">{topic.name}</span></>}
            {topic && subId && <><span aria-hidden>›</span><span className="text-foreground">{topic.children.find(child => child.id === subId)?.name}</span></>}
          </nav>
          <div className="grid gap-4 lg:grid-cols-[200px_minmax(0,1fr)]">
            {topic && (
              <>
                <div className="flex gap-2 overflow-x-auto lg:hidden" aria-label="子文件夹">
                  <SubChip active={!subId} onClick={() => { setSubId(null); setPage(1) }}>全部</SubChip>
                  {topic.children.map(child => <SubChip key={child.id} active={subId === child.id} onClick={() => { setSubId(child.id); setPage(1) }}>{child.name}{child.pendingCount ? ` ${child.pendingCount}` : ''}</SubChip>)}
                </div>
                <aside className="hidden lg:flex lg:flex-col lg:gap-1" aria-label="子文件夹">
                  <SubRow active={!subId} onClick={() => { setSubId(null); setPage(1) }}>全部</SubRow>
                  {topic.children.map(child => <SubRow key={child.id} active={subId === child.id} onClick={() => { setSubId(child.id); setPage(1) }}>{child.name}{child.pendingCount ? ` · ${child.pendingCount}` : ''}</SubRow>)}
                </aside>
              </>
            )}
            <section className="min-w-0">
              {mode === 'folders' && (
                <div className="mb-3 flex gap-2 overflow-x-auto" role="tablist" aria-label="内容筛选">
                  {([['all', '全部'], ['pending', '待确认'], ['knowledge', '★精华'], ['qa', '一问一答']] as const).map(([id, label]) => (
                    <button key={id} type="button" role="tab" aria-selected={filter === id} onClick={() => { setFilter(id); setPage(1) }}
                      className={`h-8 shrink-0 rounded-full border px-3 text-xs ${filter === id ? 'border-primary bg-primary text-primary-foreground' : 'bg-card'}`}>{label}</button>
                  ))}
                </div>
              )}
              {selected.length > 0 && (
                <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3">
                  <span className="text-sm">已选 {selected.length} 条</span>
                  <label className="sr-only" htmlFor="topic-dest">移到</label>
                  <select id="topic-dest" className="h-9 max-w-full rounded-lg border bg-background px-2 text-sm" value={dest} onChange={e => setDest(e.target.value)}>
                    <option value="">移到…</option>
                    {destinations.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                  <button type="button" disabled={busy || !dest} className="h-9 rounded-lg bg-primary px-3 text-sm text-primary-foreground disabled:opacity-50" onClick={() => {
                    const [topicId, sub] = dest.split('/')
                    void run({ op: 'move', items: selected, topicId, ...(sub ? { subId: sub } : {}) }, '已移动')
                  }}>移动</button>
                  <button type="button" disabled={busy} className="h-9 rounded-lg border px-3 text-sm disabled:opacity-50" onClick={() => void run({ op: 'confirm', items: selected }, '已确认')}>确认归类</button>
                </div>
              )}
              {list.loading ? <Skeleton className="h-48 rounded-2xl" /> : list.error ? <Failure text={list.error.message} onRetry={list.retry} /> : items.length ? (
                <ul className="divide-y rounded-2xl border">
                  {items.map(item => {
                    const key = keyOf(item)
                    return (
                      <li key={key} className="flex items-start gap-3 px-3 py-3">
                        <input type="checkbox" className="mt-1" aria-label={`选择 ${item.title}`} checked={picked.includes(key)} onChange={() => toggle(key)} />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            <span>{item.kind === 'knowledge' ? '精华' : '问答'}</span>
                            {item.status === 'pending' && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-900 dark:bg-amber-950 dark:text-amber-100">待确认{item.confidence != null ? ` · ${Math.round(item.confidence * 100)}%` : ''}</span>}
                            {item.locked && <span className="inline-flex items-center gap-1"><Check className="size-3" />人工锁定</span>}
                            {item.tags.map(tag => <span key={tag} className="rounded-full border px-2 py-0.5">{tag}</span>)}
                          </div>
                          <p className="mt-1 text-sm font-medium leading-6">{item.title}</p>
                          {item.excerpt && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{item.excerpt}</p>}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              ) : <StateView kind="no-results" title={mode === 'pending' ? '没有待确认的归类' : '这个文件夹还是空的'} description={mode === 'pending' ? '模型拿不准的内容会出现在这里。' : '换一个筛选，或者等新的问答归类进来。'} />}
              {total > 8 && (
                <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
                  <span>共 {total} 条 · 第 {page} / {pages} 页</span>
                  <span className="flex gap-2">
                    <button type="button" aria-label="上一页" disabled={page <= 1} className="inline-flex h-8 items-center rounded-lg border px-2 disabled:opacity-40" onClick={() => setPage(n => n - 1)}><ChevronLeft className="size-4" /></button>
                    <button type="button" aria-label="下一页" disabled={page >= pages} className="inline-flex h-8 items-center rounded-lg border px-2 disabled:opacity-40" onClick={() => setPage(n => n + 1)}><ChevronRight className="size-4" /></button>
                  </span>
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  )
}

function FolderBoard({ folders, onOpen }: { folders: Folder[]; onOpen: (id: string) => void }) {
  return (
    <>
      <ul data-layout="list" className="flex flex-col divide-y overflow-hidden rounded-2xl border md:hidden">
        {folders.map(folder => (
          <li key={folder.id}>
            <button type="button" className="flex w-full items-start gap-3 px-4 py-3 text-left" onClick={() => onOpen(folder.id)}>
              <FolderOpen className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0">
                <span className="block font-medium">{folder.name}</span>
                {folder.intro && <span className="mt-1 block line-clamp-2 text-sm text-muted-foreground">{folder.intro}</span>}
                <span className="mt-1 block font-mono text-xs text-muted-foreground">{counts(folder)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div data-layout="cards" className="hidden gap-4 md:grid md:grid-cols-2 xl:grid-cols-3">
        {folders.map(folder => (
          <button key={folder.id} type="button" onClick={() => onOpen(folder.id)} className="relative flex h-44 flex-col rounded-2xl border bg-card px-5 pt-8 pb-4 text-left">
            <span className="absolute top-0 left-4 -translate-y-1/2 rounded-t-lg bg-secondary px-3 py-1 font-mono text-[11px]">{folder.id}/</span>
            <span className="text-xl font-semibold">{folder.name}</span>
            {folder.intro && <span className="mt-2 line-clamp-2 text-sm text-muted-foreground">{folder.intro}</span>}
            <span className="mt-auto font-mono text-xs text-muted-foreground">{counts(folder)}</span>
          </button>
        ))}
      </div>
    </>
  )
}

function Catalog({ folders, busy, run }: { folders: Folder[]; busy: boolean; run: (body: unknown, done: string) => Promise<boolean> }) {
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [intro, setIntro] = useState('')
  const [parentId, setParentId] = useState('')
  const [mergeInto, setMergeInto] = useState<Record<string, string>>({})
  const shift = (folder: Folder, dir: -1 | 1) => {
    const ids = folders.map(item => item.id)
    const index = ids.indexOf(folder.id)
    const next = index + dir
    if (next < 0 || next >= ids.length) return
    ;[ids[index], ids[next]] = [ids[next], ids[index]]
    void run({ op: 'reorder', parentId: null, ids }, '顺序已更新')
  }
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-3">
        {folders.map((folder, index) => (
          <li key={folder.id} className="rounded-2xl border p-4">
            <form className="grid gap-3" onSubmit={e => {
              e.preventDefault()
              const data = new FormData(e.currentTarget)
              const nextName = String(data.get('name') ?? '')
              const nextIntro = String(data.get('intro') ?? '')
              void (async () => {
                if (nextName !== folder.name && !await run({ op: 'rename', id: folder.id, name: nextName }, '名称已更新')) return
                if (nextIntro !== folder.intro) await run({ op: 'intro', id: folder.id, intro: nextIntro }, '简介已更新')
              })()
            }}>
              <label className="text-xs text-muted-foreground">名称<input name="name" defaultValue={folder.name} maxLength={40} className="mt-1 h-9 w-full rounded-lg border bg-background px-3 text-sm text-foreground" /></label>
              <label className="text-xs text-muted-foreground">简介<textarea name="intro" defaultValue={folder.intro} maxLength={300} rows={2} className="mt-1 w-full rounded-lg border bg-background px-3 py-2 text-sm text-foreground" /></label>
              <div className="flex flex-wrap gap-2">
                <button type="submit" disabled={busy} className="h-9 rounded-lg bg-primary px-3 text-sm text-primary-foreground disabled:opacity-50">保存</button>
                <button type="button" disabled={busy || index === 0} className="h-9 rounded-lg border px-3 text-sm disabled:opacity-40" onClick={() => shift(folder, -1)}>上移</button>
                <button type="button" disabled={busy || index === folders.length - 1} className="h-9 rounded-lg border px-3 text-sm disabled:opacity-40" onClick={() => shift(folder, 1)}>下移</button>
              </div>
            </form>
            {folder.children.length > 1 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {folder.children.map((child, childIndex) => (
                  <span key={child.id} className="inline-flex items-center gap-1 rounded-full border px-2 py-1 text-xs">
                    {child.name}
                    <button type="button" aria-label={`${child.name} 上移`} disabled={busy || childIndex === 0} className="disabled:opacity-30" onClick={() => {
                      const ids = folder.children.map(item => item.id)
                      ;[ids[childIndex - 1], ids[childIndex]] = [ids[childIndex], ids[childIndex - 1]]
                      void run({ op: 'reorder', parentId: folder.id, ids }, '子文件夹顺序已更新')
                    }}>↑</button>
                    <button type="button" aria-label={`${child.name} 下移`} disabled={busy || childIndex === folder.children.length - 1} className="disabled:opacity-30" onClick={() => {
                      const ids = folder.children.map(item => item.id)
                      ;[ids[childIndex + 1], ids[childIndex]] = [ids[childIndex], ids[childIndex + 1]]
                      void run({ op: 'reorder', parentId: folder.id, ids }, '子文件夹顺序已更新')
                    }}>↓</button>
                  </span>
                ))}
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <label className="text-xs text-muted-foreground">合并到
                <select aria-label={`把${folder.name}合并到`} className="ml-2 h-9 rounded-lg border bg-background px-2 text-sm text-foreground" value={mergeInto[folder.id] ?? ''} onChange={e => setMergeInto(current => ({ ...current, [folder.id]: e.target.value }))}>
                  <option value="">选择文件夹</option>
                  {folders.filter(item => item.id !== folder.id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              <button type="button" disabled={busy || !mergeInto[folder.id]} className="h-9 rounded-lg border px-3 text-sm disabled:opacity-40" onClick={() => void run({ op: 'merge', from: folder.id, into: mergeInto[folder.id] }, '已合并')}>合并</button>
            </div>
          </li>
        ))}
      </ul>
      <form className="grid gap-3 rounded-2xl border p-4" onSubmit={e => { e.preventDefault(); void run({ op: 'create', id, name, intro, ...(parentId ? { parentId } : {}) }, '文件夹已添加').then(ok => { if (ok) { setId(''); setName(''); setIntro(''); setParentId('') } }) }}>
        <p className="flex items-center gap-2 text-sm font-medium"><Plus className="size-4" />新文件夹</p>
        <label className="text-xs text-muted-foreground">英文 id<input value={id} onChange={e => setId(e.target.value)} pattern="[a-z0-9-]{1,40}" required className="mt-1 h-9 w-full rounded-lg border bg-background px-3 text-sm text-foreground" /></label>
        <label className="text-xs text-muted-foreground">名称<input value={name} onChange={e => setName(e.target.value)} maxLength={40} required className="mt-1 h-9 w-full rounded-lg border bg-background px-3 text-sm text-foreground" /></label>
        <label className="text-xs text-muted-foreground">简介<textarea value={intro} onChange={e => setIntro(e.target.value)} maxLength={300} rows={2} className="mt-1 w-full rounded-lg border bg-background px-3 py-2 text-sm text-foreground" /></label>
        <label className="text-xs text-muted-foreground">放在
          <select className="mt-1 h-9 w-full rounded-lg border bg-background px-2 text-sm text-foreground" value={parentId} onChange={e => setParentId(e.target.value)}>
            <option value="">一级话题</option>
            {folders.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
          </select>
        </label>
        <button type="submit" disabled={busy} className="h-9 w-fit rounded-lg bg-primary px-3 text-sm text-primary-foreground disabled:opacity-50">添加</button>
      </form>
    </div>
  )
}

function SubChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" onClick={onClick} className={`h-8 shrink-0 rounded-full border px-3 text-xs ${active ? 'border-primary bg-primary text-primary-foreground' : 'bg-card'}`}>{children}</button>
}
function SubRow({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" onClick={onClick} className={`rounded-xl px-3 py-2 text-left text-sm ${active ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}>{children}</button>
}
/** The 分类表 tab edits the loaded folders, so a failed load (a 503 included) must show the error
 * and a retry, never an empty table that reads as "no folders yet" (#1216). */
export function CatalogGate({ loading, error, onRetry, children }: { loading: boolean; error?: { message: string }; onRetry: () => void; children: ReactNode }) {
  if (loading) return <Skeleton className="h-64 rounded-2xl" />
  if (error) return <Failure text={error.message} onRetry={onRetry} />
  return <>{children}</>
}
function Failure({ text, onRetry }: { text: string; onRetry: () => void }) {
  return <p role="alert" className="rounded-xl border p-4 text-sm">{text}<button type="button" className="ml-2 underline" onClick={onRetry}>重试</button></p>
}
