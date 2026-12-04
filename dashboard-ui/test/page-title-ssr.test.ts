// #1367：水合后的标题和 Worker 写进 HTML 的一致（gateway/test/page-static-reports.test.js）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { documentTitle, parseRoute } from '../src/public/route.ts'

test('/picks keeps 推荐 after hydration; /entries stays 答案', () => {
  assert.equal(parseRoute('/picks', '').page, 'library')
  assert.equal(documentTitle('library', '/picks'), '推荐 · 夹夹')
  assert.equal(documentTitle('library', '/entries'), '答案 · 夹夹')
  assert.equal(documentTitle('library'), '答案 · 夹夹')
})

test('titles match the ones the Worker writes for the five public pages', () => {
  assert.equal(documentTitle('about'), '关于夹夹 · 夹夹')
  assert.equal(documentTitle('trends'), '讨论趋势 · 夹夹')
  assert.equal(documentTitle('reports'), '周报 · 夹夹')
  assert.equal(documentTitle('interviews'), '面经 · 夹夹')
})
