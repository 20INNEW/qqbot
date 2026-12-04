/** #1359: SafeText shows plain text until the markdown renderer arrives, never a blank, and never an unfiltered account number. */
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

test('SafeText fallback is the text itself with account numbers dropped', async () => {
  const { SafeText } = await vite.ssrLoadModule('/src/components/site/SafeText.tsx') as typeof import('../src/components/site/SafeText.tsx')
  // Static render does not wait for the lazy chunk, so this is exactly what a visitor sees first.
  const html = renderToStaticMarkup(createElement(SafeText, { text: '回复 群友 7（80861001）：看 **图**。' }))
  assert.match(html, /prose-safe/)
  assert.match(html, /看/)
  assert.equal(html.includes('80861001'), false)
})
