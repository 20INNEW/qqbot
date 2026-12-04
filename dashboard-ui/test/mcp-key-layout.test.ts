/** #1528: at 390 the key list's 「已吊销（日期）」 keeps 「已吊销」 on one line, and the
 * grant time says 北京时间. Synthetic account only (mock-api-server). */
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { ViteDevServer } from 'vite'
import { cdp, downloadChrome, freePort, localChrome, waitForChrome } from './chrome-page.ts'
import { chromeLockedTest } from './chrome-locked-test.ts'
import { createTestServer } from './vite-test-server.ts'
import { mockDashboardReady, waitForServer } from './wait-for-server.ts'

type Phrase = { text: string; full: string; lines: number; right: number }
type Layout = {
  inner: number
  scroll: number
  revoked: Phrase | null
  grant: Phrase | null
  revokeButton: Phrase | null
}

const MEASURE = `(() => { try {
  const linesOf = (el, needle) => {
    const node = [...el.childNodes].find(n => n.nodeType === Node.TEXT_NODE && (n.textContent || '').includes(needle))
    if (!node) return null
    const at = node.textContent.indexOf(needle)
    const range = document.createRange()
    range.setStart(node, at)
    range.setEnd(node, at + needle.length)
    const rects = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0)
    const tops = new Set(rects.map(r => Math.round(r.top)))
    return { text: needle, full: el.textContent || '', lines: tops.size, right: Math.max(0, ...rects.map(r => r.right)) }
  }
  const status = [...document.querySelectorAll('[data-testid="mcp-key-status"]')].find(el => (el.textContent || '').includes('已吊销'))
  const grant = document.querySelector('[data-testid="mcp-grant-time"]')
  const button = [...document.querySelectorAll('button')].find(el => (el.textContent || '').trim() === '吊销')
  if (!status || !grant || !button) return null
  return {
    inner: window.innerWidth,
    scroll: document.documentElement.scrollWidth,
    revoked: linesOf(status, '已吊销'),
    grant: linesOf(grant, '（北京时间）'),
    revokeButton: linesOf(button, '吊销'),
  }
} catch (error) { return { error: String(error && error.stack || error) } } })()`

chromeLockedTest('390 宽：已吊销不拆开，授权时间标北京时间', 180_000, async () => {
  const chromeBin = localChrome() ?? await downloadChrome()
  const apiPort = await freePort()
  const profile = mkdtempSync(path.join(tmpdir(), 'mcp-key-layout-'))
  const dist = path.join(profile, 'dist')
  mkdirSync(dist)
  const api: ChildProcess = spawn(process.execPath, [
    path.join(import.meta.dirname, 'mock-api-server.mjs'),
    '--dist', dist,
    '--data', path.join(import.meta.dirname, 'mock-showcase.json'),
    '--port', String(apiPort),
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  let vite: ViteDevServer | undefined
  let chrome: ChildProcess | undefined
  let browser: ReturnType<typeof cdp> | undefined
  let page: ReturnType<typeof cdp> | undefined
  try {
    await waitForServer(api, {
      ready: mockDashboardReady(apiPort),
      url: `http://127.0.0.1:${apiPort}/api/public/meta`,
    })
    const signed = await fetch(`http://127.0.0.1:${apiPort}/__mock/viewer`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tier: 'email' }),
    })
    assert.equal(signed.ok, true, 'mock viewer')
    vite = await createTestServer({
      root: path.join(import.meta.dirname, '..'),
      configFile: path.join(import.meta.dirname, '../vite.config.ts'),
      cacheDir: path.join(profile, 'vite'),
      logLevel: 'error',
      server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, proxy: { '/api': `http://127.0.0.1:${apiPort}` } },
    })
    await vite.listen()
    const address = vite.httpServer?.address()
    const webPort = address && typeof address === 'object' ? address.port : 0
    assert.ok(webPort, 'vite did not listen')
    const debugPort = await freePort()
    chrome = spawn(chromeBin, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
      '--no-first-run', '--no-default-browser-check',
      `--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(profile, 'chrome')}`,
    ], { stdio: ['ignore', 'ignore', 'pipe'] })
    const version = await waitForChrome(debugPort, chrome)
    browser = cdp(version.webSocketDebuggerUrl)
    const created = await browser.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string }
    const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as { id: string; webSocketDebuggerUrl: string }[]
    const tab = list.find(item => item.id === created.targetId)
    assert.ok(tab, 'chrome tab missing')
    page = cdp(tab.webSocketDebuggerUrl)
    await page.send('Page.enable')

    const read = async (width: number) => {
      await page!.send('Emulation.setDeviceMetricsOverride', { width, height: width === 390 ? 844 : 900, deviceScaleFactor: 1, mobile: width === 390 })
      await page!.send('Page.navigate', { url: `http://127.0.0.1:${webPort}/account` })
      for (let i = 0; i < 400; i++) {
        const result = await page!.send('Runtime.evaluate', { expression: MEASURE, returnByValue: true })
        const value = (result.result as { value?: Layout | null }).value
        if (value && 'error' in value) assert.fail(`measure failed: ${JSON.stringify(value)}`)
        if (value?.revoked && value.grant && value.revokeButton) return value
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      return null
    }

    const phone = await read(390)
    if (!phone) {
      const diag = await page.send('Runtime.evaluate', { expression: MEASURE, returnByValue: true })
      assert.fail(`390 account page did not show the revoked key and the grant time: ${JSON.stringify((diag.result as { value?: unknown }).value)}`)
    }
    assert.equal(phone.inner, 390)
    assert.ok(phone.scroll <= 390, `390 page is wider than the screen: ${phone.scroll}`)
    assert.equal(phone.revoked?.text, '已吊销')
    assert.equal(phone.revoked?.lines, 1, `已吊销 split onto ${phone.revoked?.lines} lines`)
    assert.ok((phone.revoked?.right ?? 0) <= 390, `已吊销 ends at ${phone.revoked?.right}`)
    assert.match(phone.grant?.full ?? '', /10-28 17:30（北京时间）/)
    assert.equal(phone.grant?.lines, 1, `北京时间 split onto ${phone.grant?.lines} lines`)
    assert.equal(phone.revokeButton?.lines, 1, `吊销 button split onto ${phone.revokeButton?.lines} lines`)

    const desktop = await read(1280)
    assert.ok(desktop, '1280 account page did not lay out')
    assert.equal(desktop.inner, 1280)
    assert.ok(desktop.scroll <= 1280, `1280 page is wider than the screen: ${desktop.scroll}`)
    assert.equal(desktop.revoked?.lines, 1)
    assert.match(desktop.grant?.full ?? '', /10-28 17:30（北京时间）/)
  } finally {
    page?.close()
    browser?.close()
    chrome?.kill()
    await vite?.close()
    api.kill()
  }
})
