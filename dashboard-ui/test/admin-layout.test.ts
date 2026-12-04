/** #1086: /admin stays inside the viewport at 1280, 1440 and 390. The search toolbar wraps
 * instead of pushing 全部日期 off the right edge, the crawler table keeps long page
 * text inside the card (ellipsis, full text on hover), and 账号回访 explains 「—」. */
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, existsSync, mkdirSync, createWriteStream, writeFileSync } from 'node:fs'
import { tmpdir, homedir, platform, arch } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { pipeline } from 'node:stream/promises'
import type { ViteDevServer } from 'vite'
import { chromeLockedTest } from './chrome-locked-test.ts'
import { createTestServer } from './vite-test-server.ts'
import { mockDashboardReady, waitForServer } from './wait-for-server.ts'

const WIDTHS = [1280, 1440, 390] as const
const PAGES: { label: string; ready: string }[] = [
  { label: '群聊讨论', ready: 'document.body.innerText.includes("最近的问答")' },
  { label: '群聊精华', ready: 'document.body.innerText.includes("让经验不止停留在聊天里")' },
  { label: '面经', ready: 'document.body.innerText.includes("如何投稿与撤回")' },
  { label: '日报与周报', ready: 'document.body.innerText.includes("全部报告")' },
  { label: '讨论趋势', ready: 'document.body.innerText.includes("账号回访")' },
  { label: '条目审核', ready: '!!document.querySelector(\'[aria-label="审核队列"]\')' },
  { label: '话题', ready: 'document.body.innerText.includes("按文件夹管理")' },
  { label: '问题反馈', ready: 'document.body.innerText.includes("读者登录后提交的报告")' },
  { label: '公开审核', ready: 'document.body.innerText.includes("待审核与已公开记录")' },
  { label: '模型', ready: 'document.body.innerText.includes("这个环境的默认模型")' },
  { label: '账号设置', ready: 'document.body.innerText.includes("修改管理员密码")' },
]

type Probe = {
  inner: number
  scroll: number
  offenders: { tag: string; cls: string; right: number; text: string }[]
  toolbar: string | null
  date: { left: number; right: number; top: number } | null
  form: { left: number; right: number; top: number; bottom: number } | null
  note: boolean
  dashes: string[]
  crawler: { tableRight: number; cardRight: number; title: string; clamp: string; name: string; nameCut: boolean } | null
}

const PROBE = `(() => {
  const shown = el => {
    if (!el) return false
    const s = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0
  }
  const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom } }
  const inner = window.innerWidth
  const offenders = []
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.right <= inner + 1) continue
    const s = getComputedStyle(el)
    if (s.position === 'fixed' || s.position === 'sticky') continue
    const cls = typeof el.className === 'string' ? el.className : ''
    offenders.push({ tag: el.tagName, cls: cls.slice(0, 80), right: Math.round(r.right), text: (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').slice(0, 48) })
  }
  offenders.sort((a, b) => a.right - b.right)
  const toolbar = document.querySelector('.search-toolbar')
  const date = [...document.querySelectorAll('button')].find(b => shown(b) && (b.getAttribute('aria-label') || '').startsWith('日期范围'))
  const form = document.querySelector('.search-form')
  const table = [...document.querySelectorAll('table')].find(t => (t.innerText || '').includes('按页面') && (t.innerText || '').includes('合计'))
  const card = table && table.closest('[data-slot="card"]')
  const cell = table && [...table.querySelectorAll('td[title]')].find(td => (td.getAttribute('title') || '').includes('·'))
  const span = cell && cell.querySelector('span')
  const nameCell = table && table.querySelector('tbody td[title]')
  const nameSpan = nameCell && nameCell.querySelector('span')
  return {
    inner,
    scroll: document.documentElement.scrollWidth,
    offenders: offenders.slice(0, 6),
    toolbar: toolbar ? getComputedStyle(toolbar).flexWrap : null,
    date: date ? box(date) : null,
    form: form && shown(form) ? box(form) : null,
    note: document.body.innerText.includes('此周早于账号活跃记录'),
    dashes: [...document.querySelectorAll('span[title]')].map(el => el.getAttribute('title')).filter(Boolean),
    crawler: table && card && cell && span ? {
      tableRight: table.getBoundingClientRect().right,
      cardRight: card.getBoundingClientRect().right,
      title: cell.getAttribute('title') || '',
      clamp: getComputedStyle(span).webkitLineClamp || getComputedStyle(span).getPropertyValue('-webkit-line-clamp'),
      name: nameCell ? (nameCell.getAttribute('title') || '') : '',
      nameCut: !!(nameSpan && nameSpan.scrollWidth > nameSpan.clientWidth + 1),
    } : null,
  }
})()`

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
  ].filter((item): item is string => !!item)
  return candidates.find(item => existsSync(item))
}

async function downloadChrome() {
  const name = platform() === 'linux' ? 'linux64' : arch() === 'arm64' ? 'mac-arm64' : 'mac-x64'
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

function cdp(wsUrl: string) {
  const ws = new WebSocket(wsUrl)
  let id = 0
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (reason: Error) => void }>()
  const open = new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve())
    ws.addEventListener('error', () => reject(new Error('chrome socket failed')))
  })
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: unknown }
    if (msg.id && pending.has(msg.id)) {
      const waiter = pending.get(msg.id)!
      pending.delete(msg.id)
      if (msg.error) waiter.reject(new Error(JSON.stringify(msg.error)))
      else waiter.resolve(msg.result)
    }
  })
  return {
    async send(method: string, params: Record<string, unknown> = {}) {
      await open
      const msgId = ++id
      const result = new Promise((resolve, reject) => pending.set(msgId, { resolve, reject }))
      ws.send(JSON.stringify({ id: msgId, method, params }))
      return result as Promise<Record<string, unknown>>
    },
    close() { ws.close() },
  }
}

async function waitForChrome(port: number, chrome: ChildProcess) {
  let log = ''
  chrome.stderr?.on('data', chunk => { log = (log + chunk).slice(-1500) })
  for (let i = 0; i < 200; i++) {
    if (chrome.exitCode !== null) break
    try { return await (await fetch(`http://127.0.0.1:${port}/json/version`)).json() as { webSocketDebuggerUrl: string } }
    catch { await new Promise(resolve => setTimeout(resolve, 100)) }
  }
  throw new Error(`chrome did not open a debugging port (exit ${chrome.exitCode}): ${log}`)
}

const shots = existsSync('/opt/cursor/artifacts') ? '/opt/cursor/artifacts' : ''

chromeLockedTest('后台各页在 1280、1440、390 不横向溢出', 300_000, async () => {
  const chromeBin = localChrome() ?? await downloadChrome()
  const apiPort = await freePort()
  const profile = mkdtempSync(path.join(tmpdir(), 'admin-layout-'))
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
    await page.send('Runtime.enable')

    const evaluate = async <T>(expression: string) => {
      const result = await page!.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      const details = result.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined
      // Chrome puts "Uncaught" in text and the TypeError in exception.description, including a missing
      // document.body or a context destroyed by navigation (#1103).
      if (details) throw new Error(details.exception?.description || details.text || 'evaluate failed')
      return (result.result as { value: T }).value
    }
    const viewport = (width: number, height: number, mobile: boolean) => page!.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile })
    const click = (label: string) => evaluate<boolean>(`(() => {
      const want = ${JSON.stringify(label)}
      const shown = el => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0 }
      const button = [...document.querySelectorAll('button')].find(el => shown(el) && ((el.innerText || '').replace(/\\s+/g, '') === want || el.getAttribute('aria-label') === want))
      if (!button) return false
      button.click()
      return true
    })()`)
    // Navigation destroys the execution context, and document.body is null for a moment.
    // Runtime.evaluate then reports only "Uncaught". That is not a layout failure; keep polling.
    const waitReady = async (expr: string) => {
      // The first evaluate after navigation can run before the new document has a body, or while the
      // previous context is being destroyed. That shows up as "Uncaught". Retry; a real page error stays.
      const expression = `(() => { const body = document.body; if (!body) return false; const fonts = !document.fonts || document.fonts.status === 'loaded'; return fonts && (${expr}) })()`
      let last = ''
      for (let i = 0; i < 80; i++) {
        try {
          if (await evaluate<boolean>(expression)) return
        } catch (err) {
          last = err instanceof Error ? err.message : String(err)
        }
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      throw new Error(`page not ready: ${expr}${last ? `\n${last}` : ''}`)
    }
    const shot = async (name: string, full: boolean, width: number) => {
      if (!shots) return
      const metrics = await page!.send('Page.getLayoutMetrics') as { cssContentSize?: { height: number } }
      const contentHeight = metrics.cssContentSize?.height ?? 900
      const height = full ? Math.min(Math.ceil(contentHeight), 2400) : Math.min(Math.ceil(contentHeight), 900)
      const image = await page!.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height, scale: 1 },
      }) as { data?: string }
      if (image.data) writeFileSync(path.join(shots, name), Buffer.from(image.data, 'base64'))
    }

    for (const width of WIDTHS) {
      const height = width === 390 ? 844 : 900
      await viewport(width, height, width === 390)
      await page.send('Page.navigate', { url: `http://127.0.0.1:${webPort}/admin` })
      await waitReady(PAGES[0].ready)
      for (const item of PAGES) {
        if (width === 390) {
          assert.equal(await click('打开导航'), true, `${width} 打不开导航`)
          await waitReady(`document.body.innerText.includes(${JSON.stringify(item.label)})`)
        }
        assert.equal(await click(item.label), true, `${width} 找不到「${item.label}」`)
        await waitReady(item.ready)
        await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        const probe = await evaluate<Probe>(PROBE)
        assert.equal(probe.inner, width)
        assert.ok(probe.scroll <= width + 1, `${width} ${item.label} scrollWidth ${probe.scroll} offenders ${JSON.stringify(probe.offenders)}`)
        if (probe.toolbar) {
          assert.equal(probe.toolbar, 'wrap', `${item.label} toolbar does not wrap`)
          assert.ok(probe.date, `${item.label} 没有日期按钮`)
          assert.ok(probe.date.right <= width + 1 && probe.date.left >= -1, `${width} ${item.label} 日期按钮超出 (${probe.date.left}, ${probe.date.right})`)
          if (probe.form) {
            const overlap = probe.date.left < probe.form.right - 1 && probe.form.left < probe.date.right - 1 && probe.date.top < probe.form.bottom - 1 && probe.form.top < probe.date.bottom - 1
            assert.equal(overlap, false, `${width} ${item.label} 日期按钮压住搜索框`)
          }
        }
        if (item.label === '讨论趋势') {
          assert.equal(probe.note, true, '账号回访没有解释「—」')
          assert.ok(probe.dashes.some(title => title.includes('此周早于账号活跃记录（2026-09-08 起记录）')), JSON.stringify(probe.dashes))
          assert.ok(probe.dashes.some(title => title === '下一周还没过完'), JSON.stringify(probe.dashes))
          assert.ok(probe.crawler, '爬虫表没有长文本')
          assert.ok(probe.crawler.tableRight <= probe.crawler.cardRight + 1, `爬虫表超出卡片 ${probe.crawler.tableRight} > ${probe.crawler.cardRight}`)
          assert.equal(probe.crawler.clamp, '2')
          assert.match(probe.crawler.title, /首页 .+ · .+其他/)
          assert.equal(probe.crawler.name, 'Googlebot')
          if (width >= 1280 && shots) await shot(`admin-trends-${width}.png`, true, width)
        }
        if (item.label === '群聊讨论' && width >= 1280 && shots) await shot(`admin-discussions-${width}.png`, false, width)
      }
    }
  } finally {
    page?.close()
    browser?.close()
    chrome?.kill()
    await vite?.close()
    api.kill()
  }
})
