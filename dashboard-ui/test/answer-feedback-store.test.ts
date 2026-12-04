/** 有用/没用 stored on the server (#1204): the click rules and the requests, with a fake fetch. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canVote, chooseStored, saveFeedback, selectionOf, voteLoader, FEEDBACK_PATH } from '../src/public/answer-feedback.ts'

const TURN = '11111111-2222-4333-8444-555555555555'
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

test('only a server turn id can be voted on', () => {
  assert.equal(canVote(TURN), true)
  assert.equal(canVote('turn-9'), false)
  assert.equal(canVote(undefined), false)
})

test('a stored choice is restored, and clicking it again does not clear it', () => {
  const sel = selectionOf({ vote: 'down', reason: 'slow', locked: false })
  assert.deepEqual(sel, { vote: '踩', reason: '太慢' })
  assert.deepEqual(chooseStored(sel, '踩', false), { selection: sel, save: null, event: null })
  assert.deepEqual(chooseStored(sel, '太慢', false), { selection: sel, save: null, event: null })
  assert.deepEqual(selectionOf(null), { vote: null, reason: null })
})

test('a like saves at once; a dislike saves only with its reason; after the one change the other vote is closed', () => {
  const none = { vote: null, reason: null }
  assert.deepEqual(chooseStored(none, '赞', false).save, { vote: 'up' })
  const down = chooseStored(none, '踩', false)
  assert.equal(down.save, null)
  assert.deepEqual(chooseStored(down.selection, '没回答问题', false).save, { vote: 'down', reason: 'off_target' })
  const liked = selectionOf({ vote: 'up', reason: null, locked: false })
  assert.deepEqual(chooseStored(liked, '踩', false).selection, { vote: '踩', reason: null })
  assert.deepEqual(chooseStored(liked, '踩', true), { selection: liked, save: null, event: null })
})

test('saveFeedback posts the turn id and the fixed code, and maps 409 to the stored choice', async () => {
  const calls: { url: string; body: string }[] = []
  const ok: typeof fetch = async (url, init) => { calls.push({ url: String(url), body: String(init?.body) }); return json(200, { vote: 'down', reason: 'slow', locked: false }) }
  assert.deepEqual(await saveFeedback(TURN, { vote: 'down', reason: 'slow' }, ok), { status: 'saved', stored: { vote: 'down', reason: 'slow', locked: false } })
  assert.equal(calls[0].url, FEEDBACK_PATH)
  assert.deepEqual(JSON.parse(calls[0].body), { turnId: TURN, vote: 'down', reason: 'slow' })
  const locked: typeof fetch = async () => json(409, { code: 'locked', vote: 'up', reason: null, locked: true })
  assert.deepEqual(await saveFeedback(TURN, { vote: 'up' }, locked), { status: 'locked', stored: { vote: 'up', reason: null, locked: true } })
  const off: typeof fetch = async () => json(404, { error: 'not found' })
  assert.deepEqual(await saveFeedback(TURN, { vote: 'up' }, off), { status: 'unavailable' })
  const down: typeof fetch = async () => { throw new TypeError('offline') }
  assert.deepEqual(await saveFeedback(TURN, { vote: 'up' }, down), { status: 'unavailable' })
})

test('answers on screen are looked up with one request, and a failed lookup shows nothing', async () => {
  const urls: string[] = []
  const other = '99999999-2222-4333-8444-555555555555'
  const f: typeof fetch = async url => { urls.push(String(url)); return json(200, { items: { [TURN]: { vote: 'up', reason: null, locked: false } } }) }
  const load = voteLoader(f)
  const [a, b] = await Promise.all([load(TURN), load(other)])
  assert.deepEqual(a, { vote: 'up', reason: null, locked: false })
  assert.equal(b, null)
  assert.equal(urls.length, 1)
  assert.match(urls[0], new RegExp(`^${FEEDBACK_PATH}\\?turns=`))
  const failing = voteLoader(async () => { throw new Error('down') })
  assert.equal(await failing(TURN), null)
})
