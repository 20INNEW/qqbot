/** 群友点子墙 (#1283): the route, the title, the page's own scan and the admin panel's rules. The Worker side is test/idea-wall.ts. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { documentTitle, parseRoute } from '../src/public/route.ts'
import { ideasPageUrl, mergeById, visibleIdeas } from '../src/public/ideas.ts'
import { canHide, canShow, isIdeaAdminList, IDEA_STATE_LABEL } from '../src/admin/idea-wall.ts'
import { footerLinks } from '../src/site-nav.ts'
import { isSpaDocument } from '../../gateway/lib/spa-routes.js'

test('route: /ideas is one page and the Worker serves the same address', () => {
  assert.deepEqual(parseRoute('/ideas', ''), { page: 'ideas', id: '' })
  for (const path of ['/ideas', '/ideas/', '/ideas/1', '/ideasx']) assert.equal(isSpaDocument(path), parseRoute(path, '').page === 'ideas', path)
  assert.equal(documentTitle('ideas'), '点子墙 · 夹夹')
})

test('the page drops anything the scan refuses, even if the API sent it', () => {
  const shown = visibleIdeas([
    { id: 1, text: '想搭一个自动比价的 agent', date: '2026-10-30' },
    { id: 2, text: '加我 QQ 80861001' },
    { id: 3, text: '好点子', nick: '小明', date: '2026-10-29' },
    { id: 4, text: '看 https://evil.example' },
    { id: 'x', text: '坏 id' },
    null,
  ])
  assert.deepEqual(shown, [{ id: 1, text: '想搭一个自动比价的 agent', date: '2026-10-30' }, { id: 3, text: '好点子', date: '2026-10-29' }])
  assert.ok(!JSON.stringify(shown).includes('小明'), 'an API-sent nick is never carried to the page')
  assert.deepEqual(visibleIdeas(undefined), [])
})

test('admin panel: three states, show / withdraw only where they make sense, bad lists are rejected', () => {
  assert.deepEqual(Object.keys(IDEA_STATE_LABEL).sort(), ['pending', 'published', 'withdrawn'])
  const row = (state: 'pending' | 'published' | 'withdrawn') => ({ id: 1, text: 't', nick: '群友', state, submittedAt: '2026-10-30T00:00:00.000Z' })
  assert.deepEqual([canShow(row('pending')), canShow(row('withdrawn')), canShow(row('published'))], [true, true, false])
  assert.deepEqual([canHide(row('pending')), canHide(row('withdrawn')), canHide(row('published'))], [false, false, true])
  assert.equal(isIdeaAdminList({ items: [row('pending')] }), true)
  assert.equal(isIdeaAdminList({ items: [{ ...row('pending'), state: 'draft' }] }), false)
  assert.equal(isIdeaAdminList({ items: [{ ...row('pending'), id: 'a' }] }), false)
  assert.equal(isIdeaAdminList({}), false)
})

test('the public footer links to /ideas', () => {
  assert.ok(footerLinks(false).some(l => l.href === '/ideas' && l.label === '点子墙'))
  assert.ok(footerLinks(true).some(l => l.href === '/ideas'))
})

test('paging: only a well-formed cursor becomes a URL, and pages merge without repeats', () => {
  assert.equal(ideasPageUrl('/api/public/ideas', '2026-10-30T01:02:03.000Z~42'), '/api/public/ideas?before=2026-10-30T01%3A02%3A03.000Z~42')
  for (const bad of [undefined, null, '', 'x', 42, '2026-10-30T01:02:03.000Z~0', 'https://evil.example/?x=1']) assert.equal(ideasPageUrl('/api/public/ideas', bad), undefined)
  assert.deepEqual(mergeById([{ id: 3 }, { id: 2 }], [{ id: 2 }, { id: 1 }]).map(i => i.id), [3, 2, 1])
})
