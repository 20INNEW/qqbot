/** #1064: the page drops account numbers before markdown, even when the API text still has them. */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/server', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
after(async () => { await vite.close() })
const { createElement } = await import('react')
const { renderToStaticMarkup } = await import('react-dom/server')
const { default: SafeText } = await vite.ssrLoadModule('/src/components/site/SafeMarkdown.tsx') as typeof import('../src/components/site/SafeMarkdown.tsx')

test('SafeText drops an account number before markdown', () => {
  const html = renderToStaticMarkup(createElement(SafeText, { text: '回复 群友 7（80861001）：看图。端口 8080。' }))
  assert.equal(html.includes('80861001'), false)
  assert.equal(html.includes('（）'), false)
  assert.match(html, /群友 7/)
  assert.match(html, /看图/)
  assert.match(html, /8080/)
})

test('SafeText keeps a bare 0 and a tech word, and drops a 9-digit account', () => {
  const html = renderToStaticMarkup(createElement(SafeText, { text: 'AKS 比分 3∶0。top: 0, left: 0。claim_count=0。回复 123456789：仍在。' }))
  assert.match(html, /AKS/)
  assert.match(html, /3∶0/)
  assert.match(html, /top: 0, left: 0/)
  assert.match(html, /claim_count=0/)
  assert.equal(html.includes('123456789'), false)
})

test('SafeText keeps digits inside a source link and drops a reply account', () => {
  globalThis.location = new URL('https://example.com/') as unknown as Location
  const id = '88888888-1111-4222-8333-555555555555'
  const html = renderToStaticMarkup(createElement(SafeText, { text: `见 [来源](/entries?id=${id})。回复 909090909：看图。` }))
  assert.match(html, new RegExp(`href="/entries\\?id=${id}"`))
  assert.equal(html.includes('909090909'), false)
  assert.match(html, /看图/)
})
