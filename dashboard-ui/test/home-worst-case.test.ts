/** break-ui (PR #1472): the home page with the worst-case, empty and one-item mock data. A long topic name stays inside
 * its folder card and the type labels on its sheets stay on one line; an entry with no source never says
 * 「整理自 0 次提问」; last year's 信息截至 keeps its year; zero counts are left out. With no answers 最新答案 says
 * so instead of a heading over nothing, and there is no row of zeros; with one answer it is shown once, not twice. Measured in real
 * Chrome at 390 and 320, where the folders broke. */
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { downloadChrome, freePort, localChrome } from './chrome-page.ts'
import { chromeLockedTest } from './chrome-locked-test.ts'
import { createTestServer } from './vite-test-server.ts'
import { mockDashboardReady, waitForServer } from './wait-for-server.ts'

type Laid = {
  spills: string[]; tallLabels: string[]; zeroSources: boolean; shortDate: boolean; fullDate: boolean
  latestHeading: boolean; latestEmpty: boolean; zeroCells: string[]; statsRow: boolean; mains: string[]; scroll: number
}

const LAYOUT = `(() => {
  const main = document.querySelector('main')
  const text = main ? main.innerText : ''
  const spills = []
  for (const card of document.querySelectorAll('main a[aria-label*="个文件"]')) {
    const c = card.getBoundingClientRect()
    for (const el of card.querySelectorAll('span')) {
      if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue
      const r = el.getBoundingClientRect()
      if (r.width && (r.bottom > c.bottom + 1 || r.right > c.right + 1 || r.left < c.left - 1)) spills.push(el.textContent.trim().slice(0, 20))
    }
  }
  // A type label on a folder sheet is one short line; stacked one character per line it is much taller than wide.
  const tallLabels = [...document.querySelectorAll('main a[aria-label*="个文件"] .font-sans.font-bold')]
    .filter(el => { const r = el.getBoundingClientRect(); return r.height > 24 }).map(el => el.textContent.trim())
  const stats = document.querySelector('main [aria-label="数据"]')
  const zeroCells = stats ? [...stats.querySelectorAll('span')].filter(el => el.textContent.trim() === '0').map(el => el.previousElementSibling ? el.previousElementSibling.textContent : '?') : []
  const headings = [...document.querySelectorAll('main h2')].map(h => h.textContent.trim())
  return {
    spills, tallLabels, zeroCells, statsRow: !!stats,
    zeroSources: text.includes('整理自 0 次提问'),
    shortDate: /截至 11-20(?!\\d)/.test(text),
    fullDate: text.includes('2025-11-20'),
    latestHeading: headings.includes('最新答案'),
    latestEmpty: text.includes('第一批答案还在整理'),
    mains: [...document.querySelectorAll('main a[href^="/a/"]')].map(a => a.getAttribute('href')),
    scroll: document.documentElement.scrollWidth - window.innerWidth,
  }
})()`

async function laid(browser: Browser, origin: string, width: number): Promise<Laid> {
  const page = await browser.newPage({ viewport: { width, height: 844 } })
  try {
    await page.goto(`${origin}/`, { waitUntil: 'networkidle' })
    await page.locator('#home-q').waitFor()
    await page.waitForTimeout(400)
    return await page.evaluate(LAYOUT) as Laid
  } finally {
    await page.close()
  }
}

chromeLockedTest('首页在最坏情况、空、只有一条的数据下不坏（break-ui）', 300_000, async () => {
  const chromeBin = localChrome() ?? await downloadChrome()
  const apiPort = await freePort()
  const profile = mkdtempSync(path.join(tmpdir(), 'home-worst-case-'))
  let api: ChildProcess | undefined
  const serve = async (data: string) => {
    api?.kill()
    if (api) await new Promise(resolve => api!.once('exit', resolve))
    api = spawn(process.execPath, [path.join(import.meta.dirname, 'mock-api-server.mjs'), '--dist', profile, '--data', path.join(import.meta.dirname, data), '--port', String(apiPort)], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitForServer(api, { ready: mockDashboardReady(apiPort), url: `http://127.0.0.1:${apiPort}/api/public/meta` })
  }
  let vite: Awaited<ReturnType<typeof createTestServer>> | undefined
  let browser: Browser | undefined
  try {
    await serve('mock-worst.json')
    vite = await createTestServer({
      configFile: path.join(import.meta.dirname, '../vite.config.ts'),
      cacheDir: path.join(profile, 'vite'),
      logLevel: 'error',
      server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, proxy: { '/api': `http://127.0.0.1:${apiPort}` } },
    })
    await vite.listen()
    const address = vite.httpServer?.address()
    const webPort = address && typeof address === 'object' ? address.port : 0
    assert.ok(webPort, 'vite did not listen')
    const origin = `http://127.0.0.1:${webPort}`
    browser = await chromium.launch({ executablePath: chromeBin, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })

    for (const width of [390, 320]) {
      const at = await laid(browser, origin, width)
      const where = `最坏情况 ${width}`
      assert.ok(at.scroll <= 0, `${where}: page is ${at.scroll}px wider than the screen`)
      assert.deepEqual(at.spills, [], `${where}: text runs out of its topic folder: ${JSON.stringify(at.spills)}`)
      assert.deepEqual(at.tallLabels, [], `${where}: a sheet's type label stacks vertically: ${JSON.stringify(at.tallLabels)}`)
      assert.equal(at.zeroSources, false, `${where}: 「整理自 0 次提问」 is back`)
      assert.equal(at.shortDate, false, `${where}: last year's 信息截至 shows without its year`)
      assert.equal(at.fullDate, true, `${where}: last year's 信息截至 (2025-11-20) is missing`)
      assert.deepEqual(at.zeroCells, [], `${where}: a count of 0 is shown: ${JSON.stringify(at.zeroCells)}`)
    }

    await serve('mock-empty.json')
    const empty = await laid(browser, origin, 390)
    assert.equal(empty.latestEmpty, true, '空: 「最新答案」 says nothing about there being no answers yet')
    assert.equal(empty.statsRow, false, '空: the stats row is shown with no answers')

    await serve('mock-one.json')
    const one = await laid(browser, origin, 1280)
    assert.equal(one.latestHeading, true, '只有一条: 「最新答案」 is missing')
    assert.equal(new Set(one.mains).size, one.mains.length, `只有一条: the same answer is linked twice on the home page: ${JSON.stringify(one.mains)}`)
  } finally {
    await browser?.close()
    await vite?.close()
    api?.kill()
  }
})
