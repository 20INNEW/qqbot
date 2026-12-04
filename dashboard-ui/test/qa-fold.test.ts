import assert from 'node:assert/strict'
import { test } from 'node:test'
import { foldQaRows, questionKey } from '../src/public/qa-fold.ts'
import type { Conversation } from '../src/types'

const qa = (n: number, text: string, lowInfo = false): Conversation => ({
  kind: 'qa', id: String(n).padStart(24, '0'), t: `2026-10-0${n}T00:00:00.000Z`, linkedBy: 'recorded', ...(lowInfo ? { lowInfo: true as const } : {}),
  question: { id: `q${n}`, t: '2026-10-01T00:00:00.000Z', role: 'user', speaker: '群友1', text },
  answer: { id: `a${n}`, t: '2026-10-01T00:00:01.000Z', role: 'bot', speaker: 'bot', text: '回答' },
} as Conversation)

test('相同提问只显示第一条并记数，低信息提问收进折叠，条数对得上（#1338）', () => {
  const items = [
    qa(1, '缓存怎么失效'),
    qa(2, '看看这个', true),
    qa(3, '这篇讲了什么 https://example.com/a'),
    qa(4, '这篇讲了什么  HTTPS://example.com/a！'),
    qa(5, '这篇讲了什么 https://example.com/a'),
    qa(6, '看看这个', true),
    qa(7, '回答一下', true),
  ]
  const folded = foldQaRows(items)
  assert.deepEqual(folded.rows.map(r => [r.item.id.slice(-1), r.same]), [['1', 0], ['3', 2]])
  assert.deepEqual(folded.low.map(r => [r.item.id.slice(-1), r.same]), [['2', 1], ['7', 0]])
  assert.equal(folded.merged, 3)
  assert.equal(folded.rows.length + folded.low.length + folded.merged, items.length)
})

test('搜索已经标了副标题的同名短句不再折成一条（#1710）', () => {
  const marked = (n: number): Conversation => ({ ...qa(n, '看看这个', true), listSubtitle: `2026-10-0${n} · 回答${n}` })
  const folded = foldQaRows([marked(1), marked(2)])
  assert.deepEqual(folded.low.map(r => [r.item.id.slice(-1), r.same]), [['1', 0], ['2', 0]])
  assert.equal(folded.merged, 0)
  assert.equal(folded.rows.length + folded.low.length + folded.merged, 2)
})

test('非问答条目和空提问不合并', () => {
  const note = { kind: 'standalone', id: 'n'.repeat(24), t: '2026-10-01T00:00:00.000Z', message: { id: 'm', t: '2026-10-01T00:00:00.000Z', role: 'user', speaker: '群友1', text: '看看这个' } } as Conversation
  const folded = foldQaRows([note, qa(1, '？！'), qa(2, '？！')])
  assert.equal(folded.rows.length, 3)
  assert.equal(folded.merged, 0)
  assert.equal(questionKey('？！'), '')
})
