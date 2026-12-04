/** 每周精选公开页 (#1208): the route, the title, and the source-link rule. The Worker side is gateway/test/weekly-picks.test.js and test/weekly-picks-page.ts. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { documentTitle, parseRoute, weeklyHref } from '../src/public/route.ts'
import { isWeekDay, weeklyRange, weeklySource } from '../src/public/weekly.ts'
import { isSpaDocument } from '../../gateway/lib/spa-routes.js'

test('route (#1208): /weekly is the list, /weekly/<Monday> one week; the Worker serves the same set of addresses', () => {
  assert.deepEqual(parseRoute('/weekly', ''), { page: 'weekly', id: '' })
  assert.deepEqual(parseRoute('/weekly/2026-10-19', ''), { page: 'weekly', id: '2026-10-19' })
  for (const bad of ['/weekly/', '/weekly/latest', '/weekly/2026-10-19/x', '/weeklyx']) assert.equal(parseRoute(bad, '').page, 'notfound', bad)
  for (const path of ['/weekly', '/weekly/2026-10-19', '/weekly/', '/weekly/latest', '/weekly/2026-10-19/x', '/weeklyx']) {
    assert.equal(isSpaDocument(path), parseRoute(path, '').page === 'weekly', path)
  }
  assert.equal(weeklyHref(), '/weekly')
  assert.equal(weeklyHref('2026-10-19'), '/weekly/2026-10-19')
})

test('title (#1208): the list names itself like every other page', () => {
  assert.equal(documentTitle('weekly'), '每周精选 · 夹夹')
})

test('sources (#1208): an item links only to a public Q&A or answer on this site', () => {
  assert.equal(weeklySource('/qa/0123abcd-rag-chunking'), '/qa/0123abcd-rag-chunking')
  assert.equal(weeklySource('/a/0f1e2d3c-4b5a-4968-8776-655443322110-eval-set'), '/a/0f1e2d3c-4b5a-4968-8776-655443322110-eval-set')
  for (const bad of ['https://evil.example/qa/x', '//evil.example/qa/x', '/qa/x?id=1', '/admin', 'javascript:alert(1)', '/qa/', '']) assert.equal(weeklySource(bad), undefined, bad)
  assert.equal(weeklyRange('2026-10-19', '2026-10-25'), '2026-10-19 – 2026-10-25')
})

test('dates (#1208): the page decides a nonexistent day is missing before it asks the API', () => {
  for (const ok of ['2026-10-19', '2024-02-29']) assert.equal(isWeekDay(ok), true, ok)
  for (const bad of ['2026-02-30', '2025-02-29', '2026-13-01', '2026-00-10', '2026-10-00', 'abc', '']) assert.equal(isWeekDay(bad), false, bad)
})
