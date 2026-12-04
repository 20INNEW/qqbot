/** #476 / #494: a phone width does not overflow the page or cover the page with the
 * corner 问夹夹. Below sm the bar is logo, search, 问夹夹, login and a drawer; the
 * destinations are in that drawer and a tap navigates. At 1280 and 1440 the header is
 * still one row, including after 「话题」 and 「更新」 (#1048) joined the bar, and the drawer trigger is not
 * shown. 「精华」 is not in the bar. The homepage search icon and placeholder stay whole.
 * #824: the corner 问夹夹 shows only where the side gutter holds it (1440 and up); at 1280 the
 * header button is the entry, and wherever it shows it covers no text or control, top or bottom. The home page is
 * 问夹夹 itself and shows no corner button at any width. */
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

const HEIGHT = 844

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

const LAYOUT = `(() => {
  window.scrollTo(0, 0)
  const box = el => {
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height, display: s.display, visibility: s.visibility }
  }
  const shown = b => !!b && b.display !== 'none' && b.visibility !== 'hidden' && b.width > 0 && b.height > 0
  const hits = (a, b) => shown(a) && shown(b) && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  const header = document.querySelector('header')
  const row = header && header.firstElementChild
  const nav = header && header.querySelector('nav[aria-label="主导航"]')
  const items = nav ? [...nav.querySelectorAll('a, button')].filter(el => shown(box(el))) : []
  const kids = row ? [...row.children].map(box) : []
  const tops = items.map(el => el.getBoundingClientRect().top)
  const navBox = nav ? nav.getBoundingClientRect() : null
  const clipped = items.flatMap(el => {
    const r = el.getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(el)
    const text = range.getBoundingClientRect()
    const label = (el.textContent || '').trim()
    const textCut = text.width > r.width + 1
    const outsideNav = !!navBox && (r.left < navBox.left - 1 || r.right > navBox.right + 1)
    const offScreen = r.left < -1 || r.right > window.innerWidth + 1 || r.width < 1
    return textCut || outsideNav || offScreen ? [label] : []
  })
  const input = document.querySelector('#home-q')
  let search = null
  // The home box is a textarea since it became a chat box (PR #1472).
  if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
    const field = input.getBoundingClientRect()
    const icon = input.parentElement && input.parentElement.querySelector('svg')
    const iconBox = icon ? icon.getBoundingClientRect() : { width: 0, height: 0 }
    const probe = document.createElement('span')
    probe.textContent = input.placeholder
    // The hint is measured in its own font: on a phone it is smaller than the 16px typed text.
    const font = getComputedStyle(input, '::placeholder').font
    probe.style.cssText = 'position:absolute;left:0;top:0;visibility:hidden;white-space:nowrap;font:' + font
    document.body.appendChild(probe)
    const phW = probe.getBoundingClientRect().width
    probe.remove()
    search = { iconW: iconBox.width, iconH: iconBox.height, phW, inputW: field.width, fontSize: parseFloat(getComputedStyle(input).fontSize) }
  }
  const searchBtn = [...document.querySelectorAll('button[aria-label^="搜索"]')].find(el => shown(box(el))) || null
  const searchBtnBox = searchBtn ? searchBtn.getBoundingClientRect() : null
  const menuBtn = document.querySelector('[aria-label="打开菜单"]')
  const themeBtn = header && [...header.querySelectorAll('[aria-label="显示设置"]')].find(el => shown(box(el)))
  const union = kids.length ? Math.max(...kids.map(b => b.bottom)) - Math.min(...kids.map(b => b.top)) : 999
  const tallest = kids.length ? Math.max(...kids.map(b => b.height)) : 0
  const dots = [...document.querySelectorAll('img[alt="夹夹"]')].filter(img => shown(box(img))).length
  // The home page's 问夹夹 box, or the login steps: the main thing on each page, which the corner button must not cover.
  const target = (document.querySelector('#home-q') && document.querySelector('#home-q').closest('form')) || document.querySelector('ol[aria-label="步骤"]')
  if (target) target.scrollIntoView({ block: 'end', inline: 'nearest' })
  const launcher = document.querySelector('button[aria-label="打开问夹夹"]')
  const launcherBox = launcher ? box(launcher) : null
  const targetBox = target ? box(target) : null
  return {
    inner: window.innerWidth,
    scroll: document.documentElement.scrollWidth,
    headerH: header ? header.getBoundingClientRect().height : 0,
    labels: items.map(el => (el.textContent || '').trim()),
    clipped,
    search,
    searchBtn: searchBtnBox ? { width: searchBtnBox.width, height: searchBtnBox.height, left: searchBtnBox.left, right: searchBtnBox.right } : null,
    navSpread: tops.length ? Math.max(...tops) - Math.min(...tops) : 999,
    rowSlack: union - tallest,
    launcher: launcherBox,
    target: targetBox ? { width: targetBox.width, height: targetBox.height } : null,
    overlap: hits(launcherBox, targetBox),
    dots,
    menu: !!(menuBtn && shown(box(menuBtn))),
    theme: !!themeBtn,
    headerOverflow: !!(header && header.scrollWidth > header.clientWidth + 1),
  }
})()`

/** The corner launcher's box, and the text or controls in main and the footer it sits on, at the top and the bottom of the page. */
const COVER = `(async () => {
  const launcher = document.querySelector('button[aria-label="打开问夹夹"]')
  const shown = !!launcher && getComputedStyle(launcher).display !== 'none' && launcher.getBoundingClientRect().width > 0
  if (!shown) return { shown: false, covered: [] }
  const covered = []
  for (const y of [0, document.documentElement.scrollHeight]) {
    window.scrollTo(0, y)
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const l = launcher.getBoundingClientRect()
    for (const el of document.querySelectorAll('main *, footer *')) {
      const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())
      if (!own && !el.matches('a, button, input, textarea')) continue
      const r = el.getBoundingClientRect()
      if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue
      if (r.left < l.right && r.right > l.left && r.top < l.bottom && r.bottom > l.top) covered.push((el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 16))
    }
  }
  window.scrollTo(0, 0)
  return { shown: true, covered: [...new Set(covered)] }
})()`

chromeLockedTest('窄屏顶栏不截断，1280 和 1440 仍是一行', 300_000, async () => {
  const chromeBin = localChrome() ?? await downloadChrome()
  const apiPort = await freePort()
  const profile = mkdtempSync(path.join(tmpdir(), 'mobile-layout-'))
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
    await fetch(`http://127.0.0.1:${apiPort}/__mock/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // entry-stats at 0 must not switch the nav (#900). 面经 closed keeps it under 更多, so the desktop
      // menu below has a stable item (the visitor nav has no 周报 any more).
      body: JSON.stringify({ rules: [
        { path: '/api/public/entry-stats', status: 200, body: { total: 0, newThisWeek: 0, updatedThisWeek: 0, hotTopics: [] } },
        { path: '/api/public/interviews', status: 200, body: { items: [], total: 0 } },
      ] }),
    })

    for (const width of [360, 390, 1280, 1440]) {
      const narrow = width < 640
      await page.send('Emulation.setDeviceMetricsOverride', { width, height: narrow ? HEIGHT : 800, deviceScaleFactor: 1, mobile: narrow })
      for (const route of ['/', '/login']) {
        await page.send('Page.navigate', { url: `http://127.0.0.1:${webPort}${route}` })
        let laid: Record<string, unknown> | undefined
        for (let i = 0; i < 80; i++) {
          const result = await page.send('Runtime.evaluate', { expression: LAYOUT, returnByValue: true })
          const value = (result.result as { value?: Record<string, unknown> }).value
          const labels = value?.labels as string[] | undefined
          const target = value?.target as { height?: number } | null
          const ready = target && (target.height ?? 0) > 0 && (route === '/' ? value?.search : value?.searchBtn)
            && (narrow ? value?.menu : labels?.includes('答案') && !labels?.includes('精华'))
          if (ready) { laid = value; break }
          await new Promise(resolve => setTimeout(resolve, 100))
        }
        const where = `${width}px ${route}`
        assert.ok(laid, `${where} did not lay out`)
        assert.equal(laid.inner, width, where)
        assert.ok(Number(laid.scroll) <= width + 1, `${where} page is wider than the screen: ${laid.scroll}`)
        assert.deepEqual(laid.clipped, [], `${where} clips ${JSON.stringify(laid.clipped)}`)
        assert.equal(laid.overlap, false, `${where} 问夹夹 covers the page`)
        assert.equal(laid.headerOverflow, false, `${where} header overflows`)
        assert.equal(laid.menu, narrow, `${where} drawer trigger`)
        if (narrow) assert.equal(laid.theme, false, `${where} theme stays in the phone bar`)
        if (route === '/') {
          if (narrow) assert.equal(laid.dots, 0, `${where} homepage still shows the hero mascot dot`)
          const search = laid.search as { iconW: number; iconH: number; phW: number; inputW: number; fontSize: number }
          assert.ok(search.iconW >= 16 && search.iconH >= 16, `${where} search icon is ${search.iconW}x${search.iconH}`)
          if (narrow) assert.ok(search.phW <= search.inputW + 1, `${where} placeholder ${search.phW}px in a ${search.inputW}px field`)
          // iOS zooms into a field under 16px and does not zoom back out.
          assert.ok(search.fontSize >= 16, `${where} search field text is ${search.fontSize}px`)
        } else {
          const button = laid.searchBtn as { width: number; height: number; left: number; right: number }
          assert.ok(button.width >= 32 && button.height >= 32 && button.left >= 0 && button.right <= width + 1, `${where} search button ${JSON.stringify(button)}`)
        }
        if (narrow && route === '/') {
          const button = laid.searchBtn as { width: number; height: number } | null
          assert.ok(button && button.width >= 32 && button.height >= 32, `${where} phone bar has no search button`)
        }
        if (!narrow) {
          // The launcher waits for 夹夹's status; give it the same time the layout gets.
          let cover = { value: { shown: false, covered: [] as string[] } }
          for (let i = 0; i < (width >= 1440 && route !== '/' ? 40 : 1); i++) {
            cover = (await page.send('Runtime.evaluate', { expression: COVER, awaitPromise: true, returnByValue: true })).result as typeof cover
            if (cover.value.shown) break
            await new Promise(resolve => setTimeout(resolve, 100))
          }
          // The home page is 问夹夹 itself: no corner button there at any width.
          assert.equal(cover.value.shown, width >= 1440 && route !== '/', `${where} corner 问夹夹 shown`)
          assert.deepEqual(cover.value.covered, [], `${where} corner 问夹夹 covers ${JSON.stringify(cover.value.covered)}`)
          assert.ok(Number(laid.navSpread) <= 1, `${where} nav wraps: ${JSON.stringify(laid.labels)}`)
          assert.ok(Number(laid.rowSlack) <= 4, `${where} header row wraps (${laid.rowSlack}px)`)
          assert.ok((laid.labels as string[]).includes('答案'), `${where} desktop nav ${JSON.stringify(laid.labels)}`)
          assert.ok((laid.labels as string[]).includes('更新'), `${where} desktop nav has no 更新 (#1048) ${JSON.stringify(laid.labels)}`)
          assert.equal((laid.labels as string[]).includes('原始讨论'), false, `${where} desktop nav switched to the old list with entry-stats at 0 (#900)`)
          assert.equal((laid.labels as string[]).includes('精华'), false, `${where} desktop nav still has 精华`)
        }
      }
    }

    // 话题 is current here, and this page keeps the desktop search button, so the bar is wider than home.
    for (const width of [1280, 1440]) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false })
      await page.send('Page.navigate', { url: `http://127.0.0.1:${webPort}/topics` })
      let laid: Record<string, unknown> | undefined
      for (let i = 0; i < 80; i++) {
        const result = await page.send('Runtime.evaluate', { expression: LAYOUT, returnByValue: true })
        const value = (result.result as { value?: Record<string, unknown> }).value
        const labels = value?.labels as string[] | undefined
        if (labels?.includes('话题') && !labels.includes('精华')) { laid = value; break }
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      const where = `${width}px /topics`
      assert.ok(laid, `${where} did not lay out`)
      assert.ok(Number(laid.navSpread) <= 1, `${where} nav wraps: ${JSON.stringify(laid.labels)}`)
      assert.ok(Number(laid.rowSlack) <= 4, `${where} header row wraps (${laid.rowSlack}px)`)
      assert.equal(laid.headerOverflow, false, `${where} header overflows`)
      assert.equal(laid.menu, false, `${where} drawer trigger`)
    }

    const read = async (expression: string) => {
      const result = await page!.send('Runtime.evaluate', { expression, returnByValue: true })
      return (result.result as { value?: unknown }).value
    }
    const clicks = () => read(`(window.__nav || []).filter(event => event.name === 'nav_click')`) as Promise<{ name: string; data: { item: string; surface: string; is_admin: boolean } }[]>
    const arm = () => read(`(() => { window.__nav = []; window.umami = { track(name, data) { window.__nav.push({ name, data: data || {} }) } }; return true })()`)

    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: HEIGHT, deviceScaleFactor: 1, mobile: true })
    await page.send('Page.navigate', { url: `http://127.0.0.1:${webPort}/` })
    let menuReady = false
    for (let i = 0; i < 80 && !menuReady; i++) {
      menuReady = (await read(`!!document.querySelector('[aria-label="打开菜单"]')`)) === true
      if (!menuReady) await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.equal(menuReady, true, 'drawer trigger did not render')
    await arm()
    await read(`document.querySelector('[aria-label="打开菜单"]').click()`)
    let drawer: string[] = []
    for (let i = 0; i < 40; i++) {
      drawer = (await read(`([...document.querySelectorAll('nav[aria-label="菜单"] a')].map(el => (el.textContent || '').trim()))`)) as string[]
      if (drawer.includes('答案') && drawer.includes('面经') && !drawer.includes('精华')) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.deepEqual(drawer, ['答案', '社区讨论', '话题', '关于', '面经', '更新'])
    const clippedDrawer = await read(`([...document.querySelectorAll('nav[aria-label="菜单"] a')].filter(el => { const r = el.getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(el); const text = range.getBoundingClientRect(); return text.width > r.width + 1 || r.right > window.innerWidth + 1 }).map(el => (el.textContent || '').trim()))`)
    assert.deepEqual(clippedDrawer, [])
    assert.deepEqual(await clicks(), [], 'opening the drawer reported nav_click')
    await read(`document.querySelector('[aria-label="关闭菜单"]').click()`)
    let closed = false
    for (let i = 0; i < 40; i++) {
      closed = (await read(`!document.querySelector('nav[aria-label="菜单"]')`)) === true
      if (closed) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(closed, true, 'drawer stayed open')
    assert.deepEqual(await clicks(), [], 'closing the drawer reported nav_click')
    await read(`document.querySelector('[aria-label="打开菜单"]').click()`)
    for (let i = 0; i < 40; i++) {
      const back = (await read(`!!document.querySelector('nav[aria-label="菜单"] a')`)) === true
      if (back) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    await read(`([...document.querySelectorAll('nav[aria-label="菜单"] a')].find(el => (el.textContent || '').trim() === '答案')).click()`)
    let pathName = ''
    for (let i = 0; i < 40; i++) {
      pathName = String(await read(`location.pathname`))
      if (pathName === '/entries') break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(pathName, '/entries')
    assert.deepEqual(await clicks(), [{ name: 'nav_click', data: { item: '答案', surface: 'drawer', is_admin: false } }])

    await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.send('Page.navigate', { url: `http://127.0.0.1:${webPort}/` })
    let moreReady = false
    for (let i = 0; i < 80 && !moreReady; i++) {
      moreReady = (await read(`!![...document.querySelectorAll('header button')].find(el => (el.textContent || '').trim() === '更多')`)) === true
      if (!moreReady) await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.equal(moreReady, true, 'desktop 更多 did not render')
    const triggerShown = await read(`(() => { const el = document.querySelector('[aria-label="打开菜单"]'); if (!el) return false; const s = getComputedStyle(el); return s.display !== 'none' && el.getBoundingClientRect().width > 0 })()`)
    assert.equal(triggerShown, false, 'desktop shows the hamburger')
    await arm()
    await read(`(() => { const el = [...document.querySelectorAll('header button')].find(node => (node.textContent || '').trim() === '更多'); el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse' })); el.click(); return true })()`)
    let menuLabels: string[] = []
    for (let i = 0; i < 40; i++) {
      menuLabels = (await read(`([...document.querySelectorAll('[role="menuitem"]')].map(el => (el.textContent || '').trim()))`)) as string[]
      if (menuLabels.includes('面经')) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.ok(menuLabels.includes('面经'), `更多 did not open 面经: ${JSON.stringify(menuLabels)}`)
    assert.deepEqual(await clicks(), [], 'expanding 更多 reported nav_click')
    await read(`([...document.querySelectorAll('[role="menuitem"]')].find(el => (el.textContent || '').trim() === '面经')).click()`)
    pathName = ''
    for (let i = 0; i < 40; i++) {
      pathName = String(await read(`location.pathname`))
      if (pathName === '/interviews') break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(pathName, '/interviews')
    assert.deepEqual(await clicks(), [{ name: 'nav_click', data: { item: '面经', surface: 'sidebar', is_admin: false } }])

    await read(`localStorage.setItem('qqbot.navLayout', 'side')`)
    await page.send('Page.navigate', { url: `http://127.0.0.1:${webPort}/` })
    let sideReady = false
    for (let i = 0; i < 80 && !sideReady; i++) {
      sideReady = (await read(`!![...document.querySelectorAll('aside a')].find(el => (el.textContent || '').trim() === '答案')`)) === true
      if (!sideReady) await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.equal(sideReady, true, 'desktop sidebar did not render')
    await arm()
    await read(`([...document.querySelectorAll('aside a')].find(el => (el.textContent || '').trim() === '答案')).click()`)
    pathName = ''
    for (let i = 0; i < 40; i++) {
      pathName = String(await read(`location.pathname`))
      if (pathName === '/entries') break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(pathName, '/entries')
    assert.deepEqual(await clicks(), [{ name: 'nav_click', data: { item: '答案', surface: 'sidebar', is_admin: false } }])
  } finally {
    page?.close()
    browser?.close()
    chrome?.kill()
    await vite?.close()
    api.kill()
  }
})
