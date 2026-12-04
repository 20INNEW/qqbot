/** Synthetic dataset for the /discussions header tests (#1354): the showcase data plus extra topics,
 * one topic with a 30+ character name, and enough Q&As and discussions that both tab counts have
 * three digits, as they do on the live site. Nothing here is real group data. */
import { readFileSync } from 'node:fs'
import path from 'node:path'

type Json = Record<string, unknown>

export const LONG_TOPIC = '从零开始系统学习大模型应用开发与智能体工程化落地实践的完整路线与常见问题汇总'

export function headerDataset(extraTopics = 15, count = 120) {
  const base = JSON.parse(readFileSync(path.join(import.meta.dirname, 'mock-showcase.json'), 'utf8')) as { topics: Json[]; entries: Json[]; conversations: Json[] }
  const topics = [...base.topics]
  const entries = [...base.entries]
  for (let i = 0; i < extraTopics; i++) {
    const id = `extra-${i + 1}`
    topics.push({ id, name: i === 0 ? LONG_TOPIC : `合成话题${i + 1}`, intro: '', steps: [] })
    entries.push({ ...base.entries[0], id: `extra-entry-${i + 1}`, topicId: id, step: null, relatedIds: [], sourceIds: [] })
  }
  const conversations = [...base.conversations]
  for (let i = conversations.length; i < count; i++) {
    const src = base.conversations[i % base.conversations.length] as Json
    const id = (0xa000 + i).toString(16).padStart(24, '0')
    // The list folds identical questions into one row: give each copy its own text, or a page of copies is one row.
    const question = src.question as Json
    conversations.push({ ...src, id, question: { ...question, id, text: `${question.text} (${i + 1})` }, answer: { ...(src.answer as Json), id: `${id}a` } })
  }
  const discussions = Array.from({ length: count }, (_, i) => ({ id: `s-extra-${i}`, t: '2026-10-10T02:00:00.000Z', title: `合成群友讨论 ${i + 1}` }))
  return { topics, entries, conversations, discussions }
}
