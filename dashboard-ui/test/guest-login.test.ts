/** The signed-out home page and login (#475). Since PR #1472 the home page has no login banner: login is the header's
 * one button, and the conversation asks for it after the free question. */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import react from '@vitejs/plugin-react'
import { releaseNotes } from '../release-notes.ts'
import { loginHrefFor } from '../src/public/guest-login.ts'

const root = path.resolve(import.meta.dirname, '..')
const sections = { interviews: false, reports: false }

test('the login entry returns to the current page and stays on /login', () => {
  assert.equal(loginHrefFor('/', ''), '/login?next=%2F')
  assert.equal(loginHrefFor('/entries', '?id=e1'), '/login?next=%2Fentries%3Fid%3De1')

})

test('the signed-out home page shows no 去登录 and no login link of its own', async () => {
  const vite: ViteDevServer = await createTestServer({
    root,
    configFile: false,
    // The dependency scan walks index.html into PublicSite, which imports virtual:release-notes (#1002).
    plugins: [react(), releaseNotes({ root, url: 'https://site.example' })],
    resolve: { alias: { '@': path.join(root, 'src') } },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  })
  try {
    const { createElement } = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const mod = await vite.ssrLoadModule('/src/public/HomePage.tsx') as {
      HomePage: (props: { sections: typeof sections; loginHref?: string; signedIn?: boolean }) => unknown
    }
    for (const signedIn of [false, true]) {
      const html = renderToStaticMarkup(createElement(mod.HomePage, { sections, loginHref: loginHrefFor('/', ''), signedIn })) as string
      assert.equal(html.includes('去登录'), false, `signedIn=${signedIn}: 去登录 on the home page`)
      assert.equal(html.includes('/login?'), false, `signedIn=${signedIn}: a login link in the home page body`)
      assert.match(html, /id="home-q"/, `signedIn=${signedIn}: the box is the first thing`)
    }
  } finally {
    await vite.close()
  }
})
