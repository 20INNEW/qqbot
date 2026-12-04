/** #500: opening 全部日期 must not paint the lazy-calendar skeleton. The popover is at
 * least as wide as its button, covers it, and shares its end. On a phone it also stays
 * clear of the list scrollbar and the card border. The button label's width follows the
 * font; the allowed end is the header's content edge, and the clearance is the scrollbar
 * plus the aside border. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, existsSync, mkdirSync, createWriteStream } from 'node:fs'
import { tmpdir, homedir, platform, arch } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { pipeline } from 'node:stream/promises'
import type { ViteDevServer } from 'vite'
import { chromeLockedTest } from './chrome-locked-test.ts'
import { createTestServer } from './vite-test-server.ts'
import { mockDashboardReady, waitForServer } from './wait-for-server.ts'

const DESKTOP = { width: 1280, height: 800, mobile: false }
const PHONE = { width: 400, height: 844, mobile: true }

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
  const logs: string[] = []
  const pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (reason: Error) => void }>()
  const open = new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve())
    ws.addEventListener('error', () => reject(new Error('chrome socket failed')))
  })
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(String(ev.data)) as {
      id?: number
      method?: string
      result?: unknown
      error?: unknown
      params?: { exceptionDetails?: { text?: string; exception?: { description?: string } }; args?: { value?: unknown; description?: string }[]; entry?: { text?: string } }
    }
    if (msg.method === 'Runtime.exceptionThrown') logs.push(msg.params?.exceptionDetails?.exception?.description ?? msg.params?.exceptionDetails?.text ?? 'exception')
    if (msg.method === 'Runtime.consoleAPICalled') logs.push((msg.params?.args ?? []).map(arg => arg.value ?? arg.description ?? '').join(' '))
    if (msg.method === 'Log.entryAdded') logs.push(msg.params?.entry?.text ?? 'log')
    if (!msg.id || !pending.has(msg.id)) return
    const waiter = pending.get(msg.id)!
    pending.delete(msg.id)
    if (msg.error) waiter.reject(new Error(JSON.stringify(msg.error)))
    else waiter.resolve((msg.result ?? {}) as Record<string, unknown>)
  })
  return {
    logs,
    async send(method: string, params: Record<string, unknown> = {}) {
      await open
      const msgId = ++id
      const result = new Promise<Record<string, unknown>>((resolve, reject) => pending.set(msgId, { resolve, reject }))
      ws.send(JSON.stringify({ id: msgId, method, params }))
      return result
    },
    close() { ws.close() },
  }
}

async function waitForChrome(port: number, output: () => string) {
  for (let i = 0; i < 150; i++) {
    try { return await (await fetch(`http://127.0.0.1:${port}/json/version`)).json() as { webSocketDebuggerUrl: string } }
    catch { await new Promise(resolve => setTimeout(resolve, 100)) }
  }
  throw new Error(`chrome did not open a debugging port ${output()}`)
}

type Box = { w: number; h: number; l: number; r: number }
type Frame = {
  skeleton: boolean
  calendar: boolean
  pop: Box | null
  btn: Box | null
  asideRight: number | null
  contentRight: number | null
  bar: number
  asideBorder: number
}

/** The popover covers the button and does not pass the header content edge. That edge is
 * padding, so a font can move the button without moving the limit. */
function endAligned(frame: { pop: { l: number; r: number }; btn: { l: number; r: number }; contentRight: number }): boolean {
  const end = Math.max(frame.btn.r, frame.contentRight)
  return frame.pop.l <= frame.btn.l + 2 && frame.pop.r >= frame.btn.r - 2 && frame.pop.r <= end + 2
}

/** Clear of the scrollbar thumb and the aside border. The thumb is 10px in the stylesheet
 * when the platform reports no gutter. */
function clearsEdge(frame: { pop: { r: number }; asideRight: number; contentRight: number; bar: number; asideBorder: number }): boolean {
  const need = (frame.bar > 0 ? frame.bar : 10) + (frame.asideBorder > 0 ? frame.asideBorder : 1)
  return frame.asideRight - frame.pop.r >= need && frame.asideRight - frame.contentRight + 2 >= need
}

const WATCH = `(() => {
  const btn = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').startsWith('日期范围'))
  const pop = document.querySelector('[data-slot=popover-content]')
  const aside = document.querySelector('aside[aria-label="原始讨论列表"]')
  const header = aside && aside.firstElementChild
  const scroller = aside && aside.querySelector('.overflow-y-auto')
  const box = el => {
    const r = el.getBoundingClientRect()
    return { w: el.offsetWidth, h: el.offsetHeight, l: r.left, r: r.right }
  }
  const contentRight = header ? header.getBoundingClientRect().right - (parseFloat(getComputedStyle(header).paddingRight) || 0) - (parseFloat(getComputedStyle(header).borderRightWidth) || 0) : null
  window.__frames.push({
    skeleton: !!(pop && pop.querySelector('[data-slot=skeleton]')),
    calendar: !!(pop && pop.querySelector('[data-slot=calendar]')),
    pop: pop ? box(pop) : null,
    btn: btn ? box(btn) : null,
    asideRight: aside ? aside.getBoundingClientRect().right : null,
    contentRight,
    bar: scroller ? parseFloat(getComputedStyle(scroller, '::-webkit-scrollbar').width) || 0 : 0,
    asideBorder: aside ? parseFloat(getComputedStyle(aside).borderRightWidth) || 0 : 0,
  })
})()`

const START = `(() => {
  window.__gen = (window.__gen || 0) + 1
  const gen = window.__gen
  window.__frames = []
  window.__stopFrames = false
  const tick = () => {
    if (gen !== window.__gen || window.__stopFrames) return
    ${WATCH}
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
})()`

const CLICK = `(() => {
  const btn = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').startsWith('日期范围'))
  if (!btn) return 'missing'
  const pop = document.querySelector('[data-slot=popover-content]')
  if (pop && pop.querySelector('[data-slot=calendar]')) return 'open'
  if (pop) btn.click()
  btn.click()
  return 'clicked'
})()`

async function evalJs(page: ReturnType<typeof cdp>, expression: string) {
  const result = await page.send('Runtime.evaluate', { expression, returnByValue: true })
  const details = result.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined
  if (details) throw new Error(details.exception?.description ?? details.text ?? JSON.stringify(details))
  return (result.result as { value?: unknown }).value
}

const placed = (frame: Frame) => {
  assert.ok(frame.pop && frame.btn && frame.contentRight != null, `date popover frame: ${JSON.stringify(frame)}`)
  return { pop: frame.pop, btn: frame.btn, contentRight: frame.contentRight }
}
const edge = (frame: Frame) => {
  assert.ok(frame.pop && frame.asideRight != null && frame.contentRight != null, `date popover frame: ${JSON.stringify(frame)}`)
  return { pop: frame.pop, asideRight: frame.asideRight, contentRight: frame.contentRight, bar: frame.bar, asideBorder: frame.asideBorder }
}

test('phone end alignment follows the header edge, not the label width', () => {
  const mac = {
    pop: { l: 138, r: 350 }, btn: { l: 238.609375, r: 342.578125 }, contentRight: 350, asideRight: 371, bar: 10, asideBorder: 1,
  }
  assert.equal(endAligned(mac), true)
  assert.equal(clearsEdge(mac), true)
  assert.equal(endAligned({ ...mac, pop: { l: 148, r: 360 } }), false, 'past the header content edge')
  assert.equal(endAligned({ ...mac, pop: { l: 100, r: 320 } }), false, 'ends before the button')
  assert.equal(endAligned({ ...mac, pop: { l: 300, r: 350 } }), false, 'starts to the right of the button')
  assert.equal(clearsEdge({ ...mac, pop: { l: 160, r: 365 } }), false, 'covers the scrollbar')
  assert.equal(endAligned({ pop: { l: 100, r: 200 }, btn: { l: 150, r: 201.5 }, contentRight: 201 }), true)
  assert.equal(endAligned({ pop: { l: 100, r: 210 }, btn: { l: 150, r: 200 }, contentRight: 200 }), false)
  assert.equal(clearsEdge({ ...mac, contentRight: 368, pop: { l: 160, r: 360 } }), false, 'header padding does not clear the thumb')
})

chromeLockedTest('打开日期弹层不渲染骨架，弹层不窄于按钮，手机不贴边', 180_000, async () => {
  const chromeBin = localChrome() ?? await downloadChrome()
  const apiPort = await freePort()
  const profile = mkdtempSync(path.join(tmpdir(), 'date-picker-'))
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
    vite = await createTestServer({
      configFile: path.join(import.meta.dirname, '../vite.config.ts'),
      // A private cache: the suite starts other Vite servers, and a shared dep
      // optimizer rewrites react-day-picker out from under this page's import.
      cacheDir: path.join(profile, 'vite'),
      logLevel: 'error',
      optimizeDeps: { include: ['react-day-picker', 'react-day-picker/locale'] },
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
    let chromeLog = ''
    chrome.stderr?.setEncoding('utf8')
    chrome.stderr?.on('data', chunk => { chromeLog = (chromeLog + chunk).slice(-800) })
    const version = await waitForChrome(debugPort, () => chromeLog)
    browser = cdp(version.webSocketDebuggerUrl)
    const created = await browser.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string }
    const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as { id: string; webSocketDebuggerUrl: string }[]
    const tab = list.find(item => item.id === created.targetId)
    assert.ok(tab, 'chrome tab missing')
    page = cdp(tab.webSocketDebuggerUrl)
    await page.send('Page.enable')
    await page.send('Runtime.enable')
    await page.send('Log.enable')
    await page.send('Emulation.setDeviceMetricsOverride', { ...DESKTOP, deviceScaleFactor: 1 })
    await page.send('Page.navigate', { url: `http://127.0.0.1:${webPort}/discussions` })

    let button = false
    for (let i = 0; i < 80 && !button; i++) {
      button = (await evalJs(page, `[...document.querySelectorAll('button')].some(b => (b.getAttribute('aria-label') || '').startsWith('日期范围'))`)) === true
      if (!button) await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.equal(button, true, '日期 button did not render')
    // Fonts and the popover's entrance animation both move the measured edges. The first
    // frames can sit a few pixels off the button while the runner is busy.
    await page.send('Runtime.evaluate', { expression: 'document.fonts.ready', awaitPromise: true, returnByValue: true })
    await evalJs(page, `(() => {
      const style = document.createElement('style')
      style.textContent = '[data-slot=popover-content]{animation:none!important;transition:none!important}'
      document.head.append(style)
    })()`)

    const opened = await openPicker(page)
    assertOpen(opened, 'desktop')
    const desktop = opened.filter(frame => frame.pop && frame.calendar).at(-1)!
    assert.ok(endAligned(placed(desktop)), `desktop popover is not aligned with the button: ${JSON.stringify(desktop)}`)
    assert.ok(desktop.asideRight! - desktop.pop!.r >= 12, `desktop popover crosses the card edge: ${JSON.stringify(desktop)}`)

    await page.send('Emulation.setDeviceMetricsOverride', { ...PHONE, deviceScaleFactor: 1 })
    await evalJs(page, `(() => {
      const pop = document.querySelector('[data-slot=popover-content]')
      if (!pop) return
      const btn = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').startsWith('日期范围'))
      btn.click()
    })()`)
    for (let i = 0; i < 20; i++) {
      if (!(await evalJs(page, `!!document.querySelector('[data-slot=popover-content]')`))) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    const phoneFrames = await openPicker(page)
    assertOpen(phoneFrames, 'phone')
    const phone = phoneFrames.filter(frame => frame.pop && frame.calendar).at(-1)!
    assert.ok(endAligned(placed(phone)), `phone popover is not aligned with the button: ${JSON.stringify(phone)}`)
    assert.ok(clearsEdge(edge(phone)), `phone popover sits on the card edge: ${JSON.stringify(phone)}`)
  } finally {
    page?.close()
    browser?.close()
    chrome?.kill()
    await vite?.close()
    api.kill()
  }
})

async function openPicker(page: ReturnType<typeof cdp>) {
  await evalJs(page, START)
  let frames: Frame[] = []
  for (let attempt = 0; attempt < 5; attempt++) {
    await evalJs(page, CLICK)
    for (let i = 0; i < 40; i++) {
      frames = (await evalJs(page, 'window.__frames || []')) as Frame[]
      if (frames.some(frame => frame.calendar)) {
        // Keep the last frame only after the right edges have stayed aligned. A single
        // 200ms snapshot raced the reposition that follows a viewport change.
        const deadline = Date.now() + 2000
        let stable = 0
        let prev = ''
        while (Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 50))
          frames = (await evalJs(page, 'window.__frames || []')) as Frame[]
          const last = frames.filter(frame => frame.pop && frame.calendar).at(-1)
          if (!last?.pop || !last.btn) { stable = 0; continue }
          const key = `${Math.round(last.pop.r)}:${Math.round(last.btn.r)}:${Math.round(last.pop.l)}`
          const aligned = Math.abs(last.pop.r - last.btn.r) <= 2 && last.pop.l <= last.btn.l + 2
          stable = key === prev && aligned ? stable + 1 : 0
          prev = key
          if (stable >= 3) break
        }
        return (await evalJs(page, 'window.__stopFrames = true; window.__frames || []')) as Frame[]
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  const info = await evalJs(page, `JSON.stringify({ frames: (window.__frames || []).length, resources: performance.getEntriesByType('resource').filter(e => /Calendar|day-picker/.test(e.name)).map(e => e.name + ' ' + Math.round(e.duration)) })`)
  assert.fail(`popover did not open ${info} ${page.logs.slice(-8).join(' | ')}`)
}

function assertOpen(frames: Frame[], label: string) {
  assert.equal(frames.some(frame => frame.skeleton), false, `${label} rendered a skeleton`)
  const open = frames.filter(frame => frame.pop && frame.pop.w > 0)
  assert.ok(open.length > 0, `${label} popover did not open`)
  assert.ok(open.every(frame => frame.calendar), `${label} popover opened without the calendar`)
  const heights = open.map(frame => frame.pop!.h)
  assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, `${label} popover height jumped: ${heights.join(',')}`)
  const last = open.at(-1)!
  assert.ok(last.pop!.w + 0.5 >= last.btn!.w, `${label} popover ${last.pop!.w}px is narrower than the button ${last.btn!.w}px`)
}
