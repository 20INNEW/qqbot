/** #741: the level badge rides on every contributor name, and is absent when the person hid it. */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { monthsLabel } from '../src/public/present.ts'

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
const { ContributorName } = await vite.ssrLoadModule('/src/public/ContributorName.tsx') as typeof import('../src/public/ContributorName.tsx')

test('#741: a contributor name carries the level and time in the group; a hidden level shows nothing', () => {
  const shown = renderToStaticMarkup(createElement(ContributorName, { person: { name: '张三', profile: '张三', level: { rank: 3, name: '填坑人', months: 7 } } }))
  assert.match(shown, /张三/)
  assert.match(shown, /填坑人/)
  assert.match(shown, /入群 7 个月/)
  const hidden = renderToStaticMarkup(createElement(ContributorName, { person: { name: '奶龙12号' } }))
  assert.doesNotMatch(hidden, /入群|填坑人|路过/)
})

test('#741: months under one read as 不到 1 个月', () => {
  assert.equal(monthsLabel(0), '入群不到 1 个月')
  assert.equal(monthsLabel(27), '入群 27 个月')
})
