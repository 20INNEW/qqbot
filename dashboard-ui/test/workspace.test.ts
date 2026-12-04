/** Offline tests for the signed-in workspace (#226) on the #221 API. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { canWithdraw, followUpPrompt, followUpTarget, myQuestionsNote, noQuestionsYet, questionHref, questionsUrl, sourceFilters, sourceLabel, statusOf, updatesNote, withdrawalLabel } from '../src/public/workspace.ts'

test('my questions: status in the reader’s words, source, and where each one opens', () => {
  assert.equal(statusOf('entry').label, '已整理成答案')
  assert.equal(statusOf('public').label, '已公开')
  assert.match(statusOf('private_group').label, /只有你能看到/)
  assert.match(statusOf('only_you').label, /只有你能看到/)
  assert.equal(sourceLabel({ source: 'group' }), 'QQ 群')
  assert.equal(sourceLabel({ source: 'private' }), 'QQ 私聊')
  assert.equal(sourceLabel({ source: 'web' }), '网页')
  const origin = 'https://site.example'
  assert.equal(questionHref({ url: 'https://site.example/entries?id=e1' }, origin), '/entries?id=e1')
  assert.equal(questionHref({ url: 'https://site.example/discussions?id=q1' }, origin), '/discussions?id=q1')
  assert.equal(questionHref({}, origin), null, 'private questions open in place')
  assert.equal(questionHref({ url: 'https://elsewhere.example/x' }, origin), null)
})

test('updates: a short note, empty when nothing changed', () => {
  const e = {} as never
  assert.equal(updatesNote({ newEntries: [e, e, e], updatedEntries: [e, e] }), '3 条新答案，2 个更新')
  assert.equal(updatesNote({ newEntries: [], updatedEntries: [e] }), '1 个更新')
  assert.equal(updatesNote({ newEntries: [], updatedEntries: [] }), '')
})

test('follow-up (#245, step 1): a private question continues in the side chat, quoting it briefly', () => {
  assert.equal(followUpPrompt({ question: '帮我把这周想读的三篇条目排个顺序' }), '接着我之前问的「帮我把这周想读的三篇条目排个顺序」，我想再问：')
  assert.match(followUpPrompt({ question: '长'.repeat(200) }), /^接着我之前问的「长+…」，我想再问：$/)
})

test('follow-up target (#296): web questions reopen their thread, QQ private ones the QQ thread', () => {
  assert.deepEqual(followUpTarget({ source: 'web', question: '帮我排个顺序', threadId: 't1' }), { thread: { id: 't1', title: '帮我排个顺序' } })
  assert.deepEqual(followUpTarget({ source: 'private', question: '私聊里的问题' }), { thread: { id: 'qq', title: 'QQ 私聊' } })
  assert.deepEqual(followUpTarget({ source: 'group', question: '还没公开的群提问' }), { prompt: '接着我之前问的「还没公开的群提问」，我想再问：' })
  assert.deepEqual(followUpTarget({ source: 'web', question: '旧的网页对话' }), { prompt: '接着我之前问的「旧的网页对话」，我想再问：' }, 'no thread id: quote it instead')
})

test('#901: with QQ private chat off, a private question is quoted into a new web conversation, and the notes name only the group and the web', () => {
  assert.deepEqual(followUpTarget({ source: 'private', question: '私聊里的问题' }, true), { prompt: '接着我之前问的「私聊里的问题」，我想再问：' })
  assert.deepEqual(followUpTarget({ source: 'private', question: '私聊里的问题' }, false), { thread: { id: 'qq', title: 'QQ 私聊' } }, 'no flag: unchanged')
  assert.deepEqual(followUpTarget({ source: 'web', question: '帮我排个顺序', threadId: 't1' }, true), { thread: { id: 't1', title: '帮我排个顺序' } }, 'web threads are not affected')
  assert.equal(myQuestionsNote(12), '你在群里、私聊和网页上问过夹夹的问题，共 12 个')
  assert.equal(myQuestionsNote(12, true), '你在群里和网页上问过夹夹的问题，共 12 个')
  assert.equal(myQuestionsNote(0, true), '你在群里和网页上问过夹夹的问题')
  assert.equal(noQuestionsYet(), '还没有记录。你在群里或私聊问夹夹的问题会出现在这里。')
  assert.equal(noQuestionsYet(true), '还没有记录。你在群里或网页上问夹夹的问题会出现在这里。')
  for (const text of [myQuestionsNote(3, true), noQuestionsYet(true)]) assert.doesNotMatch(text, /私聊/)
})

test('withdrawal (#228): only a public group question, once; the request state in plain words', () => {
  assert.equal(canWithdraw({ source: 'group', status: 'public', withdrawal: null }), true)
  assert.equal(canWithdraw({ source: 'group', status: 'entry' }), true, 'a question in an entry is public too')
  assert.equal(canWithdraw({ source: 'group', status: 'private_group', withdrawal: null }), false)
  assert.equal(canWithdraw({ source: 'private', status: 'only_you', withdrawal: null }), false)
  assert.equal(canWithdraw({ source: 'web', status: 'only_you' }), false)
  assert.equal(canWithdraw({ source: 'group', status: 'public', withdrawal: 'pending' }), false)
  assert.equal(canWithdraw({ source: 'group', status: 'public', withdrawal: 'rejected' }), false)
  assert.equal(withdrawalLabel('pending'), '已申请撤回')
  assert.equal(withdrawalLabel('rejected'), '撤回申请未通过')
  assert.equal(withdrawalLabel(null), null)
  assert.equal(withdrawalLabel(undefined), null)
})

test('my questions by source (#226): shown once there is more than one source, with counts', () => {
  assert.deepEqual(sourceFilters({ group: 3, private: 1, web: 0 }).map(f => [f.key, f.label, f.count]), [['', '全部', 4], ['group', 'QQ 群', 3], ['private', 'QQ 私聊', 1]])
  assert.deepEqual(sourceFilters({ group: 0, private: 0, web: 2 }), [], 'an email user only has the web')
  assert.deepEqual(sourceFilters(undefined), [], 'an older server without counts')
  assert.equal(questionsUrl(1), '/api/workspace/questions?page=1')
  assert.equal(questionsUrl(2, 'private'), '/api/workspace/questions?page=2&source=private')
})
