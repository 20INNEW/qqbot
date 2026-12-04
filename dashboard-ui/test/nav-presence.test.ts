/** #449: empty 面经 and a 周报 older than 14 days leave the main nav and the home blocks. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { interviewsOpen, partitionNav, reportWithinDays, sectionOpen, visibleHomeBlocks, weeklyOpen } from '../src/public/nav-presence.ts'

const NOW = new Date('2026-10-11T15:30:00Z')
const LINKS = [
  { label: '知识库', href: '/entries' },
  { label: '面经', href: '/interviews' },
  { label: '周报', href: '/reports' },
  { label: '关于这个群', href: '/about' },
]

test('interviews stay in the nav only when total is greater than 0; loading and failure collapse', () => {
  assert.equal(interviewsOpen({ data: { total: 1 } }), true)
  assert.equal(interviewsOpen({ data: { total: 0 } }), false)
  assert.equal(interviewsOpen({ data: { total: 0, items: [{ id: 'x' }] } }), false, 'total wins over a stray item')
  assert.equal(interviewsOpen({ loading: true }), false)
  assert.equal(interviewsOpen({ loading: true, data: { total: 3 } }), false, 'still loading counts as collapsed')
  assert.equal(interviewsOpen({ error: { status: 503 } }), false)
  assert.equal(interviewsOpen({ error: { status: 503 }, data: { total: 3 } }), false)
  assert.equal(interviewsOpen({ data: {} }), false)
})

test('a weekly report is fresh through the 14th day and stale on the 15th', () => {
  assert.equal(reportWithinDays('2026-10-11', NOW), true, 'same day')
  assert.equal(reportWithinDays('2026-09-27', NOW), true, 'exactly 14 days')
  assert.equal(reportWithinDays('2026-09-27', new Date('2026-10-11T23:59:59.999Z')), true)
  assert.equal(reportWithinDays('2026-09-26', NOW), false, '15 days')
  assert.equal(reportWithinDays('2026-09-27', new Date('2026-10-12T00:00:00.000Z')), false, 'the next UTC day crosses the boundary')
  assert.equal(reportWithinDays('2026-10-20', NOW), true, 'a future date is still content')
  assert.equal(reportWithinDays('2026-02-31', NOW), false)
  assert.equal(reportWithinDays('', NOW), false)
  assert.equal(reportWithinDays(undefined, NOW), false)

  assert.equal(weeklyOpen({ data: { items: [{ date: '2026-09-27' }] } }, NOW), true)
  assert.equal(weeklyOpen({ data: { items: [{ date: '2026-09-26' }] } }, NOW), false)
  assert.equal(weeklyOpen({ data: { items: [{ date: '2026-08-01' }, { date: '2026-10-10' }] } }, NOW), true, 'the latest item, not the first')
  assert.equal(weeklyOpen({ data: { items: [{ to: '2026-10-10' }] } }, NOW), true, 'date falls back to to')
  assert.equal(weeklyOpen({ data: { items: [{ date: '2026-08-01', to: '2026-10-10' }] } }, NOW), false, 'date is the published day')
  assert.equal(weeklyOpen({ data: { items: [] } }, NOW), false)
  assert.equal(weeklyOpen({ loading: true }, NOW), false)
  assert.equal(weeklyOpen({ loading: true, data: { items: [{ date: '2026-10-11' }] } }, NOW), false)
  assert.equal(weeklyOpen({ error: { status: 503 } }, NOW), false)
})

test('?nav=full forces both sections only when meta.environment is staging', () => {
  const empty = { interviews: { data: { total: 0 } }, reports: { data: { items: [] } }, now: NOW }
  assert.deepEqual(sectionOpen({ search: '?nav=full', environment: 'staging', ...empty }), { interviews: true, reports: true })
  assert.deepEqual(sectionOpen({ search: 'nav=full', environment: 'staging', interviews: { loading: true }, reports: { error: { status: 500 } }, now: NOW }), { interviews: true, reports: true }, 'staging override applies while the probes are loading or failing')
  assert.deepEqual(sectionOpen({ search: '?nav=full', environment: 'production', ...empty }), { interviews: false, reports: false })
  assert.deepEqual(sectionOpen({ search: '?nav=full', environment: undefined, ...empty }), { interviews: false, reports: false }, 'unknown environment does not force the full nav')
  assert.deepEqual(sectionOpen({ search: '?nav=full', environment: 'Staging', ...empty }), { interviews: false, reports: false })
  assert.deepEqual(sectionOpen({ search: '', environment: 'staging', ...empty }), { interviews: false, reports: false })
  assert.deepEqual(sectionOpen({ search: '?nav=other', environment: 'staging', interviews: { data: { total: 2 } }, reports: { data: { items: [{ date: '2026-10-01' }] } }, now: NOW }), { interviews: true, reports: true })
})

test('collapsed links move to 更多 and the home blocks disappear; open links stay put', () => {
  const closed = partitionNav(LINKS, { interviews: false, reports: false })
  assert.deepEqual(closed.primary.map(link => link.label), ['知识库', '关于这个群'])
  assert.deepEqual(closed.more.map(link => link.href), ['/interviews', '/reports'])
  assert.deepEqual(visibleHomeBlocks({ interviews: false, reports: false }), [])

  const open = partitionNav(LINKS, { interviews: true, reports: true })
  assert.deepEqual(open.primary.map(link => link.href), LINKS.map(link => link.href))
  assert.deepEqual(open.more, [])
  assert.deepEqual(visibleHomeBlocks({ interviews: true, reports: true }), ['interviews', 'reports'])

  const reportsOnly = partitionNav(LINKS, { interviews: false, reports: true })
  assert.deepEqual(reportsOnly.primary.map(link => link.label), ['知识库', '周报', '关于这个群'])
  assert.deepEqual(reportsOnly.more.map(link => link.href), ['/interviews'])
  assert.deepEqual(visibleHomeBlocks({ interviews: false, reports: true }), ['reports'])
})
