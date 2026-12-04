/** Phone drawer contents (#494, #533). The destinations stay directly tappable, in the agreed
 * order, including the ones the desktop bar has folded into 「更多」. 精华 is not one of them.
 * A group is how #496 can expand 面经 later. Opening the drawer and expanding a group are not nav_click. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { drawerNodes } from '../src/public/nav-nodes.ts'
import { partitionNav } from '../src/public/nav-presence.ts'
import { publicNav } from '../src/public/route.ts'
import { navFor } from '../src/site-nav.ts'

const labels = (primary: { label: string; href: string }[], more: { label: string; href: string }[] = []) =>
  drawerNodes(primary, more).map(node => node.label)

test('the drawer lists 答案、话题、关于、面经, and keeps other destinations after them', () => {
  const closed = partitionNav(publicNav(), { interviews: false, reports: false })
  assert.deepEqual(labels(closed.primary, closed.more), ['答案', '社区讨论', '话题', '关于', '面经', '更新'])
  const open = partitionNav(publicNav(), { interviews: true, reports: true })
  assert.deepEqual(labels(open.primary, open.more), ['答案', '社区讨论', '话题', '关于', '面经', '更新'])

  const signedClosed = partitionNav(navFor('email'), { interviews: false, reports: false })
  assert.deepEqual(labels(signedClosed.primary, signedClosed.more), ['答案', '社区讨论', '话题', '面经', '工作台', '更新'])
})

test('a group hangs under its destination so 面经 can expand later', () => {
  const closed = partitionNav(publicNav(), { interviews: false, reports: false })
  const nodes = drawerNodes(closed.primary, closed.more, { 面经: [{ label: '某公司', href: '/interviews?id=1' }] })
  assert.deepEqual(nodes.find(node => node.label === '面经')?.children?.map(node => node.href), ['/interviews?id=1'])
  assert.equal(nodes.find(node => node.label === '问答')?.children, undefined)
  assert.equal(nodes.filter(node => node.label === '面经').length, 1)
})
