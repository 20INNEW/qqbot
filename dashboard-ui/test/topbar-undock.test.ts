/** #441: after 问夹夹 leaves the right column, the top bar's tools stay on the first row.
 *  #545: a reload starts closed, so a remount must not bring the side column back —
 *  and must not bring the wrapped bar back either.
 *  Widths are the signed-in bar measured with synthetic data (classic nav is the five
 *  links shown before the knowledge base is live). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { panelOpenAfterLoad, panelOpenAfterPageChange } from '../src/public/agent.ts'

const headerSrc = readFileSync(new URL('../src/components/site/SiteHeader.tsx', import.meta.url), 'utf8')
const searchSrc = readFileSync(new URL('../src/public/CommandPalette.tsx', import.meta.url), 'utf8')
const siteSrc = readFileSync(new URL('../src/public/PublicSite.tsx', import.meta.url), 'utf8')
const agentSrc = readFileSync(new URL('../src/public/use-agent.ts', import.meta.url), 'utf8')

const BRAND = 229
const NAV = { classic: 321, knowledge: 274 }
const CLUSTER_GAP = 64
const SEARCH = { icon: 44, label: 192 }
const ASK = 99
const THEME = 44
const ACCOUNT = { avatar: 44, named: 201 }
const TOOL_GAP = 10

type Contract = { query: 'header' | 'frame'; searchAt: number; nameAt: number | null }

function contract(): Contract {
  const headerTag = headerSrc.match(/<header className="([^"]*)"/)?.[1] ?? ''
  const rowTag = headerSrc.match(/className="([^"]*page-frame[^"]*)"/)?.[1] ?? ''
  const query = headerTag.includes('@container') ? 'header' : rowTag.includes('@container') ? 'frame' : 'header'
  const name = headerSrc.match(/@\[(\d+)rem\]:flex/)
  const sized = searchSrc.match(/@min-\[(\d+)px\]:w-48/)
  const searchAt = sized ? Number(sized[1]) : searchSrc.includes('@7xl:w-48') ? 1280 : 10_000
  return { query, searchAt, nameAt: name ? Number(name[1]) * 16 : null }
}

/** A reload starts closed, including a wide screen that used to dock by default (#545). */
const openAfterReload = () => panelOpenAfterLoad()

const panelWidth = (viewport: number) => Math.min(520, Math.max(360, viewport * 0.28))
const pad = (viewport: number) => viewport >= 1280 ? 112 : viewport >= 640 ? 80 : 40

function place(viewport: number, open: boolean, nav: keyof typeof NAV, css: Contract) {
  const column = open ? viewport - panelWidth(viewport) - 10 : viewport - 10
  const frame = Math.min(1240, column)
  const content = frame - pad(viewport)
  const query = css.query === 'header' ? column : content
  const search = query >= css.searchAt
  const name = css.nameAt !== null && query >= css.nameAt
  const parts = [search ? SEARCH.label : SEARCH.icon]
  if (!open) parts.push(ASK)
  parts.push(THEME, name ? ACCOUNT.named : ACCOUNT.avatar)
  const tools = parts.reduce((sum, w) => sum + w, 0) + TOOL_GAP * (parts.length - 1)
  const need = BRAND + NAV[nav] + CLUSTER_GAP + tools
  return {
    lines: need <= content ? 1 : 2,
    dockAttr: open,
    storedOpen: open ? '1' : '0',
    query: Math.round(query),
    content: Math.round(content),
    need: Math.round(need),
  }
}

test('dock flag is removed when the panel closes, and a reload starts closed', () => {
  assert.match(siteSrc, /delete document\.documentElement\.dataset\.agentDocked/)
  assert.match(agentSrc, /panelOpenAfterPageChange/)
  assert.doesNotMatch(agentSrc, /qqbot\.agentOpen/)
  assert.equal(openAfterReload(), false)
  assert.equal(panelOpenAfterPageChange(true, 'home', 'entries'), false)
})

test('侧栏停靠切回顶栏：搜索、问夹夹、主题和账号留在第一行，重新挂载也一样', () => {
  const css = contract()
  for (const viewport of [1600, 1680, 1920]) {
    for (const nav of ['classic', 'knowledge'] as const) {
      const docked = place(viewport, true, nav, css)
      assert.equal(docked.lines, 1, `docked ${viewport} ${nav} ${JSON.stringify(docked)}`)
      assert.equal(docked.dockAttr, true)

      const closed = place(viewport, false, nav, css)
      assert.equal(closed.dockAttr, false)
      assert.equal(closed.storedOpen, '0')
      assert.equal(closed.lines, 1, `undocked ${viewport} ${nav} wraps (${closed.need}px into ${closed.content}px, query ${closed.query}px)`)

      const remounted = place(viewport, openAfterReload(), nav, css)
      assert.equal(remounted.dockAttr, false)
      assert.equal(remounted.lines, 1, `remount ${viewport} ${nav} ${JSON.stringify(remounted)}`)
    }
  }
})
