/** #498: the discussion card's scrollbar stays inside its border, including the rounded corner.
 * Rows are not given extra end padding. At 390px the date filter stays on the tab row, the back
 * link stays one line, the time is not cut off, and the question and answer use one font size.
 * #525: the back control stays a single line, and the time stays clear of the copy button,
 * including on a 320px-wide phone.
 * #1340: at 390 every filter button (tabs, date, topics, status) ends inside the list column and is the
 * element under its own centre point, so 「求职与学习」 can be tapped; at 1280 the topic row stays one line.
 * #822: below lg the open Q&A is not a card with its own scroller: the page itself scrolls. */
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

const QA = '/discussions?id=5c0000000000000000000001'

type Bar = { gap: number; inside: boolean; clear: boolean; overlaps: boolean } | null
type Layout = {
  inner: number
  scroll: number
  sameRow: boolean | null
  dateText: string | null
  rowGap: number | null
  listBar: Bar
  detailBar: Bar
  detailOverflow: string | null
  cardBorder: number | null
  docScrolls: boolean
  backH: number
  backLines: number
  time: { text: string; truncated: boolean; covered: boolean } | null
  qFont: string | null
  aFont: string | null
  search: boolean
  filters: { name: string; right: number; hit: boolean }[]
  listRight: number
  topicTop: number[]
}

const LAYOUT = `(() => {
  const shown = el => {
    if (!el) return false
    const s = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0
  }
  const gap = (scroller, content) => {
    if (!shown(scroller) || !shown(content)) return null
    const sr = scroller.getBoundingClientRect()
    return +((sr.left + scroller.clientLeft + scroller.clientWidth) - content.getBoundingClientRect().right).toFixed(1)
  }
  // The scrollbar paints in the last N pixels of the scrollport. It has to sit inside the card
  // border, and its right edge has to fall inside the rounded corner rather than across it.
  const barOf = (el, card) => {
    if (!shown(el) || !card || el.scrollHeight <= el.clientHeight + 1) return null
    const r = el.getBoundingClientRect()
    const width = parseFloat(getComputedStyle(el, '::-webkit-scrollbar').width) || 0
    if (width <= 0) return null
    const cr = card.getBoundingClientRect()
    const cs = getComputedStyle(card)
    const innerT = cr.top + parseFloat(cs.borderTopWidth)
    const innerR = cr.right - parseFloat(cs.borderRightWidth)
    const innerB = cr.bottom - parseFloat(cs.borderBottomWidth)
    const radius = Math.max(0, parseFloat(cs.borderTopRightRadius) - parseFloat(cs.borderTopWidth))
    const right = r.right
    const inside = right <= innerR + 0.5 && r.top >= innerT - 0.5 && r.bottom <= innerB + 0.5
    const overlaps = right > innerR + 0.5 || r.top < innerT - 0.5 || r.bottom > innerB + 0.5
    const corner = y => {
      const cx = innerR - radius
      if (y < innerT + radius) return Math.hypot(right - cx, y - (innerT + radius)) <= radius + 0.5
      if (y > innerB - radius) return Math.hypot(right - cx, y - (innerB - radius)) <= radius + 0.5
      return true
    }
    return { gap: +(innerR - right).toFixed(1), inside, overlaps, clear: corner(r.top) && corner(r.bottom) }
  }
  const list = document.querySelector('aside[aria-label="原始讨论列表"]')
  const card = list && list.parentElement
  // #1354: below lg the aside itself scrolls (header and rows together); from lg up only the rows do.
  const listScroll = list && (getComputedStyle(list).overflowY === 'auto' ? list : list.querySelector('.overflow-y-auto'))
  const row = document.querySelector('a[id^="qa-row-"]')
  const tabs = document.querySelector('[role="tablist"]')
  const date = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').startsWith('日期范围'))
  const detail = document.querySelector('section[aria-label="原始讨论内容"]')
  const bubble = detail && [...detail.querySelectorAll('.bg-sky-soft')].pop()
  const prose = detail ? [...detail.querySelectorAll('.prose-safe')] : []
  const bar = detail && detail.querySelector('.sticky')
  const back = detail && [...detail.querySelectorAll('a,button')].find(el => (el.innerText || '').replace(/\\s+/g, '') === '列表')
  const time = bar && [...bar.querySelectorAll('span')].find(el => /\\d{2}-\\d{2} \\d{2}:\\d{2}/.test(el.textContent || '') && el.children.length === 0)
  const actions = bar ? [...bar.querySelectorAll('a,button')].filter(el => /复制|继续讨论/.test(el.textContent || '')) : []
  const linesOf = el => {
    if (!shown(el)) return 0
    const text = [...el.childNodes].find(node => node.nodeType === 3 && node.textContent.trim())
    const range = document.createRange()
    range.selectNodeContents(text || el)
    const tops = []
    for (const rect of range.getClientRects()) {
      if (rect.width <= 0 || rect.height <= 0) continue
      if (!tops.some(top => Math.abs(top - rect.top) < rect.height * 0.6)) tops.push(rect.top)
    }
    return tops.length
  }
  const fontsReady = !document.fonts || document.fonts.status === 'loaded'
  const detailReady = !shown(detail) || (bubble && bubble.innerText.length > 20 && prose.length >= 2)
  if (!fontsReady || !detailReady || !shown(row) && !bubble) return null
  const tabsBox = shown(tabs) ? tabs.getBoundingClientRect() : null
  const dateBox = shown(date) ? date.getBoundingClientRect() : null
  return {
    inner: window.innerWidth,
    scroll: document.documentElement.scrollWidth,
    sameRow: tabsBox && dateBox ? Math.abs(tabsBox.top - dateBox.top) < 8 : null,
    dateText: dateBox ? (date.innerText || '').replace(/\\s+/g, '') : null,
    rowGap: gap(listScroll, row),
    listBar: barOf(listScroll, card),
    detailBar: barOf(detail, card),
    detailOverflow: detail ? getComputedStyle(detail).overflowY : null,
    cardBorder: card ? parseFloat(getComputedStyle(card).borderTopWidth) : null,
    docScrolls: document.documentElement.scrollHeight > window.innerHeight + 1,
    backH: shown(back) ? +back.getBoundingClientRect().height.toFixed(1) : 0,
    backLines: linesOf(back),
    time: time ? {
      text: time.textContent,
      truncated: time.scrollWidth > time.clientWidth + 1,
      covered: actions.some(action => shown(action) && time.getBoundingClientRect().right > action.getBoundingClientRect().left + 0.5),
    } : null,
    qFont: prose[0] ? getComputedStyle(prose[0]).fontSize : null,
    aFont: prose.length ? getComputedStyle(prose.at(-1)).fontSize : null,
    search: !!document.querySelector('#qa-q'),
    listRight: list ? list.getBoundingClientRect().right - parseFloat(getComputedStyle(list).borderRightWidth) : 0,
    filters: list ? [...list.firstElementChild.querySelectorAll('button[aria-pressed], [role="tab"], button[aria-label^="日期范围"]')].map(b => {
      const r = b.getBoundingClientRect()
      return { name: (b.textContent || '').replace(/\\s+/g, '').replace(/\\d+$/, '') || b.getAttribute('aria-label'), right: r.right, hit: b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }
    }) : [],
    topicTop: [...document.querySelectorAll('[aria-label="话题"] button')].map(b => Math.round(b.getBoundingClientRect().top)),
  }
})()`

const scrollbarInside = (bar: Bar, where: string) => {
  assert.ok(bar, `${where} did not scroll`)
  assert.equal(bar.overlaps, false, `${where} scrollbar crosses the card border`)
  assert.equal(bar.inside, true, `${where} scrollbar is outside the card border`)
  assert.equal(bar.clear, true, `${where} scrollbar cuts the rounded corner`)
  assert.ok(bar.gap >= 4, `${where} scrollbar meets the border (${bar.gap}px)`)
}

chromeLockedTest('问答卡片的滚动条留在边框内侧', 300_000, async () => {
  const chromeBin = localChrome() ?? await downloadChrome()
  const apiPort = await freePort()
  const profile = mkdtempSync(path.join(tmpdir(), 'discussion-layout-'))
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

    const read = async (width: number, height: number, mobile: boolean, route: string) => {
      await page!.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile })
      await page!.send('Page.navigate', { url: `http://127.0.0.1:${webPort}${route}` })
      for (let i = 0; i < 200; i++) {
        const result = await page!.send('Runtime.evaluate', { expression: LAYOUT, returnByValue: true })
        const value = (result.result as { value?: Layout | null }).value
        // Rows and topic filters load independently. Measuring as soon as a row arrives races
        // the topics request and falsely reports the required filter as missing.
        if (value && (route !== '/discussions' || value.filters.some(f => f.name === '求职与学习'))) return value
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      return null
    }

    const phoneList = await read(390, 844, true, '/discussions')
    assert.ok(phoneList, '390 list did not lay out')
    assert.equal(phoneList.inner, 390)
    assert.ok(phoneList.scroll <= 390, `390 list is wider than the screen: ${phoneList.scroll}`)
    assert.equal(phoneList.search, true)
    assert.equal(phoneList.dateText, '全部日期')
    assert.equal(phoneList.sameRow, true, '全部日期 dropped under the tabs')
    assert.ok((phoneList.rowGap ?? 0) <= 1, `list rows grew end padding (${phoneList.rowGap}px)`)
    scrollbarInside(phoneList.listBar, '390 list')
    assert.ok(phoneList.filters.some(f => f.name === '求职与学习'), '求职与学习 filter is missing')
    for (const f of phoneList.filters) {
      assert.ok(f.right <= phoneList.listRight + 0.5, `390 filter ${f.name} ends at ${f.right}, past the list column at ${phoneList.listRight}`)
      assert.equal(f.hit, true, `390 filter ${f.name} is covered or clipped at its centre`)
    }

    const phone = await read(390, 844, true, QA)
    assert.ok(phone, '390 detail did not lay out')
    assert.equal(phone.inner, 390)
    assert.ok(phone.scroll <= 390, `390 detail is wider than the screen: ${phone.scroll}`)
    assert.ok(phone.backH > 0 && phone.backH <= 24, `back link wraps (${phone.backH}px)`)
    assert.equal(phone.backLines, 1, `back link wraps onto ${phone.backLines} lines`)
    assert.match(phone.time?.text ?? '', /^\d{2}-\d{2} \d{2}:\d{2}$/)
    assert.equal(phone.time?.truncated, false, `time is cut: ${phone.time?.text}`)
    assert.equal(phone.time?.covered, false, `time runs under the copy button: ${phone.time?.text}`)

    const narrow = await read(320, 700, true, QA)
    assert.ok(narrow, '320 detail did not lay out')
    assert.ok(narrow.inner <= 336, `320 viewport laid out at ${narrow.inner}px`)
    assert.ok(narrow.scroll <= narrow.inner, `320 detail is wider than the screen: ${narrow.scroll}`)
    assert.equal(narrow.backLines, 1, `320 back link wraps onto ${narrow.backLines} lines`)
    assert.ok(narrow.backH > 0 && narrow.backH <= 24, `320 back link wraps (${narrow.backH}px)`)
    assert.match(narrow.time?.text ?? '', /^\d{2}-\d{2} \d{2}:\d{2}$/)
    assert.equal(narrow.time?.truncated, false, `320 time is cut: ${narrow.time?.text}`)
    assert.equal(narrow.time?.covered, false, `320 time runs under the copy button: ${narrow.time?.text}`)
    assert.equal(phone.qFont, phone.aFont, `question ${phone.qFont} and answer ${phone.aFont}`)
    assert.equal(phone.detailBar, null, '390 detail still scrolls inside a card')
    assert.equal(phone.detailOverflow, 'visible', '390 detail is still its own scroller')
    assert.equal(phone.cardBorder, 0, '390 detail still sits in a bordered card')
    assert.equal(phone.docScrolls, true, '390 detail: the page does not scroll')

    const desktop = await read(1280, 800, false, QA)
    assert.ok(desktop, 'desktop did not lay out')
    assert.equal(desktop.inner, 1280)
    assert.ok(desktop.scroll <= 1280, `desktop is wider than the screen: ${desktop.scroll}`)
    assert.equal(desktop.search, true)
    assert.equal(desktop.sameRow, true)
    assert.equal(desktop.dateText, '全部日期')
    assert.ok((desktop.rowGap ?? 0) <= 1, `desktop list rows grew end padding (${desktop.rowGap}px)`)
    scrollbarInside(desktop.listBar, 'desktop list')
    assert.equal(new Set(desktop.topicTop).size, 1, `desktop topic row wrapped: ${desktop.topicTop}`)
    for (const f of desktop.filters) assert.ok(f.right <= desktop.listRight + 0.5, `desktop filter ${f.name} runs past the list column`)
    scrollbarInside(desktop.detailBar, 'desktop detail')
    assert.equal(desktop.qFont, desktop.aFont, `question ${desktop.qFont} and answer ${desktop.aFont}`)
    assert.match(desktop.time?.text ?? '', /\d{2}-\d{2} \d{2}:\d{2}/)
    assert.equal(desktop.time?.truncated, false, `desktop time is cut: ${desktop.time?.text}`)
  } finally {
    page?.close()
    browser?.close()
    chrome?.kill()
    await vite?.close()
    api.kill()
  }
})
