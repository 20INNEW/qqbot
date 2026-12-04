import { useEffect, useState, type ReactNode } from 'react'
import { Loader2, Mail, MailCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Mascot } from '@/components/site/Mascot'
import { MAIL_LABEL, mailState, shownKinds, unsubscribeParams, type MailKind, type MailState } from './mail-settings'

const PATH = '/api/workspace/mail'
const post = (path: string, body: unknown) => fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/** The account's mail state; `available` alone for a visitor (401 with that field). Null while loading or when the route is not here. */
function useMailState() {
  const [state, setState] = useState<MailState | null>(null)
  const [visitorAvailable, setVisitorAvailable] = useState(false)
  useEffect(() => {
    let live = true
    fetch(PATH, { credentials: 'same-origin' }).then(async r => {
      const body = await r.json().catch(() => null)
      if (!live) return
      if (r.ok) setState(mailState(body))
      else if (r.status === 401) setVisitorAvailable(body?.available === true)
    }).catch(() => {})
    return () => { live = false }
  }, [])
  return { state, setState, visitorAvailable }
}

function MailRow({ kind, on, busy, onToggle }: { kind: MailKind; on: boolean; busy: boolean; onToggle: () => void }) {
  const label = MAIL_LABEL[kind]
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t pt-4 first:border-t-0 first:pt-0">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-sky-soft">{on ? <MailCheck className="size-5" /> : <Mail className="size-5" />}</span>
      <div className="flex flex-[1_1_260px] flex-col gap-0.5">
        <span className="text-[16px] font-bold">{label.title}</span>
        <span className="text-sm leading-relaxed text-muted-foreground">{on ? label.on : label.off}</span>
      </div>
      <button type="button" role="switch" aria-checked={on} aria-label={label.title} disabled={busy} onClick={onToggle}
        className={`flex h-11 min-w-20 items-center justify-center gap-2 rounded-2xl px-5 text-[15px] font-bold ${on ? 'border bg-card text-foreground' : 'bg-primary text-primary-foreground'} disabled:opacity-60`}>
        {busy && <Loader2 className="size-4 animate-spin" />}{on ? '关闭' : '开启'}
      </button>
    </div>
  )
}

async function save(kind: MailKind, on: boolean): Promise<MailState | null> {
  try {
    const r = await post(PATH, { [kind]: on })
    const next = r.ok ? mailState(await r.json()) : null
    if (!next) { toast.error('没有保存成功，请稍后再试'); return null }
    toast.success(on ? `已开启：${MAIL_LABEL[kind].title}` : `已关闭：${MAIL_LABEL[kind].title}`)
    return next
  } catch { toast.error('没有保存成功，请稍后再试'); return null }
}

/** Workspace and account settings (#1035): both mails, off until the reader turns them on, one click either way. Hidden
 * while sending is off, except a mail the reader already turned on, so it can still be turned off. */
export function MailSettingsCard({ className = '' }: { className?: string }) {
  const { state, setState } = useMailState()
  const [busy, setBusy] = useState<MailKind | null>(null)
  const kinds = shownKinds(state)
  if (!state || !kinds.length) return null
  const toggle = async (kind: MailKind) => {
    if (busy) return
    setBusy(kind)
    const next = await save(kind, !state[kind])
    if (next) setState(next)
    setBusy(null)
  }
  return (
    <section className={`flex flex-col gap-4 rounded-[24px] border bg-card px-7 py-6 ${className}`}>
      <div className="flex flex-col gap-1">
        <span className="font-heading text-[22px]">邮件</span>
        <span className="text-sm text-muted-foreground">只发你开启的邮件，发到登录邮箱。登录邮件不受影响。</span>
      </div>
      {kinds.map(kind => <MailRow key={kind} kind={kind} on={state[kind]} busy={busy === kind} onToggle={() => void toggle(kind)} />)}
    </section>
  )
}

/** 更新公告 page (#1035): the release mail's switch for a signed-in reader, a login link for a visitor. `fallback`
 * shows while the mail is not offered here (sending off, or the route not on this site yet). */
export function ReleaseMailOffer({ fallback, loginHref }: { fallback: ReactNode; loginHref: string }) {
  const { state, setState, visitorAvailable } = useMailState()
  const [busy, setBusy] = useState(false)
  const shown = shownKinds(state).includes('release')
  if (!shown && !visitorAvailable) return <>{fallback}</>
  const box = 'flex max-w-3xl flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl bg-sky-soft px-4 py-3 text-[15px] leading-7'
  if (!state) return (
    <p className={box}>
      <Mail className="size-4 shrink-0" />
      <span className="flex-[1_1_260px] text-muted-foreground">想在每次发版时收到这份公告？登录后可以开启「新版本公告」邮件，随时一键退订。</span>
      <a href={loginHref} className="font-bold text-link">登录后开启</a>
    </p>
  )
  const on = state.release
  const toggle = async () => {
    if (busy) return
    setBusy(true)
    const next = await save('release', !on)
    if (next) setState(next)
    setBusy(false)
  }
  return (
    <p className={box}>
      {on ? <MailCheck className="size-4 shrink-0" /> : <Mail className="size-4 shrink-0" />}
      <span className="flex-[1_1_260px] text-muted-foreground">{on ? '你已开启「新版本公告」：每发一版，这份公告会发到你的登录邮箱。' : '每次发版时，把这份公告发到你的登录邮箱。默认不发，随时一键退订。'}</span>
      <button type="button" role="switch" aria-checked={on} aria-label="新版本公告" disabled={busy} onClick={() => void toggle()}
        className={`flex h-11 items-center gap-2 rounded-2xl px-5 font-bold ${on ? 'border bg-card text-foreground' : 'bg-primary text-primary-foreground'} disabled:opacity-60`}>
        {busy && <Loader2 className="size-4 animate-spin" />}{on ? '关闭' : '开启邮件'}
      </button>
    </p>
  )
}

const KIND_NAME: Record<MailKind, string> = { weekly: '夹夹周报', release: '新版本公告' }

/** /unsubscribe#u=…&k=…&t=… from a mail. Nothing changes until the reader presses the button: mail scanners open links
 * too. No login needed; the token works for that one account and that one kind of mail only. */
export function UnsubscribePage() {
  const [params] = useState(() => unsubscribeParams(location.hash))
  const [step, setStep] = useState<'ask' | 'busy' | 'done' | 'error'>('ask')
  const confirm = async () => {
    if (!params || step === 'busy') return
    setStep('busy')
    try { setStep((await post('/api/mail/unsubscribe', params)).ok ? 'done' : 'error') } catch { setStep('error') }
  }
  const name = params ? KIND_NAME[params.k] : ''
  const primary = 'flex h-12 items-center justify-center gap-2 rounded-2xl bg-primary px-6 text-base font-bold text-primary-foreground disabled:opacity-60'
  return (
    <div className="mx-auto flex w-full max-w-140 flex-col items-center gap-5 rounded-[28px] border bg-card px-8 py-10 text-center">
      <Mascot mood={step === 'done' ? 'happy' : 'curious'} size={104} />
      {!params ? <>
        <h1 className="font-heading text-3xl">退订链接不完整</h1>
        <p className="text-[15px] leading-relaxed text-muted-foreground">请直接点邮件底部的「退订」链接。登录后也可以在账号设置里关闭。</p>
        <a href="/account" className="text-link">去账号设置</a>
      </> : step === 'done' ? <>
        <h1 className="font-heading text-3xl">已退订</h1>
        <p className="text-[15px] leading-relaxed text-muted-foreground">以后不会再收到{name}邮件。想重新开启，登录后在工作台或账号设置里打开就行。</p>
        <a href="/" className="text-link">回到首页</a>
      </> : <>
        <h1 className="font-heading text-3xl">不再接收{name}？</h1>
        <p className="text-[15px] leading-relaxed text-muted-foreground">退订后不会再收到{name}邮件。你开启的其他邮件和登录邮件不受影响。</p>
        <button type="button" disabled={step === 'busy'} onClick={() => void confirm()} className={primary}>{step === 'busy' && <Loader2 className="size-4 animate-spin" />}确认退订</button>
        {step === 'error' && <p role="alert" className="text-sm text-coral-ink">没有退订成功。链接可能已经失效，登录后可以在账号设置里关闭。</p>}
      </>}
    </div>
  )
}
