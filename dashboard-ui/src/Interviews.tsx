import { useEffect, useState } from 'react'
import { BookOpen, ArrowLeft, Copy, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from './components/ui/button'
import { Card, CardContent } from './components/ui/card'
import { Input } from './components/ui/input'
import { Skeleton } from './components/ui/skeleton'
import { hasItems } from './api'
import { useResource } from './use-resource'
type Interview = { id: string; title: string; company: string; role: string; round: string; date: string; questions: string[]; reverseQuestions: string[]; experience: string[] }
type Results = { items: Interview[]; total: number; companies?: string[]; roles?: string[] }
async function copyLink() {
  try { await navigator.clipboard.writeText(location.href); toast.success('链接已复制') }
  catch {
    // Clipboard API can be unavailable in embedded browsers. Keep a selectable link.
    toast.error('复制受限，请复制页面上的链接')
    return false
  }
  return true
}
export default function Interviews() {
  const [copyFallback, setCopyFallback] = useState(false)
  const [id, setId] = useState(() => new URLSearchParams(location.search).get('id') ?? '')
  const [q, setQ] = useState(''), [draft, setDraft] = useState(''), [company, setCompany] = useState(''), [role, setRole] = useState(''), [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  useEffect(() => { const change = () => setId(new URLSearchParams(location.search).get('id') ?? ''); window.addEventListener('popstate', change); return () => window.removeEventListener('popstate', change) }, [])
  const params = new URLSearchParams(id ? { id } : { q, company, role, page: String(page) })
  const result = useResource<Results>(`/api/public/interviews?${params}`, { publicOnly: true, revision, cache: 'no-store', validate: hasItems })
  const { data, loading } = result
  const error = result.error ? result.error.status === 404 ? '面经不存在、已撤回或栏目暂未开放。' : result.error.message : ''
  const open = (next: string) => { history.pushState(null, '', next ? `/interviews?id=${next}` : '/interviews'); setId(next); window.scrollTo(0, 0) }
  return <section className="min-w-0">
    <div className="page-intro"><div className="eyebrow"><span className="short-rule" />INTERVIEW EXPERIENCES</div><h1>面经</h1><p>留下真实的问题，也留下一份准备的方向。</p></div>
    <p className="text-sm text-muted-foreground leading-7 mb-6">匿名投稿 · 自动整理与审核后公开。未知信息不补写，审核不代表事实核验。</p>
    <details className="rounded-lg border p-4 mb-6 text-sm leading-7"><summary className="cursor-pointer font-medium">如何投稿与撤回</summary><p>在已准入的 QQ 群或已授权私信中，直接发送“投稿公开面经：”并附上本人愿意公开的文字。审核通过会自动匿名公开；失败或不确定保持隐藏。最多 12000 字，每人每 24 小时 3 次，仅支持文字。</p><p>请提前移除姓名、联系方式、身份线索与秘密。用“查询我的面经”查看状态，用“撤回我的面经 ID”撤回原聊天中的投稿。也可联系管理员处理。</p></details>
    {id ? <Button variant="outline" className="mb-6" onClick={() => open('')}><ArrowLeft className="size-4" />返回面经列表</Button> : <div className="space-y-3 mb-6">
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); setQ(draft.trim()); setPage(1) }}><Input aria-label="搜索面经" placeholder="搜索面试问题、公司或岗位" maxLength={120} value={draft} onChange={e => setDraft(e.target.value)} /><Button type="submit">搜索</Button></form>
      <div className="flex flex-wrap gap-2 items-center"><select aria-label="筛选公司" className="border rounded-md bg-background text-foreground px-3 py-2 text-sm max-w-full" value={company} onChange={e => { setCompany(e.target.value); setPage(1) }}><option value="">全部公司</option>{data?.companies?.map(v => <option key={v}>{v}</option>)}</select><select aria-label="筛选岗位" className="border rounded-md bg-background text-foreground px-3 py-2 text-sm max-w-full" value={role} onChange={e => { setRole(e.target.value); setPage(1) }}><option value="">全部岗位</option>{data?.roles?.map(v => <option key={v}>{v}</option>)}</select><Button variant="ghost" onClick={() => { setDraft(''); setQ(''); setCompany(''); setRole(''); setPage(1) }}>清除筛选</Button><Button variant="ghost" size="icon" aria-label="刷新面经" onClick={() => setRevision(v => v + 1)}><RefreshCw className="size-4" /></Button></div>
    </div>}
    {loading ? <div aria-label="面经加载中" className="space-y-4"><Skeleton className="h-32" /><Skeleton className="h-32" /></div> : error ? <div role="alert" className="border rounded-lg p-6"><p>{error}</p><Button className="mt-4" variant="outline" onClick={result.retry}>重试</Button></div> : <>
      {result.refreshError && <div role="status" className="border rounded-lg p-4 mb-4 text-sm">刷新失败：{result.refreshError.message}。当前显示上次成功加载的内容。<Button variant="link" size="sm" className="h-auto p-0 ml-2" onClick={result.retry}>重试</Button></div>}
      {!data?.items.length ? <div className="empty-state"><BookOpen className="size-7 text-muted-foreground mb-4" /><h2 className="font-medium">{q || company || role ? '没有匹配的面经' : '还没有公开面经'}</h2><p className="text-sm text-muted-foreground mt-2">{q || company || role ? '试试其他关键词，或清除筛选。' : '真实投稿通过审核后，会出现在这里。'}</p></div> : <div className="grid gap-4">{data.items.map(item => <Card key={item.id}><CardContent className="p-5 sm:p-7 min-w-0 break-words"><div className="text-xs text-muted-foreground mb-3">匿名投稿</div>{id ? <h2 className="text-xl font-semibold mb-4">{item.title || '面试经历'}</h2> : <a className="text-lg font-semibold hover:underline" href={`/interviews?id=${item.id}`} onClick={e => { if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); open(item.id) } }}>{item.title || '面试经历'}</a>}<dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm my-4">{[['公司',item.company],['岗位',item.role],['轮次',item.round],['日期',item.date]].map(([label,value]) => <div key={label}><dt className="text-muted-foreground text-xs mb-1">{label}</dt><dd>{value || '未注明'}</dd></div>)}</dl>
      {id ? <>{[['面试问题',item.questions],['反问',item.reverseQuestions],['经验与补充',item.experience]].map(([label,items]) => (items as string[]).length > 0 && <section key={label as string} className="mt-7"><h3 className="font-semibold mb-3">{label}</h3><ol className="list-decimal pl-5 space-y-3 leading-7 text-sm">{(items as string[]).map((text,i) => <li className="whitespace-pre-wrap" key={i}>{text}</li>)}</ol></section>)}<Button variant="outline" className="mt-7" onClick={() => { void copyLink().then(ok => setCopyFallback(!ok)) }}><Copy className="size-4" />复制面经链接</Button>{copyFallback && <Input className="mt-3" aria-label="面经链接" readOnly value={location.href} onFocus={e => e.target.select()} />}</> : <p className="line-clamp-3 text-sm leading-7 text-muted-foreground">{item.questions.join('；')}</p>}
      </CardContent></Card>)}</div>}
      {!id && !!data?.total && <div className="flex items-center justify-between gap-2 mt-6 text-xs text-muted-foreground"><span>共 {data.total} 篇 · 第 {page} 页</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>上一页</Button><Button variant="outline" size="sm" disabled={page * 15 >= data.total} onClick={() => setPage(p => p + 1)}>下一页</Button></div></div>}
    </>}
  </section>
}
