import test from 'node:test'
import assert from 'node:assert/strict'
import { UNCLASSIFIED_TOPIC, folderChips, folderCount, hotTopics, topicPage, unclassifiedNote } from '../src/public/topic-page.ts'
import { topicPlace } from '../src/public/entries.ts'

test('the folder URL owns only the page; anything else is page 1 (#905: no filter)', () => {
  assert.equal(topicPage(''), 1)
  assert.equal(topicPage('?page=2'), 2)
  assert.equal(topicPage('?filter=picks&page=3'), 3)
  assert.equal(topicPage('?page=0'), 1)
  assert.equal(topicPage('?page=x'), 1)
})

test('folder counts are answers; raw Q&A and 精华 counts do not add up (#905)', () => {
  const items = [
    { id: 'raw-only', entryCount: 0, qaCount: 4, knowledgeCount: 2 },
    { id: 'small', entryCount: 1, qaCount: 0, knowledgeCount: 0 },
    { id: 'busy', entryCount: 6, qaCount: 0, knowledgeCount: 0 },
    { id: 'picks', entryCount: 3, qaCount: 0, knowledgeCount: 3 },
  ]
  assert.equal(folderCount(items[0]), 0)
  assert.equal(folderCount(items[2]), 6)
  assert.equal(folderCount({}), 0)
  assert.deepEqual(hotTopics(items).map(item => item.id), ['busy', 'picks', 'small'])
  assert.deepEqual(hotTopics(items, 1).map(item => item.id), ['busy'])
})

test('filter chips: folders then 未归类, and the numbers add up to the total (#1334)', () => {
  const list = { items: [{ id: 'a', name: 'A', entryCount: 7 }, { id: 'b', name: 'B', entryCount: 0 }, { id: 'c', name: 'C', entryCount: 3 }], unclassifiedCount: 5 }
  const chips = folderChips(list)
  assert.deepEqual(chips.map(c => [c.id, c.name, c.count]), [['a', 'A', 7], ['c', 'C', 3], [UNCLASSIFIED_TOPIC, '未归类', 5]])
  assert.equal(chips.reduce((n, c) => n + c.count, 0), 15)
  assert.deepEqual(folderChips({ items: list.items, unclassifiedCount: 0 }).map(c => c.id), ['a', 'c'], 'no bucket when nothing is unclassified')
  assert.deepEqual(folderChips({ items: list.items }).map(c => c.id), ['a', 'c'], 'an older response has no bucket')
  assert.deepEqual(folderChips(undefined), [])
})

test('filter chips follow a search: hit counts replace the catalog and an empty bucket drops out (#1334)', () => {
  const list = { items: [{ id: 'a', name: 'A', entryCount: 7 }], unclassifiedCount: 5 }
  assert.deepEqual(folderChips(list, { a: 2, [UNCLASSIFIED_TOPIC]: 1 }).map(c => [c.id, c.count]), [['a', 2], [UNCLASSIFIED_TOPIC, 1]])
  assert.deepEqual(folderChips(list, { a: 2 }).map(c => c.id), ['a'])
})

test('the topic list says how many answers are in no folder, and stays silent when none are (#1334)', () => {
  assert.equal(unclassifiedNote(7), '另有 7 条答案还没归进文件夹。')
  for (const none of [0, undefined, -1]) assert.equal(unclassifiedNote(none), '')
})

test('the selected filter stays in the chip row even when a search has no hit in it (#1430)', () => {
  const list = { items: [{ id: 'a', name: 'A', entryCount: 7 }, { id: 'c', name: 'C', entryCount: 3 }], unclassifiedCount: 5 }
  assert.deepEqual(folderChips(list, { a: 2 }, UNCLASSIFIED_TOPIC).map(c => [c.id, c.name, c.count]), [['a', 'A', 2], ['c', 'C', 0], [UNCLASSIFIED_TOPIC, '未归类', 0]])
  assert.deepEqual(folderChips(list, { a: 2 }).map(c => c.id), ['a', 'c'], 'without a selection the 未归类 chip drops out of an empty search')
  assert.deepEqual(folderChips({ items: [{ id: 'z', name: 'Z', entryCount: 0 }] }, undefined, 'z').map(c => [c.id, c.count]), [['z', 0]], 'an empty folder that is selected stays')
  assert.deepEqual(folderChips(list, undefined, 'unknown').map(c => c.id), ['a', 'c', UNCLASSIFIED_TOPIC], 'a stale id adds nothing')
})

test('topicPlace shows topic + step for step entries, and only the topic name once without a step (#826)', () => {
  assert.deepEqual(topicPlace({ topic: { id: 't1', name: '部署' }, step: 0, stepName: '安装' }), { note: '部署 · 第 1 步', title: '01 安装' })
  assert.deepEqual(topicPlace({ topic: { id: 't1', name: '部署' }, step: null, stepName: null }), { note: null, title: '部署' })
  assert.deepEqual(topicPlace({ topic: null, step: null, stepName: null }), { note: null, title: '' })
})
