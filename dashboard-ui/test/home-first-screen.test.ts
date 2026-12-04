/** #819: on a phone the signed-out homepage shows the box and its button on the first screen. Since PR #1472 the
 * home page is a chat box first: on a phone the box sits in the lower part
 * of the first screen, under the thumb, as in a chat app; there is no login banner (login is the header's one 登录);
 * 1280 has the 44px heading. */
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, existsSync, mkdirSync, createWriteStream, readFileSync, openSync } from 'node:fs'
import { tmpdir, homedir, platform, arch } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { pipeline } from 'node:stream/promises'
import type { ViteDevServer } from 'vite'
import { chromeLockedTest } from './chrome-locked-test.ts'
import { createTestServer } from './vite-test-server.ts'
import { mockDashboardReady, waitForServer } from './wait-for-server.ts'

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

/** Chrome for Testing's headless shell, cached under the user home so CI can run without sudo. */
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

async function waitForChrome(port: number, child: ChildProcess) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) return null
    try { return await (await fetch(`http://127.0.0.1:${port}/json/version`)).json() as { webSocketDebuggerUrl: string } }
    catch { await new Promise(resolve => setTimeout(resolve, 100)) }
  }
  return null
}

/** GitHub's Chrome sometimes exits before the port is up. One fresh profile is enough. */
async function startChrome(bin: string, dir: string) {
  let note = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    const debugPort = await freePort()
    const logPath = path.join(dir, `chrome-${attempt}.log`)
    const child = spawn(bin, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
      '--no-first-run', '--no-default-browser-check',
      `--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(dir, `chrome-${attempt}`)}`,
    ], { stdio: ['ignore', 'ignore', openSync(logPath, 'w')] })
    const version = await waitForChrome(debugPort, child)
    if (version) return { child, debugPort, version }
    child.kill()
    await new Promise(resolve => setTimeout(resolve, 200))
    note = existsSync(logPath) ? readFileSync(logPath, 'utf8').slice(-400) : ''
  }
  throw new Error(`chrome did not open a debugging port ${note}`)
}

const FIRST_SCREEN = `(() => {
  window.scrollTo(0, 0)
  const input = document.querySelector('#home-q')
  const button = input && input.form && input.form.querySelector('button[type="submit"]')
  const prompt = [...document.querySelectorAll('main a')].find(a => (a.textContent || '').trim() === '去登录')
  const h1 = document.querySelector('main h1')
  if (!input || !button || !h1) return null
  const r = el => el.getBoundingClientRect()
  return {
    height: window.innerHeight,
    input: r(input).bottom,
    button: r(button).bottom,
    buttonLeft: r(button).left,
    buttonRight: r(button).right,
    prompt: prompt ? 1 : 0,
    inputTop: r(input).top,
    h1: r(h1).top,
    h1Size: parseFloat(getComputedStyle(h1).fontSize),
    width: document.documentElement.scrollWidth,
  }
})()`

chromeLockedTest('手机首页第一屏有搜索框和「搜索」按钮，横幅仍在主体之前', 300_000, async () => {
  const chromeBin = localChrome() ?? await downloadChrome()
  const apiPort = await freePort()
  const profile = mkdtempSync(path.join(tmpdir(), 'home-first-screen-'))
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
    await fetch(`http://127.0.0.1:${apiPort}/__mock/viewer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tier: 'visitor' }) })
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
    const started = await startChrome(chromeBin, profile)
    chrome = started.child
    const { debugPort, version } = started
    browser = cdp(version.webSocketDebuggerUrl)
    const created = await browser.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string }
    const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as { id: string; webSocketDebuggerUrl: string }[]
    const tab = list.find(item => item.id === created.targetId)
    assert.ok(tab, 'chrome tab missing')
    page = cdp(tab.webSocketDebuggerUrl)
    await page.send('Page.enable')

    for (const [width, height] of [[390, 844], [360, 740], [1280, 800]]) {
      const narrow = width < 640
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: narrow })
      await page.send('Page.navigate', { url: `http://127.0.0.1:${webPort}/` })
      let laid: Record<string, number> | undefined
      for (let i = 0; i < 80; i++) {
        await page.send('Runtime.evaluate', { expression: 'document.fonts.ready', awaitPromise: true })
        const result = await page.send('Runtime.evaluate', { expression: FIRST_SCREEN, returnByValue: true })
        const value = (result.result as { value?: Record<string, number> | null }).value
        if (value) { laid = value; break }
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      const where = `${width}×${height}`
      assert.ok(laid, `${where} homepage did not lay out`)
      assert.ok(laid.width <= width + 1, `${where} page is wider than the screen: ${laid.width}`)
      assert.equal(laid.prompt, 0, `${where} the home page has a 去登录 banner again; login is the header's one button`)
      if (narrow) {
        assert.ok(laid.input <= laid.height, `${where} search box ends at ${laid.input}px, below the first screen`)
        assert.ok(laid.inputTop >= laid.height * 0.55, `${where} the box starts at ${laid.inputTop}px: on a phone it sits in the lower part of the first screen`)
        assert.ok(laid.button <= laid.height, `${where} 搜索 button ends at ${laid.button}px, below the first screen`)
        assert.ok(laid.buttonLeft >= 0 && laid.buttonRight <= width + 1, `${where} 搜索 button is off screen`)
      } else {
        assert.equal(laid.h1Size, 44, `${where} desktop heading changed`)
      }
    }
  } finally {
    page?.close()
    browser?.close()
    chrome?.kill()
    api.kill()
    await vite?.close()
  }
})
