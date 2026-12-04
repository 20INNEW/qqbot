/** #1633: a visitor on the desktop home page can see search without knowing Ctrl/⌘ K.
 * The header SearchTrigger stays visible at 1280 and 1440 and opens the command palette,
 * which lands on /search. At 390 the phone bar already had that icon button; the ask box
 * stays the first-screen action. */
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { downloadChrome, freePort, localChrome } from './chrome-page.ts'
import { chromeLockedTest } from './chrome-locked-test.ts'
import { createTestServer } from './vite-test-server.ts'
import { mockDashboardReady, waitForServer } from './wait-for-server.ts'

const SEARCH = 'header button[aria-label="搜索（快捷键 Ctrl K）"]'

async function openHome(page: Page, origin: string, width: number) {
  await page.setViewportSize({ width, height: width < 640 ? 844 : 800 })
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: '做 agent 卡住了？先问问我。' }).waitFor()
  await page.locator('#home-q').waitFor()
}

async function searchBox(page: Page) {
  const button = page.locator(SEARCH)
  await button.waitFor({ state: 'visible' })
  const box = await button.boundingBox()
  assert.ok(box, 'search button has no box')
  return { button, box }
}

chromeLockedTest('桌面首页看得到搜索，点开命令面板；390 仍是手机上的图标按钮', 180_000, async () => {
  const chromeBin = localChrome() ?? await downloadChrome()
  const apiPort = await freePort()
  const profile = mkdtempSync(path.join(tmpdir(), 'home-search-entry-'))
  const api: ChildProcess = spawn(process.execPath, [
    path.join(import.meta.dirname, 'mock-api-server.mjs'),
    '--dist', profile,
    '--data', path.join(import.meta.dirname, 'mock-showcase.json'),
    '--port', String(apiPort),
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  let vite: Awaited<ReturnType<typeof createTestServer>> | undefined
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    await waitForServer(api, { ready: mockDashboardReady(apiPort), url: `http://127.0.0.1:${apiPort}/api/public/meta` })
    await fetch(`http://127.0.0.1:${apiPort}/__mock/viewer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tier: 'visitor' }),
    })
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
    const shots = '/opt/cursor/artifacts'
    const saveShots = existsSync(shots)

    for (const width of [1280, 1440]) {
      const page = await browser.newPage()
      await openHome(page, origin, width)
      const { button, box } = await searchBox(page)
      assert.ok(box.width >= 100 && box.height >= 40, `${width} search button is ${box.width}x${box.height}`)
      assert.ok(box.x >= 0 && box.x + box.width <= width + 1, `${width} search button sits outside the page`)
      assert.match(await button.innerText(), /搜索/, `${width} search button has no 搜索 label`)
      assert.equal(await page.locator(SEARCH).count(), 1, `${width} expected one header search button`)
      assert.equal(await page.getByRole('button', { name: '问夹夹' }).count(), 1, `${width} home should keep the ask box, not a header 问夹夹`)
      const slack = await page.evaluate(() => {
        const row = document.querySelector('header')?.firstElementChild
        if (!row) return 999
        const kids = [...row.children].map(el => el.getBoundingClientRect())
        return Math.max(...kids.map(b => b.bottom)) - Math.min(...kids.map(b => b.top)) - Math.max(...kids.map(b => b.height))
      })
      assert.ok(slack <= 4, `${width} header row wraps by ${slack}px`)
      if (saveShots && width === 1280) await page.screenshot({ path: path.join(shots, 'home-search-1280.png') })
      await button.click()
      await page.getByRole('dialog', { name: '搜索与跳转' }).waitFor()
      await page.getByRole('combobox').fill('agent')
      await page.keyboard.press('Enter')
      await page.waitForURL(/\/search\?q=/)
      const url = new URL(page.url())
      assert.equal(url.pathname, '/search', `${width} palette did not open /search`)
      assert.equal(url.searchParams.get('q'), 'agent')
      await page.close()
    }

    const phone = await browser.newPage()
    await openHome(phone, origin, 390)
    const { button, box } = await searchBox(phone)
    assert.ok(box.width >= 32 && box.width <= 44 && box.height >= 32 && box.height <= 44, `390 search button changed size: ${box.width}x${box.height}`)
    assert.equal((await button.innerText()).trim(), '', '390 search button grew a text label')
    assert.equal(await phone.locator(SEARCH).count(), 1)
    assert.equal(await phone.getByRole('button', { name: '问夹夹' }).count(), 1)
    await phone.getByRole('button', { name: '打开菜单' }).waitFor()
    assert.equal(await phone.getByRole('navigation', { name: '主导航' }).isVisible().catch(() => false), false, '390 shows the desktop nav')
    if (saveShots) await phone.screenshot({ path: path.join(shots, 'home-search-390.png') })
    await button.click()
    await phone.getByRole('dialog', { name: '搜索与跳转' }).waitFor()
    assert.equal(new URL(phone.url()).pathname, '/', '390 search click left the home page')
    await phone.close()
  } finally {
    await browser?.close()
    await vite?.close()
    api.kill()
  }
})
