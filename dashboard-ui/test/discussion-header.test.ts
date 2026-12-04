/** #1354, #1425: the /discussions header on phones and tablets. Ten widths (320, 360, 375, 380, 390, 393, 430, 768,
 * 1024, 1280), with the list's four-digit tab counts, one 30+ character topic and 6 and 16 topics:
 * - the long topic chip is never wider than its row and shortens with an ellipsis instead of being cut;
 * - below lg the header scrolls with the list, so the list keeps usable height and nothing (status row included)
 *   is cut off; from lg up the header stays above a list that scrolls;
 * - the date button stays on the tabs' row, and its right edge lines up with the search box at every width;
 * - with no date picked the button is icon-only up to 400px and shows its text above, so 375 and 380 look alike;
 * - with a date range picked the button is on the tabs' row or fills a row of its own: no gap on the left;
 * - the first screen shows the first list row, 320x640 with 16 topics included. */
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

const WIDTHS = [320, 360, 375, 380, 390, 393, 430, 768, 1024, 1280]
const TOPIC_COUNTS = [6, 16]
/** How much of the first list row the first screen must show: its name, time and the start of the question. */
const FIRST_ROW = 56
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

type Header = {
  inner: number
  scroll: number
  topics: number
  tabsText: string
  sameRow: boolean
  dateRight: number
  dateLeft: number
  dateWidth: number
  dateText: boolean
  searchLeft: number
  firstRowTop: number
  firstScreenBottom: number
  widths: string
  searchRight: number
  longChip: { width: number; row: number; ellipsis: boolean; text: string } | null
  chipsPastRow: string[]
  scroller: 'aside' | 'list'
  headerHeight: number
  listVisible: number
  stuck: string[]
}

const MEASURE = `(() => {
  const aside = document.querySelector('aside[aria-label="原始讨论列表"]')
  const list = aside && aside.querySelector('.overflow-y-auto, [class*="max-lg:overflow-visible"]')
  const header = aside && aside.firstElementChild
  const chipRow = document.querySelector('[aria-label="话题"]')
  const tabs = document.querySelector('[role="tablist"]')
  const date = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').startsWith('日期范围'))
  const search = document.querySelector('form[role="search"]')
  const rows = document.querySelectorAll('a[id^="qa-row-"]')
  const chips = chipRow ? [...chipRow.querySelectorAll('button')] : []
  const counts = tabs ? [...tabs.querySelectorAll('span')].map(s => s.textContent) : []
  if (!aside || !header || !chipRow || !tabs || !date || !search || !rows.length || counts.length < 2 || counts.some(c => !/^\\d+$/.test(c))) return null
  if (document.fonts && document.fonts.status !== 'loaded') return null
  const phone = getComputedStyle(aside).overflowY === 'auto'
  // Polling measures again and again, and each pass scrolls: start every pass from the top.
  // Instantly: the page may scroll smoothly, and a reading taken mid-scroll still shows the header.
  const jump = (el, top) => el.scrollTo({ top, left: 0, behavior: 'instant' })
  jump(aside, 0); jump(list, 0); jump(window, 0)
  // First screen, before anything is scrolled: where the first row starts and where the pager (or the viewport) cuts.
  const firstScreenBottom = Math.min(window.innerHeight, aside.lastElementChild.getBoundingClientRect().top)
  const scroller = phone ? aside : list
  const tabsBox = tabs.getBoundingClientRect(), dateBox = date.getBoundingClientRect()
  const rowBox = chipRow.getBoundingClientRect()
  const long = chips.find(b => (b.textContent || '').length > 30)
  const wraps = getComputedStyle(chipRow).flexWrap === 'wrap'
  // Scroll the header away and measure what is left for rows. Below lg that is the aside's own area
  // minus the pager stuck at its bottom; from lg up it is the list scroller itself.
  jump(scroller, phone ? header.getBoundingClientRect().height : 0)
  const pager = aside.lastElementChild.getBoundingClientRect()
  const area = scroller.getBoundingClientRect()
  const listVisible = phone ? Math.min(area.bottom, pager.top) - Math.max(area.top, header.getBoundingClientRect().bottom) : area.height
  const stuck = []
  for (const el of [...header.querySelectorAll('button[aria-pressed], [role="tab"], button[aria-label^="日期范围"]')]) {
    el.scrollIntoView({ block: 'nearest' })
    const r = el.getBoundingClientRect()
    if (!el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) stuck.push((el.textContent || '').trim() || 'date')
  }
  return {
    inner: window.innerWidth,
    scroll: document.documentElement.scrollWidth,
    topics: chips.length - 1,
    tabsText: (tabs.textContent || '').replace(/\\s+/g, ''),
    sameRow: Math.abs(tabsBox.top - dateBox.top) < 8,
    dateRight: dateBox.right,
    dateLeft: dateBox.left,
    dateWidth: dateBox.width,
    dateText: date.querySelector('span').getBoundingClientRect().width > 1 && getComputedStyle(date.querySelector('span')).position !== 'absolute',
    searchLeft: search.getBoundingClientRect().left,
    firstRowTop: rows[0].getBoundingClientRect().top,
    firstScreenBottom,
    widths: [tabsBox.width, dateBox.width, search.getBoundingClientRect().width].map(Math.round).join('/'),
    searchRight: search.getBoundingClientRect().right,
    longChip: long ? { width: long.getBoundingClientRect().width, row: rowBox.width, ellipsis: getComputedStyle(long).textOverflow === 'ellipsis', text: long.textContent } : null,
    chipsPastRow: wraps ? chips.filter(b => b.getBoundingClientRect().right > rowBox.right + 0.5).map(b => b.textContent) : [],
    scroller: phone ? 'aside' : 'list',
    headerHeight: header.getBoundingClientRect().height,
    listVisible,
    stuck,
  }
})()`

chromeLockedTest('话题多、标签长、计数三位数时头部不挤掉列表', 600_000, async () => {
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
    // Pick the whole month in the calendar: the button's text then becomes the range, the longest label it takes.
    const pickRange = async () => {
      await evaluate(`[...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').startsWith('日期范围')).click()`)
      for (let i = 0; i < 100; i++) {
        if (await evaluate<number>(`document.querySelectorAll('[role="gridcell"] button:not([disabled])').length`)) break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      // Two clicks, re-reading the cells in between: the first one re-renders the calendar.
      await evaluate(`document.querySelectorAll('[role="gridcell"] button:not([disabled])')[0].click()`)
      await new Promise(resolve => setTimeout(resolve, 300))
      await evaluate(`(() => { const days = document.querySelectorAll('[role="gridcell"] button:not([disabled])'); days[days.length - 1].click() })()`)
      await new Promise(resolve => setTimeout(resolve, 300))
      await evaluate(`document.activeElement && document.activeElement.blur()`)
      await page!.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await page!.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      for (let i = 0; i < 100; i++) {
        const label = await evaluate<string>(`[...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').startsWith('日期范围')).getAttribute('aria-label')`)
        if (label && !label.includes('全部日期')) return label
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      return null
    }
    const measure = async (topics: number) => {
      let last = ''
      for (let i = 0; i < 100; i++) {
        const value = await evaluate<Header | null>(MEASURE)
        // Buttons animate their size: take the reading once two passes agree.
        if (value && value.topics === topics && JSON.stringify(value) === last) return value
        last = value ? JSON.stringify(value) : ''
        await new Promise(resolve => setTimeout(resolve, 300))
      }
      return null
    }

    const read = async (width: number, height: number, topics: number) => {
      await page!.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 })
      await page!.send('Page.navigate', { url: 'about:blank' })
      await page!.send('Runtime.evaluate', { expression: `window.name = 'topics:${topics}'` })
      await page!.send('Page.navigate', { url: `http://127.0.0.1:${webPort}/discussions` })
      for (let i = 0; i < 200; i++) {
        const result = await page!.send('Runtime.evaluate', { expression: MEASURE, returnByValue: true })
        const value = (result.result as { value?: Header | null }).value
        if (value && value.topics === topics) return measure(topics)
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      return null
    }

    for (const width of WIDTHS) {
      for (const topics of TOPIC_COUNTS) {
        const where = `${width}px, ${topics} topics`
        // 360x640 is the small phone of the report; tablets and desktops get a normal window.
        const h = await read(width, width <= 430 ? 640 : width === 768 ? 1024 : 800, topics)
        assert.ok(h, `${where}: header did not lay out`)
        assert.ok(h.scroll <= h.inner, `${where}: page is wider than the screen (${h.scroll})`)
        assert.equal(h.sameRow, true, `${where}: the date button dropped under the tabs (${h.tabsText}; tabs/date/row ${h.widths})`)
        assert.ok(Math.abs(h.dateRight - h.searchRight) <= 0.5, `${where}: date button ends at ${h.dateRight}, the search box at ${h.searchRight}`)
        assert.match(h.tabsText, /\d{4}\D+\d{4}/, `${where}: both tab counts should have four digits (${h.tabsText})`)
        assert.equal(h.dateText, width > 400, `${where}: the date button ${h.dateText ? 'shows' : 'hides'} its text`)
        assert.ok(h.firstScreenBottom - h.firstRowTop >= FIRST_ROW, `${where}: the first screen ends at ${Math.round(h.firstScreenBottom)}px, the first row starts at ${Math.round(h.firstRowTop)}px`)
        assert.ok(h.longChip, `${where}: the long topic is missing`)
        assert.ok(h.longChip.width <= h.longChip.row + 0.5, `${where}: the long topic chip is ${h.longChip.width}px in a ${h.longChip.row}px row`)
        assert.equal(h.longChip.ellipsis, true, `${where}: the long topic chip would be cut without an ellipsis`)
        assert.deepEqual(h.chipsPastRow, [], `${where}: topic chips run past the row`)
        assert.equal(h.scroller, width < 1024 ? 'aside' : 'list', `${where}: the ${h.scroller} scrolls`)
        assert.ok(h.listVisible >= 200, `${where}: the list has ${Math.round(h.listVisible)}px (header ${Math.round(h.headerHeight)}px)`)
        assert.deepEqual(h.stuck, [], `${where}: filters that cannot be reached: ${h.stuck}`)

        // The same page with a range picked: the button either stays on the tabs' row or fills a row of its own.
        const label = await pickRange()
        assert.ok(label, `${where}: no date range was picked`)
        const r = await measure(topics)
        assert.ok(r, `${where}, range: header did not lay out`)
        assert.ok(r.scroll <= r.inner, `${where}, range: page is wider than the screen (${r.scroll})`)
        assert.equal(r.dateText, true, `${where}, range: the picked range is not shown (${label})`)
        assert.ok(Math.abs(r.dateRight - r.searchRight) <= 0.5, `${where}, range: date button ends at ${r.dateRight}, the search box at ${r.searchRight}`)
        assert.ok(r.sameRow || Math.abs(r.dateLeft - r.searchLeft) <= 0.5, `${where}, range: the date button is alone on its row and leaves a gap (${r.dateLeft} vs ${r.searchLeft}; tabs/date/search ${r.widths})`)
        assert.ok(r.firstScreenBottom - r.firstRowTop >= FIRST_ROW, `${where}, range: the first screen ends at ${Math.round(r.firstScreenBottom)}px, the first row starts at ${Math.round(r.firstRowTop)}px`)
        assert.deepEqual(r.stuck, [], `${where}, range: filters that cannot be reached: ${r.stuck}`)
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
