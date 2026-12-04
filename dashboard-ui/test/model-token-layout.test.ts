/** #1125: the narrow-only hint above the table is visible at 390 and hidden at 1280 and 1440.
 * #1120: at 390 the 「各模型 token」 headers and number cells each stay on one line,
 * and the page does not scroll sideways. Wider widths keep the same rule. */
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { arch, homedir, platform, tmpdir } from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import net from 'node:net'
import { chromium, type Page } from 'playwright-core'
import { chromeLockedTest } from './chrome-locked-test.ts'
import { createTestServer } from './vite-test-server.ts'
import { mockDashboardReady, waitForServer } from './wait-for-server.ts'

const WIDTHS = [390, 1280, 1440] as const

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') { reject(new Error('no port')); return }
      const port = addr.port
      server.close(() => resolve(port))
    })
  })
}

function localChrome() {
  const candidates = [
    process.env.CHROME,
    '/usr/local/bin/google-chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ].filter((item): item is string => !!item)
  return candidates.find(item => existsSync(item))
}

function chromePlatform() {
  if (platform() === 'darwin') return arch() === 'arm64' ? 'mac-arm64' : 'mac-x64'
  if (platform() === 'linux') return 'linux64'
  return null
}

/** Same Chrome for Testing shell as the other layout tests. The Mac CI runner has no /usr/bin/google-chrome. */
async function downloadChrome() {
  const name = chromePlatform()
  if (!name) throw new Error(`no Chrome for ${platform()} ${arch()}; set CHROME`)
  const root = path.join(homedir(), '.cache', 'qqbot-chrome-for-testing')
  const binary = path.join(root, `chrome-headless-shell-${name}`, 'chrome-headless-shell')
  if (existsSync(binary)) return binary
  mkdirSync(root, { recursive: true })
  const index = await fetch('https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json')
  if (!index.ok) throw new Error(`chrome download list ${index.status}`)
  const listed = await index.json() as { channels: { Stable: { downloads: { 'chrome-headless-shell': { platform: string; url: string }[] } } } }
  const url = listed.channels.Stable.downloads['chrome-headless-shell'].find(item => item.platform === name)?.url
  if (!url) throw new Error(`no headless shell for ${name}`)
  const zip = path.join(root, 'chrome-headless-shell.zip')
  const file = await fetch(url)
  if (!file.ok || !file.body) throw new Error(`chrome download ${file.status}`)
  await pipeline(file.body, createWriteStream(zip))
  const { execFileSync } = await import('node:child_process')
  execFileSync('unzip', ['-qo', zip, '-d', root])
  if (!existsSync(binary)) throw new Error(`chrome extracted without ${binary}`)
  return binary
}

type Cell = { text: string; lines: number; nowrap: string }

function measureTable() {
  const table = [...document.querySelectorAll('table')].find(node => node.querySelector('th')?.textContent === '模型')
  const linesOf = (el: Element) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    return range.getClientRects().length
  }
  const shown = (el: Element) => getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0
  const read = (el: Element): Cell => ({
    text: el.textContent ?? '',
    lines: linesOf(el),
    nowrap: getComputedStyle(el).whiteSpace,
  })
  return {
    found: !!table,
    pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    headers: table ? [...table.querySelectorAll('th')].filter(shown).map(read) : [],
    numbers: table ? [...table.querySelectorAll('td.data-num')].filter(shown).map(read) : [],
  }
}

async function openModel(page: Page, origin: string, width: number) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
  await page.goto(`${origin}/admin`, { waitUntil: 'networkidle' })
  if (width === 390) await page.getByRole('button', { name: '打开导航' }).click()
  await page.getByRole('button', { name: '数据', exact: true }).click()
  await page.getByRole('heading', { name: '数据' }).waitFor()
  const tab = page.getByRole('tab', { name: '模型与成本' })
  await tab.scrollIntoViewIfNeeded()
  await tab.click()
  await page.getByRole('heading', { name: '各模型 token' }).waitFor()
  await page.getByText('15,400').first().waitFor()
  await page.locator('table.data-table').first().scrollIntoViewIfNeeded()
}

chromeLockedTest('各模型 token 的表头和数字在 390 各占一行', 180_000, async () => {
  const chromeBin = localChrome() ?? await downloadChrome()
  const apiPort = await freePort()
  const profile = mkdtempSync(path.join(tmpdir(), 'model-token-layout-'))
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
    browser = await chromium.launch({
      executablePath: chromeBin,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    })
    const page = await browser.newPage()
    const shots = '/opt/cursor/artifacts/screenshots'
    if (existsSync('/opt/cursor/artifacts')) mkdirSync(shots, { recursive: true })
    for (const width of WIDTHS) {
      await openModel(page, `http://127.0.0.1:${webPort}`, width)
      if (existsSync(shots)) await page.screenshot({ path: path.join(shots, `${width}-model.png`) })
      const hint = page.getByText('窄屏不显示输入、输出、缓存读取、缓存写入这四列。')
      assert.equal(await hint.isVisible(), width === 390, `${width} 窄屏提示${width === 390 ? '应可见' : '不应可见'}`)
      const measured = await page.evaluate(measureTable)
      assert.equal(measured.found, true, `${width} 没有各模型 token 表`)
      assert.ok(measured.pageOverflow <= 0, `${width} 页面横向溢出 ${measured.pageOverflow}`)
      assert.ok(measured.headers.length >= 4, `${width} 表头太少 ${JSON.stringify(measured.headers)}`)
      assert.ok(measured.numbers.some(cell => cell.text === '15,400'), `${width} 没有 15,400`)
      for (const cell of [...measured.headers, ...measured.numbers]) {
        assert.equal(cell.lines, 1, `${width} 「${cell.text}」占了 ${cell.lines} 行`)
        assert.equal(cell.nowrap, 'nowrap', `${width} 「${cell.text}」不是 nowrap`)
      }
    }
  } finally {
    await browser?.close()
    await vite?.close()
    api.kill()
  }
})
