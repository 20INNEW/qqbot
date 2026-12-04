/** Runs the built entry chunk in happy-dom with a recording fetch stub (#1341). One entry per process. */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Window } from 'happy-dom'

const nativeSetTimeout = setTimeout
export const sleep = (ms: number) => new Promise(resolve => nativeSetTimeout(resolve, ms))

export async function runEntry(dir: string, entry: string, pageUrl: string, answer: (pathname: string) => unknown, ssr = '') {
  const win = new Window({ url: pageUrl, settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, suppressInsecureJavaScriptEnvironmentWarning: true } })
  const g = globalThis as typeof globalThis & Record<string, unknown>
  const install = (key: string, value: unknown) => Object.defineProperty(g, key, { value, configurable: true, writable: true })
  for (const key of ['window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'location', 'history', 'MutationObserver', 'HTMLElement', 'Element', 'Node', 'Event', 'ErrorEvent', 'CustomEvent']) install(key, (win as unknown as Record<string, unknown>)[key])
  install('getComputedStyle', win.getComputedStyle.bind(win))
  const media = (query: string) => ({ matches: query.includes('min-width: 1024px'), media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false } })
  g.matchMedia = media
  win.matchMedia = media as typeof win.matchMedia
  install('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 16))
  install('cancelAnimationFrame', (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>))
  // The app's timers (refresh intervals, analytics) must not keep the test process alive.
  for (const name of ['setTimeout', 'setInterval'] as const) {
    const native = g[name] as typeof setTimeout
    install(name, ((fn: TimerHandler, ms?: number, ...args: unknown[]) => { const id = native(fn, ms, ...args); id.unref?.(); return id }) as typeof setTimeout)
  }
  const root = win.document.createElement('div')
  root.id = 'root'
  // #1522: what the Worker rendered into #root before the script ran.
  root.innerHTML = ssr
  win.document.body.appendChild(root)
  // Everything that ever showed up under #root, so a short-lived loading state can still be asserted.
  const everRendered: string[] = []
  new win.MutationObserver(() => { everRendered.push(root.innerHTML) }).observe(root, { childList: true, subtree: true })
  const requested: string[] = []
  install('fetch', (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://127.0.0.1')
    requested.push(url.pathname)
    return new Response(JSON.stringify(answer(url.pathname)), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch)
  await import(pathToFileURL(path.join(dir, entry)).href)
  const waitFor = async (pred: () => boolean, ms = 3000) => {
    for (let i = 0; i < ms / 20 && !pred(); i++) await sleep(20)
  }
  return { win, root, requested, waitFor, everRendered }
}
