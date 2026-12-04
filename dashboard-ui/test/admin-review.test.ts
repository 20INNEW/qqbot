/** Offline tests for the admin review queues (#228). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildQueues, changedFields, CHECK_LABEL, checksOf, draftOf, editProblems, LIMITS, listUrl, nextKey, QUEUE_LABEL, shownOf, skipKey, UPDATES_URL, type AdminEntry, type Nomination } from '../src/admin/review.ts'

const entry = (id: string, over: Partial<AdminEntry> = {}): AdminEntry => ({
  id, title: `标题 ${id}`, conclusion: '结论', points: ['要点'], type: 'method', discussion: null, topicId: null, step: null,
  asOf: '2026-09-29', mayExpire: false, sourceIds: ['s1'], relatedIds: [], status: 'draft', featured: false,
  createdAt: '2026-09-29T10:00:00Z', updatedAt: '2026-09-29T10:00:00Z', revisions: [], pending: null, ...over,
})
const nomination = (entryId: string, nominatedAt = '2026-09-30T01:00:00Z'): Nomination => ({ entryId, reason: '值得看', nominatedAt, decision: null, decidedAt: null, entry: entry(entryId, { status: 'published' }) })

test('queues: drafts, pending updates of published entries, undecided nominations', () => {
  const q = buildQueues(
    [entry('d1', { updatedAt: '2026-09-28T00:00:00Z' }), entry('d2', { updatedAt: '2026-09-30T00:00:00Z' })],
    [entry('p1', { status: 'published' }), entry('p2', { status: 'published', pending: { input: { ...entry('p2'), title: '新标题' }, summary: '合并了一组追问', at: '2026-09-30T02:00:00Z' } })],
    [nomination('p1'), { ...nomination('p3'), entry: null }],
  )
  assert.deepEqual(q.map(x => [x.kind, x.items.map(i => i.key)]), [
    ['draft', ['draft:d2', 'draft:d1']],
    ['update', ['update:p2']],
    ['pick', ['pick:p1']],
  ])
  assert.equal(q[1].items[0].entry.pending?.summary, '合并了一组追问')
})

test('queues: after acting on an item the next one in the same queue is shown', () => {
  const keys = ['draft:a', 'draft:b', 'draft:c']
  assert.equal(nextKey(keys, 'draft:b'), 'draft:c')
  assert.equal(nextKey(keys, 'draft:c'), 'draft:b', 'last item falls back to the previous one')
  assert.equal(nextKey(['draft:a'], 'draft:a'), null)
  assert.equal(nextKey(keys, 'missing'), 'draft:a')
})

test('skip: moves to the next item without deciding, wrapping to the first', () => {
  const keys = ['draft:a', 'draft:b', 'draft:c']
  assert.equal(skipKey(keys, 'draft:a'), 'draft:b')
  assert.equal(skipKey(keys, 'draft:c'), 'draft:a')
  assert.equal(skipKey(['draft:a'], 'draft:a'), null, 'nothing else to show')
  assert.equal(skipKey([], 'draft:a'), null)
})

test('checks: an update shows the checks of the proposed version', () => {
  const ok = [{ kind: 'asker' as const, ok: true, note: '没有对提问人说的话' }], warn = [{ kind: 'asker' as const, ok: false, note: '结论有“你可以”' }]
  const [drafts, updates] = buildQueues([entry('d1', { checks: warn })], [entry('p1', { status: 'published', checks: ok, pending: { input: { ...entry('p1'), title: '新标题' }, summary: 's', at: '2026-09-30T00:00:00Z', checks: warn } })], [])
  assert.deepEqual(checksOf(drafts.items[0]), warn)
  assert.deepEqual(checksOf(updates.items[0]), warn)
  assert.equal(shownOf(updates.items[0]).title, '新标题')
  assert.deepEqual(checksOf({ ...drafts.items[0], entry: entry('d2') }), [], 'older servers send no checks')
  assert.equal(CHECK_LABEL.timeliness, '时效')
})

test('edit: a draft of the shown fields, plain-word problems, and only the changed fields', () => {
  const e = entry('d1', { points: ['要点一', '要点二'], topicId: 'agent-engineering', step: 1 })
  const d = draftOf(e)
  assert.deepEqual(d, { title: '标题 d1', conclusion: '结论', points: '要点一\n要点二', type: 'method', topicId: 'agent-engineering', step: '1', mayExpire: false })
  assert.deepEqual(changedFields(e, d), {}, 'nothing changed')
  assert.deepEqual(editProblems(d, e), [])
  assert.deepEqual(changedFields(e, { ...d, title: '  新标题 ', points: '要点一\n\n  要点三  \n', mayExpire: true }), { title: '新标题', points: ['要点一', '要点三'], mayExpire: true })
  assert.deepEqual(changedFields(e, { ...d, topicId: '', step: '' }), { topicId: null, step: null })
  assert.deepEqual(changedFields(e, { ...d, step: '0' }), { step: 0 })
  assert.deepEqual(changedFields(e, { ...d, topicId: 'coding-tools', step: '' }), { topicId: 'coding-tools', step: null })
  assert.deepEqual(editProblems({ ...d, title: ' ', conclusion: '长'.repeat(301) }, e), ['标题不能为空', `结论最多 ${LIMITS.conclusion} 字`])
  assert.deepEqual(editProblems({ ...d, title: '长'.repeat(81) }, e), [`标题最多 ${LIMITS.title} 字`])
  assert.deepEqual(editProblems({ ...d, points: Array(13).fill('点').join('\n') }, e), [`要点最多 ${LIMITS.points} 条`])
  assert.deepEqual(editProblems({ ...d, points: '长'.repeat(301) }, e), [`每条要点最多 ${LIMITS.point} 字`])
  assert.deepEqual(editProblems({ ...d, type: 'discussion' }, e), ['改成讨论需要各方的理由，这里不能改'])
  assert.deepEqual(editProblems({ ...d, type: 'discussion' }, { type: 'discussion' }), [])
  assert.deepEqual(editProblems({ ...d, topicId: '', step: '1' }, e), ['先选专题再选步骤'])
  assert.equal(editProblems({ ...d, title: '😀'.repeat(80) }, e).length, 0, 'counted in characters')
})

test('lists (#729): published and hidden pages are asked of the server; the update queue never loads every published entry', () => {
  assert.equal(listUrl('published', '', 1), '/api/entries?status=published&page=1&pageSize=20')
  assert.equal(listUrl('hidden', ' 缓存 ', 3), `/api/entries?status=hidden&q=${encodeURIComponent('缓存')}&page=3&pageSize=20`)
  assert.equal(UPDATES_URL, '/api/entries?status=published&pending=1')
  assert.deepEqual([QUEUE_LABEL.published, QUEUE_LABEL.hidden], ['已发布', '已隐藏'])
})
