import { lazy, Suspense } from 'react'
import { ToolCardLoading } from './ToolCardFrame'
import { SHOW_ANSWER_CARD, SHOW_TOPIC_CARD } from './card-tools.ts'
import { cardSlots, type ToolCall } from './tool-calls.ts'

// The cards under one 问夹夹 answer (#1394, #1395). The agent only picks a tool name and a public id; the components are
// ours. Each card is its own chunk and this file is loaded lazily by the panel, so the first screen carries none of it.
const AnswerCard = lazy(() => import('./AnswerCard'))
const TopicCard = lazy(() => import('./TopicCard'))

export default function ToolCallCards({ calls }: { calls: readonly ToolCall[] }) {
  const slots = cardSlots(calls)
  if (!slots.length) return null
  return (
    <div className="flex flex-col" aria-label="夹夹引用的内容">
      {slots.map(s => s.name === SHOW_ANSWER_CARD
        ? <Suspense key={s.key} fallback={<ToolCardLoading label="答案卡片" />}><AnswerCard qaId={s.args.qaId} /></Suspense>
        : s.name === SHOW_TOPIC_CARD ? <Suspense key={s.key} fallback={<ToolCardLoading label="话题卡片" />}><TopicCard topicId={s.args.topicId} /></Suspense> : null)}
    </div>
  )
}
