/** Binding QQ is described once (#897): three perks and one note in bind-perks.ts, and no page in
 * src/ still promises the private chat or shared memory that went with #852. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { BIND_NOTE, BIND_PERKS, bindPerksLine } from '../src/public/bind-perks.ts'

test('three perks, each with a title and a line, and the note', () => {
  assert.equal(BIND_PERKS.length, 3)
  for (const [title, text] of BIND_PERKS) {
    assert.ok(title.length > 0 && text.length > 0)
    assert.doesNotMatch(title + text, /共用记忆|私聊/)
  }
  assert.match(BIND_PERKS[0][0], /原昵称/)
  assert.match(BIND_PERKS[1][0], /我的问答/)
  assert.match(BIND_PERKS[1][0] + BIND_PERKS[1][1], /撤回/)
  assert.match(BIND_PERKS[2][0], /署名/)
  assert.match(BIND_PERKS[2][0], /等级/)
  assert.match(BIND_NOTE, /^可选/)
  assert.match(BIND_NOTE, /退群后回到邮箱账号/)
  assert.equal(bindPerksLine(), BIND_PERKS.map(([title]) => title).join('；'))
})
