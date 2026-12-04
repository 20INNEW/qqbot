/** Subscription mail (#1035): the switches' state, which switches show, the unsubscribe link, the release the Worker mails. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailState, shownKinds, unsubscribeParams } from '../src/public/mail-settings.ts'
import { latestReleaseMail } from '../release-notes.ts'
import { parseRoute } from '../src/public/route.ts'

test('mail state: only the shape the Worker sends', () => {
  assert.deepEqual(mailState({ weekly: true, release: false, available: true }), { weekly: true, release: false, available: true })
  for (const bad of [null, 'x', {}, { weekly: true, available: true }, { weekly: 1, release: false, available: true }]) assert.equal(mailState(bad), null)
})

test('switches show while sending is on, or to turn an existing subscription off', () => {
  assert.deepEqual(shownKinds(null), [])
  assert.deepEqual(shownKinds({ weekly: false, release: false, available: false }), [])
  assert.deepEqual(shownKinds({ weekly: false, release: true, available: false }), ['release'])
  assert.deepEqual(shownKinds({ weekly: false, release: false, available: true }), ['weekly', 'release'])
})

test('unsubscribe link: account id, kind and token from the fragment, nothing else accepted', () => {
  const t = 'a'.repeat(64)
  assert.deepEqual(unsubscribeParams(`#u=0f2c-uid&k=weekly&t=${t}`), { u: '0f2c-uid', k: 'weekly', t })
  assert.deepEqual(unsubscribeParams(`#u=x&k=release&t=${t}`), { u: 'x', k: 'release', t })
  for (const bad of ['', '#u=x', `#u=x&t=${t}`, `#u=x&k=daily&t=${t}`, `#u=a b&k=weekly&t=${t}`, '#u=x&k=weekly&t=zz']) assert.equal(unsubscribeParams(bad), null, bad)
  assert.equal(parseRoute('/unsubscribe', '').page, 'unsubscribe')
})

test('the release mail is the newest release, its body and the page HTML with the same rules', () => {
  const releases = [
    { version: 'v0.2.4', name: 'v0.2.4', body: '旧' },
    { version: 'v0.10.0', name: 'v0.10.0 · 第十版', date: '2026-11-02', body: '**网站**\n\n- 新的 [更新公告](/updates)\n- <b>不渲染 HTML</b>\n- ![图](https://x.example/a.png)' },
  ]
  const mail = latestReleaseMail(releases, 'https://site.example')!
  assert.equal(mail.version, 'v0.10.0')
  assert.equal(mail.anchor, 'v0-10-0')
  assert.equal(mail.date, '2026-11-02')
  assert.equal(mail.body, releases[1].body)
  assert.match(mail.html, /<strong>网站<\/strong>/)
  assert.match(mail.html, /<a href="\/updates">更新公告<\/a>/)
  assert.doesNotMatch(mail.html, /<b>|<img/)
  assert.equal(latestReleaseMail([], 'https://site.example'), null)
})
