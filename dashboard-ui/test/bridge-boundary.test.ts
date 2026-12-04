/** #1393: a CopilotBridge chunk that fails to load must not blank the site: the boundary clears the switch and the page stays. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Window } from 'happy-dom'
import { createElement as h, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import BridgeBoundary from '../src/public/BridgeBoundary.ts'
import { COPILOT_FLAG } from '../src/public/agent-transport.ts'

test('a rejected lazy bridge import is contained: switch cleared, siblings still rendered', async () => {
  const win = new Window({ url: 'http://localhost/' })
  const g = globalThis as unknown as Record<string, unknown>
  for (const key of ['window', 'document', 'localStorage', 'navigator', 'HTMLElement', 'Node', 'Event']) Object.defineProperty(g, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true })
  g.IS_REACT_ACT_ENVIRONMENT = true
  win.localStorage.setItem(COPILOT_FLAG, '1')
  const errors: unknown[][] = []
  const realError = console.error
  console.error = (...a: unknown[]) => { errors.push(a) }
  try {
    const Broken = lazy(() => Promise.reject(new Error('Failed to fetch dynamically imported module')))
    const el = win.document.createElement('div')
    win.document.body.appendChild(el)
    const root = createRoot(el as unknown as Element)
    root.render(h('main', null, h('p', null, '页面还在'), h(BridgeBoundary, null, h(Suspense, { fallback: null }, h(Broken)))))
    for (let i = 0; i < 50 && win.localStorage.getItem(COPILOT_FLAG) !== null; i++) await new Promise(r => setTimeout(r, 20))
    assert.equal(win.localStorage.getItem(COPILOT_FLAG), null, 'the switch is cleared')
    assert.match(el.innerHTML, /页面还在/, 'the page did not go blank')
    root.unmount()
  } finally { console.error = realError }
})
