import { useState } from 'react'
import { ThumbsDown, ThumbsUp } from 'lucide-react'
import { useFeedbackImpression } from './use-impression'
import { CONTENT_FEEDBACK_REASON_LABEL, CONTENT_FEEDBACK_REASONS, report, sentContentFeedback, takeContentFeedback, type ContentFeedbackChoice, type ContentFeedbackType } from './analytics'

/** 「解决你的问题了吗」 under an entry or a Q&A (#733). No sign-in. 有用 reports at once; 没用 waits
 * for one fixed reason. One report per browser and content, then it only says thanks. Reported to
 * the usage log, nothing is stored on the server. */
type Props = { type: ContentFeedbackType; id: string; title?: string | null; isAdmin?: boolean }

export function ContentFeedback(props: Props) {
  // Keyed so another entry or Q&A starts from its own remembered answer.
  return <Ask key={`${props.type}:${props.id}`} {...props} />
}

function Ask({ type, id, title, isAdmin }: Props) {
  const [sent, setSent] = useState<ContentFeedbackChoice | null>(() => sentContentFeedback(type, id))
  const [asking, setAsking] = useState(false)
  const shown = useFeedbackImpression<HTMLElement>({ surface: 'answer_page', type, id }, isAdmin)
  const send = (choice: ContentFeedbackChoice) => {
    report(takeContentFeedback(type, id, choice, { title }, isAdmin))
    setSent(choice)
    setAsking(false)
  }
  if (sent) return (
    <section ref={shown} aria-label="解决你的问题了吗" role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-[18px] border bg-card px-5 py-4 text-[15px]">
      <span className="font-bold transition-[opacity,filter] duration-250 ease-out starting:opacity-0 starting:blur-[2px]">谢谢反馈</span>
      <span className="text-muted-foreground transition-[opacity,filter] duration-250 ease-out starting:opacity-0 starting:blur-[2px]">{sent.vote === 'useful' ? '很高兴帮上忙。' : `你标记了「${CONTENT_FEEDBACK_REASON_LABEL[sent.reason]}」，我们会拿它来改进内容。`}</span>
    </section>
  )
  return (
    <section ref={shown} aria-label="解决你的问题了吗" className="flex flex-col gap-3 rounded-[18px] border bg-card px-5 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-[15px] font-bold">解决你的问题了吗？</span>
        <span className="flex gap-2">
          <button type="button" onClick={() => send({ vote: 'useful' })} className="flex h-9 items-center gap-1.5 rounded-xl border bg-card px-3.5 max-sm:h-11 text-sm hover:border-filo-sky"><ThumbsUp className="size-3.5" />有用</button>
          <button type="button" aria-pressed={asking} onClick={() => setAsking(v => !v)} className={`flex h-9 items-center gap-1.5 rounded-xl border px-3.5 max-sm:h-11 text-sm ${asking ? 'border-foreground bg-muted font-bold' : 'bg-card hover:border-filo-sky'}`}><ThumbsDown className="size-3.5" />没用</button>
        </span>
      </div>
      {asking && (
        <div role="group" aria-label="哪里没用" className="flex flex-wrap items-center gap-1.5 transition-[opacity,translate] duration-200 ease-out starting:-translate-y-1 starting:opacity-0">
          <span className="mr-1 text-sm text-muted-foreground">哪里没用？</span>
          {CONTENT_FEEDBACK_REASONS.map(reason => (
            <button key={reason} type="button" onClick={() => send({ vote: 'not_useful', reason })} className="h-8 rounded-full border bg-card px-3 text-sm max-sm:h-11 text-muted-foreground hover:border-foreground/30 hover:text-foreground">{CONTENT_FEEDBACK_REASON_LABEL[reason]}</button>
          ))}
        </div>
      )}
    </section>
  )
}
