import { useEffect, useId, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, MessageCircle, RefreshCw, Send, SquareArrowOutUpRight } from 'lucide-react'
import { SafeText } from '@/components/site/SafeText'
import { Mascot } from '@/components/site/Mascot'
import { Button } from '@/components/ui/button'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import { beijingTime, excerpt } from './present'
import { LoginCtaLink } from './LoginCtaLink'
import { accountChanged, useAccount } from './use-account'
import { AccountGate } from './AccountGate'
import { CommunitySource } from './CommunitySource'
import { SupportReport } from './SupportReport'

type Item = { id: string; postId: string; question: string; answer: string; body: string; replyCount: number; createdAt: string; updatedAt: string }
type Detail = { discussion: Item & { questionId: string }; posts: Array<{ id: string; parentId: string | null; body: string; createdAt: string }> }

export function CommunityPage({ id }: { id: string }) {
  const sourceId = new URLSearchParams(location.search).get('sourceId') || ''
  return id ? <DiscussionDetail key={id} id={id} /> : sourceId ? <CommunitySource key={sourceId} sourceId={sourceId} /> : <DiscussionList />
}

function DiscussionList() {
  const [page, setPage] = useState(1)
  const res = useResource<{ items: Item[]; total: number }>(`/api/public/discussions?page=${page}&pageSize=20`, { publicOnly: true, validate: hasItems })
  const pages = Math.max(1, Math.ceil((res.data?.total ?? 0) / 20))
  return <div className="mx-auto flex w-full max-w-210 flex-col gap-7">
    <header className="flex flex-col gap-2"><h1 className="font-heading text-[42px]">社区讨论</h1><p className="text-base leading-relaxed text-muted-foreground">看看大家对公开问答的补充、质疑和经验。登录后可以发言，审核通过后会和大家见面。</p></header>
    {res.loading && !res.data ? <p className="text-muted-foreground">加载讨论中…</p> : res.error || res.refreshError ? <div className="flex flex-col gap-3 rounded-xl border p-6"><p className="text-destructive">讨论暂时无法加载。</p><Button variant="outline" onClick={res.retry}><RefreshCw className="size-4" />重试</Button></div> : res.data?.items.length ? <><div className="flex flex-col gap-4">{res.data.items.map(item => <a key={item.id} href={`/community?id=${encodeURIComponent(item.id)}`} className="flex flex-col gap-3 rounded-[18px] border bg-card p-5 text-foreground no-underline transition-colors hover:border-foreground/30"><div className="flex items-center gap-2 text-xs text-muted-foreground"><MessageCircle className="size-4" />{item.replyCount} 条回复 · {beijingTime(item.updatedAt || item.createdAt)}</div><p className="font-semibold leading-relaxed">{item.body}</p><p className="line-clamp-2 text-sm text-muted-foreground">围绕：{item.question}</p></a>)}</div><nav aria-label="社区讨论分页" className="flex items-center justify-between border-t pt-4"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}><ChevronLeft className="size-4" />上一页</Button><span className="text-sm text-muted-foreground">第 {page} / {pages} 页</span><Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>下一页<ChevronRight className="size-4" /></Button></nav></> : <p className="rounded-xl border p-6 text-muted-foreground">还没有公开讨论。可以先从答案页发起一条。</p>}
  </div>
}

function DiscussionDetail({ id }: { id: string }) {
  const res = useResource<Detail>(`/api/public/discussions?id=${encodeURIComponent(id)}`, { publicOnly: true, validate: (value): value is Detail => !!value && Array.isArray((value as Detail).posts) })
  const account = useAccount()
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [failed, setFailed] = useState(false)
  const fieldId = useId()
  const draftKey = `qqbot.discussionDraft:${id}`
  useEffect(() => { try { setBody(sessionStorage.getItem(draftKey) || '') } catch { /* storage may be disabled */ } }, [draftKey])
  const changeBody = (text: string) => {
    setBody(text)
    try { if (text) sessionStorage.setItem(draftKey, text); else sessionStorage.removeItem(draftKey) } catch { /* keep the in-memory draft */ }
  }
  const submit = async () => {
    if (!body.trim() || busy) return
    setBusy(true); setMessage(''); setFailed(false)
    try {
      const response = await fetch(`/api/discussions/${encodeURIComponent(id)}/replies`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: body.trim() }) })
      if (response.status === 401) { accountChanged(); setFailed(true); setMessage('本次提交未通过登录验证，已重新检查登录状态。草稿已保留，请重试。'); return }
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : '提交失败，请稍后重试。')
      changeBody('')
      setMessage('已提交，审核通过后会出现在这条讨论中。')
    } catch (error) {
      setFailed(true)
      setMessage(error instanceof Error ? error.message : '网络连接失败，请稍后重试。')
    } finally { setBusy(false) }
  }
  const [moderating, setModerating] = useState(''), [moderationNote, setModerationNote] = useState('')
  const withdraw = async (postId: string) => {
    if (!account.me?.isAdmin || moderating) return
    setModerating(postId); setModerationNote('')
    try {
      const response = await fetch('/api/public-review', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'discussion_post', id: postId, action: 'withdraw' }) })
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || '下线失败，请稍后重试。') }
      setModerationNote('已下线，公开页面将不再显示这条发言。'); res.retry()
    } catch (error) { setModerationNote(error instanceof Error ? error.message : '下线失败，请稍后重试。') }
    finally { setModerating('') }
  }
  return <div className="mx-auto flex w-full max-w-210 flex-col gap-6">
    <a href="/community" className="flex items-center gap-2 text-sm text-link"><ArrowLeft className="size-4" />社区讨论</a>
    {res.loading ? <p className="text-muted-foreground">加载讨论中…</p> : res.error || res.refreshError || !res.data ? <div className="flex flex-col items-start gap-3"><p className="text-muted-foreground">这条讨论暂时不可见。</p><Button variant="outline" onClick={res.retry}><RefreshCw className="size-4" />重新加载讨论</Button></div> : <>
      <header className="flex flex-col gap-2"><p className="text-xs font-medium text-muted-foreground">公开讨论 · 审核后发布</p><h1 className="font-heading text-2xl leading-snug sm:text-3xl">{excerpt(res.data.discussion.question, 70)}</h1></header>
      <section aria-label="讨论来源" className="flex flex-col gap-4 rounded-[20px] border bg-secondary/30 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-sm font-semibold">{res.data.discussion.answer ? '原始问答' : '原始发言'}</h2><a href={`/discussions?${new URLSearchParams({ id: res.data.discussion.questionId })}`} className="hit-area inline-flex items-center gap-1.5 text-sm text-link"><SquareArrowOutUpRight className="size-4" />打开原始讨论</a></div>
        <div className="flex flex-row-reverse items-start gap-3"><span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-bold">群</span><div className="flex min-w-0 max-w-[90%] flex-col items-end gap-1.5"><span className="text-xs text-muted-foreground">群友 · 原始发言</span><div className="prose-roomy rounded-[16px_4px_16px_16px] border bg-card px-4 py-3 text-sm leading-relaxed"><SafeText text={res.data.discussion.question} /></div></div></div>
        {res.data.discussion.answer && <div className="flex items-start gap-3"><Mascot mood="calm" size={32} /><div className="flex min-w-0 flex-1 flex-col gap-1.5"><span className="text-xs text-muted-foreground">夹夹 · 原回答</span><div className="rounded-[4px_16px_16px_16px] bg-sky-soft px-4 py-3 text-sm leading-relaxed"><SafeText text={excerpt(res.data.discussion.answer, 160)} />{res.data.discussion.answer.length > 160 && <details className="mt-3 border-t pt-3"><summary className="cursor-pointer text-link">展开完整回答</summary><div className="prose-roomy mt-3"><SafeText text={res.data.discussion.answer} /></div></details>}</div></div></div>}
      </section>
      <section aria-label="讨论帖子" className="overflow-hidden rounded-[20px] border bg-card">
        <article aria-label="讨论主帖" className="flex gap-3 p-4 sm:gap-4 sm:p-6"><span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-secondary"><MessageCircle className="size-4 text-muted-foreground" /></span><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><div className="flex items-center gap-2"><strong className="text-sm text-foreground">社区成员</strong><span className="rounded-md bg-sky-soft px-2 py-1 text-foreground">主帖</span></div><span>{beijingTime(res.data.discussion.createdAt)}</span></div><div className="prose-roomy mt-4 text-[15px] leading-relaxed"><SafeText text={res.data.discussion.body} /></div>{account.me?.isAdmin && <Button variant="outline" size="sm" className="mt-3" disabled={!!moderating} onClick={() => void withdraw(res.data!.discussion.postId)}>下线主帖</Button>}</div></article>
        <div className="flex items-center justify-between border-y bg-secondary/30 px-4 py-3 sm:px-6"><h2 className="text-sm font-semibold">回复</h2><span className="text-xs text-muted-foreground">{res.data.posts.filter(post => post.id !== res.data!.discussion.postId).length} 条公开回复</span></div>
        <ol aria-label="公开回复" className="divide-y">{res.data.posts.filter(post => post.id !== res.data!.discussion.postId).map((post, index) => <li key={post.id}><article className="flex gap-3 p-4 sm:gap-4 sm:p-6"><span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-semibold">{index + 1}</span><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><strong className="text-sm text-foreground">社区成员</strong><span>#{index + 1} · {beijingTime(post.createdAt)}</span></div><div className="prose-roomy mt-3 text-[15px] leading-relaxed"><SafeText text={post.body} /></div>{account.me?.isAdmin && <Button variant="outline" size="sm" className="mt-3" disabled={!!moderating} onClick={() => void withdraw(post.id)}>下线回复</Button>}</div></article></li>)}</ol>
        {res.data.posts.length <= 1 && <p className="px-6 py-5 text-sm text-muted-foreground">还没有公开回复，欢迎补充你的看法。</p>}
      </section>
      <section className="flex flex-col gap-3 rounded-[20px] border bg-card p-5"><label htmlFor={fieldId} className="text-sm font-semibold">参与讨论</label><p className="text-sm text-muted-foreground">和其他读者一起讨论；提交内容会先审核，通过后所有人可见。每日最多提交 5 条，按北京时间每日 00:00 重置。注销账号不会自动删除已公开的发言，内容仍以“社区成员”展示；如需撤回，请通过反馈申请。</p><AccountGate account={account} login={<LoginCtaLink source="answer_followup" href={`/login?${new URLSearchParams({ next: `/community?id=${id}` })}`} className="inline-flex h-9 w-fit items-center rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground no-underline">登录后参与讨论</LoginCtaLink>}><textarea id={fieldId} value={body} onChange={e => changeBody(e.target.value)} maxLength={2000} rows={4} placeholder="写下你的补充或疑问…" className="rounded-xl border bg-background p-3 text-sm outline-none focus:ring-2" /><Button onClick={submit} disabled={!body.trim() || busy} className="self-start"><Send className="size-4" />{busy ? '提交中…' : '提交审核'}</Button></AccountGate>{message && <p role={failed ? 'alert' : 'status'} className={failed ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>{message}</p>}</section>
      <section aria-label="讨论反馈" className="border-t pt-4"><h2 className="text-sm font-semibold">反馈与内容管理</h2><p className="mt-2 text-sm text-muted-foreground">发言提交后暂不支持编辑。如需举报或申请撤回，可在反馈中说明原因，交由管理员核实处理。</p><AccountGate account={account} login={<LoginCtaLink source="answer_followup" href={`/login?${new URLSearchParams({ next: `/community?id=${id}` })}`} className="hit-area mt-2 inline-flex text-sm text-link">登录后反馈</LoginCtaLink>}><SupportReport key={id} signedIn={true} isAdmin={!!account.me?.isAdmin} loginHref="/login" triggerLabel="举报或申请撤回" initialDescription={`社区讨论反馈\n讨论：${location.origin}/community?${new URLSearchParams({ id })}\n主帖：${res.data.discussion.postId}\n请说明举报或申请撤回的原因：`} /></AccountGate></section>
    </>}
    {moderationNote && <p role="status" className="text-sm text-muted-foreground">{moderationNote}</p>}
  </div>
}
