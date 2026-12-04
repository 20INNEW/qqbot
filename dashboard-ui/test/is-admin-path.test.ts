/** #1358: only /admin and /admin/... load the admin chunk; look-alike prefixes stay on the public site. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAdminPath } from '../src/adminPath.ts'

test('isAdminPath matches /admin and paths under /admin/', () => {
  for (const p of ['/admin', '/admin/', '/admin/data', '/admin/data/x']) assert.equal(isAdminPath(p), true, p)
})

test('isAdminPath rejects look-alike prefixes and other routes', () => {
  for (const p of ['/administrator', '/admin2', '/adminx/y', '/Admin', '/', '/entries', '/x/admin', '']) assert.equal(isAdminPath(p), false, p)
})
