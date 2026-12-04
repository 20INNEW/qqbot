import { Check, X } from 'lucide-react'
import type { OnboardingStepName } from './analytics.ts'
import type { OnboardingProgress, StepStatus } from './onboarding.ts'
import { bindPerksLine } from './bind-perks.ts'

const STEPS: { name: OnboardingStepName; title: string; line: string }[] = [
  { name: 'welcome', title: '认识夹夹', line: '夹夹会翻已经整理好的答案和群里的公开讨论，带着出处回答你。' },
  { name: 'first_question', title: '问一个问题', line: '点一下就打开问夹夹。' },
  { name: 'bind_qq', title: '绑定 QQ（可选）', line: `绑定后：${bindPerksLine()}。这一步可以以后再做。` },
]

/** Three steps on the signed-in home. Not a modal and not a step overlay (#479). Step 1 is a line
 * of text with nothing to click (#899); the card goes once steps 2 and 3 are done or skipped. */
export function OnboardingCard({ progress, onSkip, onClose, onAsk }: {
  progress: OnboardingProgress
  onSkip: (step: OnboardingStepName) => void
  onClose: () => void
  onAsk: () => void
}) {
  return (
    <section aria-label="新手引导" className="flex flex-col gap-4 rounded-[24px] border bg-card px-7 py-6">
      <div className="flex items-start justify-between gap-4">
        <h2 className="font-heading text-[22px]">先看这三件小事</h2>
        <button type="button" aria-label="关闭引导" onClick={onClose} className="flex h-9 items-center gap-1 rounded-xl px-2 text-sm text-muted-foreground hover:bg-secondary"><X className="size-4" />关闭</button>
      </div>
      <ol className="flex flex-col gap-4">
        {STEPS.map((step, index) => {
          const status = progress.steps[step.name]
          const open = step.name !== 'welcome' && status === 'open'
          return (
            <li key={step.name} data-step={step.name} className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className={`flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${open ? 'bg-primary text-primary-foreground' : 'bg-secondary'}`}>{open || step.name === 'welcome' ? index + 1 : <Check className="size-3.5" />}</span>
              <span className="flex min-w-0 flex-[1_1_280px] flex-col gap-0.5">
                <span className="text-[15px] font-bold">{step.title}</span>
                <span className="text-sm leading-relaxed text-muted-foreground">{step.line}</span>
              </span>
              {step.name !== 'welcome' && <StepActions name={step.name} status={status} onSkip={onSkip} onAsk={onAsk} />}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function StepActions({ name, status, onSkip, onAsk }: {
  name: OnboardingStepName
  status: StepStatus
  onSkip: (step: OnboardingStepName) => void
  onAsk: () => void
}) {
  if (status === 'complete') return <span className="text-sm text-muted-foreground">已完成</span>
  if (status === 'skip') return <span className="text-sm text-muted-foreground">已跳过</span>
  const skip = <button type="button" aria-label={`跳过${name === 'first_question' ? '问一个问题' : '绑定 QQ'}`} onClick={() => onSkip(name)} className="flex h-10 items-center rounded-xl px-3 text-sm text-muted-foreground">跳过</button>
  if (name === 'first_question') return <span className="flex gap-1">{skip}<button type="button" onClick={onAsk} className="flex h-10 items-center rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground">问夹夹</button></span>
  return <span className="flex gap-1">{skip}<a href="/account/bind" className="flex h-10 items-center rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground no-underline">去绑定</a></span>
}
