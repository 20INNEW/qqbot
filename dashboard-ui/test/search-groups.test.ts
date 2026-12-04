/** /search shows a group only when that type has hits, and an empty state when none do (#567). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { chipClass } from '../src/site-presets.ts'
import { beijingTime } from '../src/public/present.ts'
import { qaHref } from '../src/public/route.ts'
import { SEARCH_GROUPS, interviewResultSource, interviewResultSummary, interviewResultTitle, qaResultSource, searchGroupMore, searchIsEmpty, showSearchTypeFilter, visibleSearchGroups, type SearchTotals } from '../src/public/search-groups.ts'

const totals = (over: Partial<SearchTotals> = {}): SearchTotals => ({
  entries: 0, qa: 0, interviews: 0, ...over,
})

test('a group with no hits is hidden, and the others stay in page order; there is no 精华 group (#905)', () => {
  assert.deepEqual(SEARCH_GROUPS, ['entries', 'qa', 'interviews'])
  assert.deepEqual(visibleSearchGroups(totals({ entries: 2, qa: 1 })), ['entries', 'qa'])
  assert.deepEqual(visibleSearchGroups(totals({ interviews: 4 })), ['interviews'])
  assert.deepEqual(visibleSearchGroups(totals({ entries: 1, qa: 2, interviews: 4 })), ['entries', 'qa', 'interviews'])
  assert.deepEqual(visibleSearchGroups({ ...totals({ entries: 1 }), knowledge: 5 } as SearchTotals), ['entries'], 'a knowledge total the API still sends is ignored')
  assert.deepEqual(visibleSearchGroups(totals({ qa: 0, entries: 0 })), [], 'zeros are not a group')
})

test('the page is empty only when every group has settled at zero', () => {
  assert.equal(searchIsEmpty(totals()), true)
  assert.deepEqual(visibleSearchGroups(totals()), [])
  assert.equal(searchIsEmpty(totals({ entries: null, qa: 0, interviews: 0 })), false, 'still loading is not the empty state')
  assert.equal(searchIsEmpty(totals({ entries: 0, qa: null })), false)
  assert.equal(searchIsEmpty(totals({ interviews: 1 })), false)
  assert.equal(searchIsEmpty({ ...totals(), knowledge: 3 } as SearchTotals), true, 'only 精华 hits is the empty state')
  assert.deepEqual(visibleSearchGroups(totals({ entries: null, qa: 2 })), ['qa'], 'a settled group can show while another is loading')
})

test('条目和面经为空、问答有命中时，页面显示问答分组', () => {
  const onlyQa = totals({ entries: 0, qa: 2, interviews: 0 })
  assert.equal(searchIsEmpty(onlyQa), false)
  assert.deepEqual(visibleSearchGroups(onlyQa), ['qa'])
})

test('a type filter that clears entries does not hide the other groups', () => {
  const filtered = totals({ entries: 0, qa: 3, interviews: 1 })
  assert.equal(searchIsEmpty(filtered), false)
  assert.deepEqual(visibleSearchGroups(filtered), ['qa', 'interviews'])
})

test('capped groups link to that catalog with the same query', () => {
  assert.equal(searchGroupMore('entries', '项目', 40, 20), null, 'entries keep their pager')
  assert.equal(searchGroupMore('qa', '项目', 5, 5), null)
  assert.equal(searchGroupMore('qa', '项目', 6, 5), '/discussions?q=%E9%A1%B9%E7%9B%AE')
  assert.equal(searchGroupMore('interviews', '编排', 2, 1), '/interviews?q=%E7%BC%96%E6%8E%92')
  assert.equal(searchGroupMore('qa', '   ', 9, 5), null)
})

test('问答用和条目一样的卡片：类型标签和来源；搜索页没有精华分组（#905）', () => {
  const asked = { question: { speaker: '小林', t: '2026-10-12T04:00:00Z' }, topic: { name: '求职与学习' } }
  assert.equal(qaResultSource(asked), `来源 · 小林 · ${beijingTime(asked.question.t)} · 求职与学习`)
  assert.equal(qaResultSource({ question: { speaker: '群友1', t: '2026-09-21T02:00:00Z' } }), `来源 · 群友1 · ${beijingTime('2026-09-21T02:00:00Z')}`)
  assert.notEqual(chipClass('qa'), 'bg-muted', '问答标签要有和条目一样看得见的底色')
  assert.equal(qaHref('a'.repeat(24), '/qa/abcd1234-xue-xi-lu-xian'), '/qa/abcd1234-xue-xi-lu-xian', '有永久链接时问答卡片打开短地址')
})

test('面经用和条目一样的卡片：类型标签、来源、标题和摘要', () => {
  const item = {
    title: '合成面经',
    company: '示例公司',
    role: '前端',
    round: '一面',
    date: '2026-09',
    questions: ['示例：讲一个你做过的 agent 项目', '手写一个防抖函数'],
    experience: ['示例经验：先讲取舍'],
  }
  assert.equal(interviewResultSource(item), '来源 · 示例公司 · 前端 · 一面 · 2026-09')
  assert.equal(interviewResultSource({ company: '  ', role: '', round: '', date: '' }), '来源 · 群友投稿')
  assert.equal(interviewResultTitle(item), '合成面经')
  assert.equal(interviewResultTitle({ title: '  ', company: '示例公司', role: '后端', round: '' }), '示例公司 · 后端')
  assert.equal(interviewResultTitle({ title: '', company: '', role: '', round: '' }), '面试经历')
  assert.equal(interviewResultSummary(item, '项目'), '示例：讲一个你做过的 agent 项目')
  assert.equal(interviewResultSummary(item, '没有'), '示例：讲一个你做过的 agent 项目', '对不上时用第一道题')
  assert.equal(interviewResultSummary({ questions: ['  '], experience: ['示例经验：先讲取舍'] }, '项目'), '示例经验：先讲取舍')
  assert.equal(interviewResultSummary({ questions: [], experience: [] }, '项目'), '')
  assert.notEqual(chipClass('interview'), 'bg-muted', '面经标签要有和条目一样看得见的底色')
})

test('没有条目结果时隐藏类型筛选；已经选了类型时仍留着，方便改回', () => {
  assert.equal(showSearchTypeFilter(0, false), false)
  assert.equal(showSearchTypeFilter(null, false), false, '条目还在加载，先不画出只对条目有用的筛选')
  assert.equal(showSearchTypeFilter(3, false), true)
  assert.equal(showSearchTypeFilter(0, true), true, '选中的类型把条目滤没了，筛选还要能改回去')
})
