/** Admin 模型 page (#960, #988): the Worker's refusal messages pass through parseResponse instead of being
 * swallowed as generic 400 fallback text. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ApiError, parseResponse } from '../src/api.ts'

const route = readFileSync(new URL('../../gateway/worker/admin-models-route.js', import.meta.url), 'utf8')

test('the Worker refusal texts are preserved by parseResponse', async () => {
  const messages = [...route.matchAll(/json\(400, \{ error: "([^"]+)" \}\)/g)].map(m => m[1])
  assert.equal(messages.length, 2)
  // #988: a model the group Worker cannot call, and no answer from it; both are constants in the route.
  const fixed = [...route.matchAll(/^const (?:UNAVAILABLE|UNKNOWN) = "([^"]+)";$/gm)].map(m => m[1])
  assert.equal(fixed.length, 2)
  for (const message of [...messages, ...fixed]) {
    const res = new Response(JSON.stringify({ error: message }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })
    await assert.rejects(
      () => parseResponse(res),
      (err: unknown) => err instanceof ApiError && err.kind === 'http' && err.status === 400 && err.message === message,
      message,
    )
  }
})
