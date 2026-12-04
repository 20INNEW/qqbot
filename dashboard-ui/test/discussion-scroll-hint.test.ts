/** #1493: on a phone the topic row scrolls inside the header, and the date icon button is a real tap target.
 * Two phone widths (390, 320), 16 topics:
 * - the row that can still scroll shows a fade on that edge; at the end of the scroll the fade is gone;
 * - the fade never takes taps or hides the chips under it from the pointer (pointer-events: none);
 * - the date button's tap area (its box plus the invisible margin around it) is at least 44x44. */
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { ViteDevServer } from 'vite'
import { cdp, downloadChrome, freePort, localChrome, waitForChrome } from './chrome-page.ts'
import { chromeLockedTest } from './chrome-locked-test.ts'
import { headerDataset } from './discussion-header-data.ts'
import { createTestServer } from './vite-test-server.ts'
import { mockDashboardReady, waitForServer } from './wait-for-server.ts'

const WIDTHS = [390, 320]
/** Keep the first N topic folders of the API answer, so one dataset serves every count. */
const LIMIT_TOPICS = `(() => {
  const original = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const res = await original(input, init)
    const url = typeof input === 'string' ? input : input.url
    const keep = /^topics:(\\d+)$/.exec(window.name)
    if (!keep || !/\\/api\\/public\\/topics(\\?|$)/.test(url) || url.includes('id=')) return res
    const body = await res.clone().json()
    return new Response(JSON.stringify({ ...body, items: body.items.slice(0, Number(keep[1])) }), { status: res.status, headers: { 'content-type': 'application/json' } })
  }
})()`


const OP = (kind: string) => `Number(getComputedStyle(document.querySelector('[data-scroll-fade="${kind}"]')).opacity)`
const ROW = `document.querySelector('[aria-label="话题"]')`
/** Ready once the 16 topics are in and fonts are loaded; scrolls the row to its start. */
const TOP = `(() => {
  const row = ${ROW}
  const date = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').startsWith('日期范围'))
  if (!row || !date || row.querySelectorAll('button').length < 10) return null
  if (document.fonts && document.fonts.status !== 'loaded') return null
  row.scrollIntoView({ block: 'center' })
  row.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  const first = row.querySelector('button').getBoundingClientRect()
  const c = date.getBoundingClientRect(), cx = c.left + c.width / 2, cy = c.top + c.height / 2
  // The tap area is what a finger hits: probe 22px from the centre on each side, 0.1px inside a 44x44 square.
  const hit = (dx, dy) => date.contains(document.elementFromPoint(cx + dx, cy + dy))
  return {
    scrollable: row.scrollHeight > row.clientHeight + 1 || row.scrollWidth > row.clientWidth + 1,
    fadePointer: [...row.parentElement.querySelectorAll('[data-scroll-fade]')].map(f => getComputedStyle(f).pointerEvents),
    chipHit: row.contains(document.elementFromPoint(first.left + first.width / 2, first.top + first.height / 2)),
    box: [c.left, c.width, c.height].map(Math.round), tap: [hit(-21.9, 0), hit(21.9, 0), hit(0, -21.9), hit(0, 21.9)],
  }
})()`
const poll = async <T>(read: () => Promise<T | null | undefined>, done: (value: T) => boolean) => {
  let value: T | null | undefined
  for (let i = 0; i < 100; i++) {
    value = await read()
    if (value != null && done(value)) return value
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return value ?? null
}

chromeLockedTest('话题行有滚动提示，日期按钮点击区不小于 44px', 300_000, async () => {
  const chromeBin = localChrome() ?? await downloadChrome()
  const apiPort = await freePort()
  const profile = mkdtempSync(path.join(tmpdir(), 'discussion-header-'))
  const dist = path.join(profile, 'dist')
  mkdirSync(dist)
  const data = path.join(profile, 'header.json')
  writeFileSync(data, JSON.stringify(headerDataset(16, 1234)))
  const api: ChildProcess = spawn(process.execPath, [
    path.join(import.meta.dirname, 'mock-api-server.mjs'), '--dist', dist, '--data', data, '--port', String(apiPort),
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  let vite: ViteDevServer | undefined
  let chrome: ChildProcess | undefined
  let browser: ReturnType<typeof cdp> | undefined
  let page: ReturnType<typeof cdp> | undefined
  try {
    await waitForServer(api, { ready: mockDashboardReady(apiPort), url: `http://127.0.0.1:${apiPort}/api/public/meta`, deadlineMs: 60_000 })
    vite = await createTestServer({
      configFile: path.join(import.meta.dirname, '../vite.config.ts'),
      cacheDir: path.join(profile, 'vite'),
      optimizeDeps: { include: ['react-day-picker', 'react-day-picker/locale'] },
      logLevel: 'error',
      server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, proxy: { '/api': `http://127.0.0.1:${apiPort}` } },
    })
    await vite.listen()
    const address = vite.httpServer?.address()
    const webPort = address && typeof address === 'object' ? address.port : 0
    assert.ok(webPort, 'vite did not listen')
    const debugPort = await freePort()
    chrome = spawn(chromeBin, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
      `--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(profile, 'chrome')}`,
    ], { stdio: ['ignore', 'ignore', 'pipe'] })
    const version = await waitForChrome(debugPort, chrome)
    browser = cdp(version.webSocketDebuggerUrl)
    const created = await browser.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string }
    const tabs = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as { id: string; webSocketDebuggerUrl: string }[]
    const tab = tabs.find(item => item.id === created.targetId)
    assert.ok(tab, 'chrome tab missing')
    page = cdp(tab.webSocketDebuggerUrl)
    await page.send('Page.enable')
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: LIMIT_TOPICS })
    // The mock data is from September 2026: fix "today" inside it, so the calendar opens on a month with rows
    // whatever day the test runs.
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const Real = Date, fixed = Real.parse('2026-09-30T04:00:00Z'); class FixedDate extends Real { constructor(...args) { if (args.length) super(...args); else super(fixed) } static now() { return fixed } } window.Date = FixedDate })()` })
    // Buttons animate size changes, and a headless tab may not run those animations: read the final layout.
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `document.addEventListener('DOMContentLoaded', () => { const style = document.createElement('style'); style.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}'; document.head.append(style) })` })

    const evaluate = async <T>(expression: string) => ((await page!.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result as { value?: T }).value
    for (const width of WIDTHS) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height: 640, deviceScaleFactor: 1, mobile: true })
      await page.send('Page.navigate', { url: 'about:blank' })
      await page.send('Runtime.evaluate', { expression: `window.name = 'topics:16'` })
      await page.send('Page.navigate', { url: `http://127.0.0.1:${webPort}/discussions` })
      const h = await poll(() => evaluate<{ scrollable: boolean; fadePointer: string[]; chipHit: boolean; tap: boolean[]; box: number[] } | null>(TOP), () => true)
      assert.ok(h, `${width}px: header did not lay out`)
      assert.equal(h.scrollable, true, `${width}px: 16 topics should overflow the row`)
      assert.equal(await poll(() => evaluate<number>(OP('below')), v => v === 1), 1, `${width}px: no fade on the edge that still scrolls`)
      assert.deepEqual(h.fadePointer, ['none', 'none'], `${width}px: a fade takes pointer events`)
      assert.equal(h.chipHit, true, `${width}px: the first chip is covered`)
      assert.deepEqual(h.tap, [true, true, true, true], `${width}px: the date button tap area is under 44x44 (left, right, top, bottom: ${h.tap}; box ${h.box})`)
      await evaluate(`${ROW}.scrollTo({ top: ${ROW}.scrollHeight, left: ${ROW}.scrollWidth, behavior: 'instant' })`)
      assert.equal(await poll(() => evaluate<number>(OP('below')), v => v === 0), 0, `${width}px: the fade stays at the end of the scroll`)
    }
  } finally {
    page?.close()
    browser?.close()
    chrome?.kill()
    await vite?.close()
    api.kill()
  }
})
