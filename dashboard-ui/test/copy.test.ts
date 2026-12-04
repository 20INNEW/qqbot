/** Offline tests for copy buttons (#349): the result shows on the button itself. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { copyLabel, writeClipboard } from '../src/lib/copy.ts'

test('copy: reports whether the text reached the clipboard', async () => {
  const written: string[] = []
  assert.equal(await writeClipboard('AB12-CD34', { writeText: async t => { written.push(t) } }), true)
  assert.deepEqual(written, ['AB12-CD34'])
  assert.equal(await writeClipboard('x', { writeText: async () => { throw new Error('NotAllowedError') } }), false, 'permission denied')
  assert.equal(await writeClipboard('x', undefined), false, 'no clipboard API (plain HTTP, embedded browsers)')
})

test('copy: the button label says what happened, then returns to its idle text', () => {
  assert.deepEqual(['idle', 'copied', 'failed'].map(s => copyLabel(s as never, '复制')), ['复制', '已复制', '复制失败'])
})
