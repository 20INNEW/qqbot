/** #495: the discussion search keeps one clear button, and emptying it restores the full list. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, existsSync, readFileSync, mkdirSync, createWriteStream } from 'node:fs'
import { tmpdir, homedir, platform, arch } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { pipeline } from 'node:stream/promises'
import type { ViteDevServer } from 'vite'
import { chromeLockedTest } from './chrome-locked-test.ts'
import { createTestServer } from './vite-test-server.ts'
import { mockDashboardReady, waitForServer } from './wait-for-server.ts'

const page = readFileSync(path.join(import.meta.dirname, '../src/public/QaPage.tsx'), 'utf8')

test('discussion search hides the browser clear button and does not report an empty query (#495)', () => {
  for (const selector of ['#qa-q::-webkit-search-cancel-button', '#qa-q::-moz-search-clear-button', '#qa-q::-ms-clear']) {
    assert.match(page, new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  }
  assert.match(page, /-webkit-appearance:\s*none/)
  assert.match(page, /#qa-q::-webkit-search-cancel-button[\s\S]*display:\s*none/)
  assert.match(page, /#qa-q::-moz-search-clear-button[\s\S]*display:\s*none/)
  assert.match(page, /#qa-q::-ms-clear[\s\S]*display:\s*none/)
  assert.equal(page.match(/aria-label="清空"/g)?.length, 1, 'the search form has one clear button')
  assert.match(page, /id="qa-q" type="search"/)
  assert.match(page, /withoutSearchParam/)
  assert.match(page, /!q\.trim\(\)/)
})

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

type SearchHit = { q: string; results: number; empty: boolean; is_admin: boolean }
type Box = { value: string; type: string; clears: number; cancelDisplay: string; rows: number; q: string | null; id: string | null; searches: SearchHit[] }

const STATE = `(() => {
  const input = document.querySelector('#qa-q')
  if (!input) return null
  const cancel = getComputedStyle(input, '::-webkit-search-cancel-button')
  const form = input.closest('form')
  const url = new URL(location.href)
  return {
    value: input.value,
    type: input.type,
    clears: form.querySelectorAll('button[aria-label="清空"]').length,
    cancelDisplay: cancel.display,
    rows: document.querySelectorAll('[id^=qa-row-]').length,
    q: url.searchParams.get('q'),
    id: url.searchParams.get('id'),
    searches: window.__qaSearches || [],
  }
})()`

const setDraft = (text: string) => `(() => {
  const input = document.querySelector('#qa-q')
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
  set.call(input, ${JSON.stringify(text)})
  input.dispatchEvent(new Event('input', { bubbles: true }))
})()`

chromeLockedTest('discussion search: one clear button, empty text restores the list and drops q, no empty search event (#495)', 180_000, async () => {
  const chromeBin = localChrome() ?? await downloadChrome()
  const apiPort = await freePort()
  const profile = mkdtempSync(path.join(tmpdir(), 'discussion-search-'))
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
  let tab: ReturnType<typeof cdp> | undefined
  try {
    await waitForServer(api, {
      ready: mockDashboardReady(apiPort),
      url: `http://127.0.0.1:${apiPort}/api/public/meta`,
    })
    const filtered = await (await fetch(`http://127.0.0.1:${apiPort}/api/public/conversations?page=1&pageSize=20&view=qa&q=harness`)).json() as { total: number; items: { id: string }[] }
    const all = await (await fetch(`http://127.0.0.1:${apiPort}/api/public/conversations?page=1&pageSize=20&view=qa`)).json() as { total: number }
    assert.ok(filtered.total > 0 && filtered.total < all.total, 'harness should match a subset')
    const threadId = filtered.items[0].id
    const shown = (total: number) => Math.min(20, total)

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
    const found = list.find(item => item.id === created.targetId)
    assert.ok(found, 'chrome tab missing')
    tab = cdp(found.webSocketDebuggerUrl)
    await tab.send('Page.enable')
    await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__qaSearches = []; window.umami = { track(name, data) { if (name === '站内搜索') window.__qaSearches.push(data) } };` })
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })

    const read = async () => {
      const result = await tab!.send('Runtime.evaluate', { expression: STATE, returnByValue: true })
      return (result.result as { value?: Box | null }).value ?? null
    }
    const waitBox = async (ready: (box: Box) => boolean, label: string) => {
      for (let i = 0; i < 150; i++) {
        const box = await read()
        if (box && ready(box)) return box
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      throw new Error(label)
    }
    const assertSearches = (box: Box) => {
      assert.ok(box.searches.length >= 1, 'the real query is reported')
      for (const event of box.searches) {
        assert.deepEqual(Object.keys(event).sort(), ['empty', 'is_admin', 'q', 'results'])
        assert.equal(typeof event.q, 'string')
        assert.ok(event.q.trim(), 'an empty search term is not reported')
        assert.equal(event.q.includes('@'), false)
        assert.equal(typeof event.results, 'number')
        assert.equal(typeof event.empty, 'boolean')
        assert.equal(typeof event.is_admin, 'boolean')
      }
    }

    await tab.send('Page.navigate', { url: `http://127.0.0.1:${webPort}/discussions?id=${threadId}&q=harness` })
    const filled = await waitBox(box => box.rows === shown(filtered.total) && box.searches.some(event => event.q === 'harness'), 'filtered list did not report harness')
    assert.equal(filled.type, 'search')
    assert.equal(filled.value, 'harness')
    assert.equal(filled.clears, 1, 'only the page clear button is in the form')
    const rules = await tab.send('Runtime.evaluate', { expression: `[...document.querySelectorAll('style')].map(node => node.textContent).join('\\n')`, returnByValue: true })
    const cancelRule = String((rules.result as { value?: string }).value ?? '')
    assert.match(cancelRule, /-webkit-appearance:\s*none/, 'Chrome drops the native clear button only when the prefixed appearance survives')
    assert.match(cancelRule, /::-moz-search-clear-button/)
    assert.match(cancelRule, /::-ms-clear/)
    assert.equal(filled.q, 'harness')
    assert.equal(filled.id, threadId)
    await tab.send('Runtime.evaluate', { expression: `document.querySelector('button[aria-label="清空"]').click()` })
    const cleared = await waitBox(box => box.rows === shown(all.total) && box.q === null, 'clicking clear did not restore the list and drop q')
    assert.equal(cleared.value, '')
    assert.equal(cleared.clears, 0)
    assert.equal(cleared.id, threadId, 'clearing search keeps the open thread')
    await new Promise(resolve => setTimeout(resolve, 400))
    assertSearches(await read() as Box)

    await tab.send('Page.navigate', { url: `http://127.0.0.1:${webPort}/discussions?q=harness` })
    await waitBox(box => box.rows === shown(filtered.total) && box.value === 'harness', 'second search did not filter')
    await tab.send('Runtime.evaluate', { expression: setDraft('harnes') })
    const editing = await waitBox(box => box.value === 'harnes', 'draft did not update')
    assert.equal(editing.rows, shown(filtered.total), 'deleting one letter waits for enter')
    assert.equal(editing.q, 'harness')
    await tab.send('Runtime.evaluate', { expression: setDraft('') })
    const emptied = await waitBox(box => box.rows === shown(all.total) && box.q === null && box.value === '', 'deleting the query did not restore the list')
    assert.equal(emptied.clears, 0)
    await new Promise(resolve => setTimeout(resolve, 400))
    assertSearches(await read() as Box)
  } finally {
    tab?.close()
    browser?.close()
    chrome?.kill()
    await vite?.close()
    api.kill()
  }
})
