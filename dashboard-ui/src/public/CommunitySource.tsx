import { useEffect, useId, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, MessageCircle, RefreshCw, Send } from 'lucide-react'
import { SafeText } from '@/components/site/SafeText'
import { Mascot } from '@/components/site/Mascot'
import { Button } from '@/components/ui/button'
import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import type { Conversation, PageData } from '@/types'
import { AccountGate } from './AccountGate'
import { accountChanged, useAccount } from './use-account'
import { LoginCtaLink } from './LoginCtaLink'
import { beijingTime } from './present'
import { navigate } from './router'
import { qaHref } from './route'

type Thread = { id: string; body: string; replyCount: number; createdAt: string }

/** A public continuation belongs in the community, including before its first approved post. */
export function CommunitySource({ sourceId }: { sourceId: string }) {
  const [page, setPage] = useState(1)
  const source = useResource<PageData<Conversation>>(/^[0-9a-f]{24}$/.test(sourceId) ? `/api/public/conversations?${new URLSearchParams({ id: sourceId })}` : null, { publicOnly: true, validate: hasItems, initialCache: false })
  const item = source.data?.items.find(item => item.id === sourceId || (item.kind === 'qa' && item.answer.id === sourceId))
  const supported = item?.kind === 'qa' || (item?.kind === 'standalone' && item.message.role === 'user')
  const target: Record<string, string> | null = supported ? item.kind === 'qa' ? { answerId: item.answer.id } : { sourceId: item.message.id } : null
  const threads = useResource<{ items: Thread[]; total: number; page: number; pageSize: number }>(target ? `/api/public/discussions?${new URLSearchParams({ ...target, page: String(page), pageSize: '20' })}` : null, { publicOnly: true, validate: hasItems, initialCache: false })
  const threadsError = threads.error || threads.refreshError
  const only = !threads.busy && !threads.loading && !threadsError && threads.data?.total === 1 ? threads.data.items[0]?.id : undefined
  useEffect(() => {
    let active = true
    if (only && !threadsError) queueMicrotask(() => { if (active) navigate(`/community?id=${encodeURIComponent(only)}`, { replace: true }) })
    return () => { active = false }
  }, [only, threadsError])
  const account = useAccount()
  const [body, setBody] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [failed, setFailed] = useState(false)
  const fieldId = useId(), path = `/community?${new URLSearchParams({ sourceId })}`, draftKey = `qqbot.communitySourceDraft:${sourceId}`
  useEffect(() => { try { setBody(sessionStorage.getItem(draftKey) || '') } catch { /* retain in memory */ } }, [draftKey])
  const changeBody = (text: string) => { setBody(text); try { if (text) sessionStorage.setItem(draftKey, text); else sessionStorage.removeItem(draftKey) } catch { /* retain in memory */ } }
  const submit = async () => {
    if (!target || !body.trim() || busy) return
    setBusy(true); setMessage(''); setFailed(false)
    try {
      const response = await fetch('/api/discussions', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...target, ...(item?.kind === 'qa' ? { questionId: item.id } : {}), body: body.trim() }) })
      if (response.status === 401) { accountChanged(); setFailed(true); setMessage('本次提交未通过登录验证，已重新检查登录状态。草稿已保留，请重试。'); return }
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : '提交失败，请稍后重试。')
      changeBody(''); setMessage('已提交审核，通过后会出现在社区讨论中。')
    } catch (error) { setFailed(true); setMessage(error instanceof Error ? error.message : '网络连接失败，请稍后重试。') } finally { setBusy(false) }
  }
  const composer = <section aria-label="发起社区讨论" className="flex flex-col gap-3 rounded-[20px] border bg-card p-5"><label htmlFor={fieldId} className="font-semibold">说说你的看法</label><p className="text-sm leading-relaxed text-muted-foreground">和其他读者一起讨论。发言先审核，通过后所有人都能看到和回复。每日最多提交 5 条，按北京时间每日 00:00 重置。注销账号不会自动删除已公开的发言，内容仍以“社区成员”展示；如需撤回，请通过反馈申请。</p><AccountGate account={account} login={<LoginCtaLink source="answer_followup" href={`/login?${new URLSearchParams({ next: path })}`} className="hit-area self-start text-sm text-link">登录后参与社区讨论</LoginCtaLink>}><textarea id={fieldId} value={body} onChange={e => changeBody(e.target.value)} maxLength={2000} rows={5} placeholder="写下你的补充或疑问…" className="rounded-xl border bg-background p-3 text-sm outline-none focus:ring-2" /><Button onClick={submit} disabled={!body.trim() || busy} className="self-start"><Send className="size-4" />{busy ? '提交中…' : '提交审核'}</Button></AccountGate>{message && <p role={failed ? 'alert' : 'status'} className={failed ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>{message}</p>}</section>
  return <div className="mx-auto flex w-full max-w-210 flex-col gap-6">
    <a href="/community" className="hit-area flex items-center gap-2 text-sm text-link"><ArrowLeft className="size-4" />社区讨论</a>
    {source.loading ? <p role="status">正在加载讨论来源…</p> : source.error || source.refreshError || !supported ? <div className="flex flex-col items-start gap-3"><p role="status" className="text-sm text-muted-foreground">这条讨论来源暂时不可用。</p><Button variant="outline" onClick={source.retry}><RefreshCw className="size-4" />重新加载</Button></div> : <>
      <header className="flex flex-col gap-3"><p className="text-xs text-muted-foreground">社区讨论 · {item.kind === 'qa' ? '围绕公开问答' : '围绕公开发言'}</p><h1 className="font-heading text-2xl leading-snug sm:text-3xl">继续讨论</h1><a href={item.kind === 'qa' ? qaHref(item.id, item.path) : `/discussions?${new URLSearchParams({ id: sourceId })}`} className="hit-area self-start text-sm text-link">查看原始讨论 →</a></header>
      <section aria-label={item.kind === 'qa' ? '原始问答对话' : '原始群友发言'} className="flex flex-col gap-5 rounded-[20px] bg-secondary/30 p-4 sm:p-6">
        <h2 className="text-sm font-semibold">讨论来源</h2>
        {item.kind === 'qa' ? <>
          <div aria-label="群友提问" className="flex flex-row-reverse items-start gap-3">
            <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-bold">{(item.question.speaker || '群友').slice(0, 1)}</span>
            <div className="flex min-w-0 max-w-[88%] flex-col items-end gap-1.5">
              <span className="text-xs text-muted-foreground">{item.question.speaker || '群友'} · 原始提问</span>
              <div className="prose-roomy rounded-[16px_4px_16px_16px] border bg-card px-4 py-3 text-sm leading-relaxed"><SafeText text={item.question.text} /></div>
            </div>
          </div>
          <div aria-label="夹夹回答" className="flex items-start gap-3">
            <Mascot mood="calm" size={36} />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span className="text-xs text-muted-foreground">夹夹 · 原始回答</span>
              <div className="prose-roomy rounded-[4px_16px_16px_16px] bg-sky-soft px-4 py-3 text-sm leading-relaxed"><SafeText text={item.answer.text} /></div>
            </div>
          </div>
        </> : <div aria-label="群友发言" className="flex flex-row-reverse items-start gap-3">
          <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-bold">{(item.message.speaker || '群友').slice(0, 1)}</span>
          <div className="flex min-w-0 max-w-[88%] flex-col items-end gap-1.5">
            <span className="text-xs text-muted-foreground">{item.message.speaker || '群友'} · 原始发言</span>
            <div className="prose-roomy rounded-[16px_4px_16px_16px] border bg-card px-4 py-3 text-sm leading-relaxed"><SafeText text={item.message.text} /></div>
          </div>
        </div>}
      </section>
      {threads.loading || threads.busy ? <p role="status">正在查找相关社区讨论…</p> : threadsError ? <div className="flex flex-col items-start gap-3"><p role="status" className="text-sm text-muted-foreground">社区讨论暂时无法加载。</p><Button variant="outline" onClick={threads.retry}><RefreshCw className="size-4" />重新加载讨论</Button></div> : only ? <p role="status">正在打开已有社区讨论…</p> : <>
        {!!threads.data?.items.length && <section aria-label="相关社区讨论" className="flex flex-col gap-3"><h2 className="font-semibold">选择一条讨论继续参与</h2>{threads.data.items.map(thread => <a key={thread.id} href={`/community?id=${encodeURIComponent(thread.id)}`} className="flex flex-col gap-2 rounded-2xl border bg-card p-5 text-foreground no-underline hover:border-foreground/30"><p className="font-medium leading-relaxed">{thread.body}</p><span className="flex items-center gap-2 text-xs text-muted-foreground"><MessageCircle className="size-4" />{thread.replyCount} 条回复 · {beijingTime(thread.createdAt)}</span></a>)}{(threads.data.total ?? 0) > 20 && <nav aria-label="相关讨论分页" className="flex items-center justify-between border-t pt-3"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(value => value - 1)}><ChevronLeft className="size-4" />上一页</Button><span className="text-sm text-muted-foreground">第 {page} / {Math.ceil(threads.data.total / 20)} 页</span><Button variant="outline" size="sm" disabled={page >= Math.ceil(threads.data.total / 20)} onClick={() => setPage(value => value + 1)}>下一页<ChevronRight className="size-4" /></Button></nav>}</section>}
        {threads.data?.items.length ? <details className="rounded-2xl border p-4"><summary className="cursor-pointer text-sm text-link">发起另一条讨论</summary><div className="mt-4">{composer}</div></details> : composer}
      </>}
    </>}
  </div>
}
