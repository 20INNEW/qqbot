/** Admin topic management (#531, #1216, #53). */
import test from 'node:test'
import assert from 'node:assert/strict'

test('分类表 shows the error and a retry when /api/topics answers 503, never an empty table (#1216)', async () => {
  const path = await import('node:path')
  const { createTestServer } = await import('./vite-test-server.ts')
  const root = path.resolve(import.meta.dirname, '..')
  const vite = await createTestServer({
    root, configFile: false,
    resolve: { alias: { '@': path.join(root, 'src') } },
    plugins: [(await import('@vitejs/plugin-react')).default()],
    server: { middlewareMode: true }, appType: 'custom', logLevel: 'error',
  })
  try {
    const { createElement } = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { parseResponse, ApiError } = await import('../src/api.ts')
    const { CatalogGate } = await vite.ssrLoadModule('/src/admin/TopicManage.tsx') as { CatalogGate: (props: Record<string, unknown>) => unknown }
    // Synthetic 503 response.
    const response = new Response(JSON.stringify({ error: '服务暂时不可用' }), { status: 503, headers: { 'content-type': 'application/json' } })
    const error = await parseResponse(response).then(() => null, e => e)
    assert.ok(error instanceof ApiError)
    const render = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(CatalogGate as never, { onRetry() {}, ...props }, createElement('table', null, 'CATALOG-TABLE')))
    const failed = render({ loading: false, error })
    assert.match(failed, /服务暂时不可用（HTTP 503）/)
    assert.match(failed, /role="alert"/)
    assert.match(failed, /重试/)
    assert.doesNotMatch(failed, /CATALOG-TABLE/)
    assert.doesNotMatch(render({ loading: true }), /CATALOG-TABLE/)
    assert.match(render({ loading: false }), /CATALOG-TABLE/)
  } finally { await vite.close() }
})

test('empty /api/topics 200 renders empty-state guidance and allows creating the first root folder (#53)', async () => {
  const path = await import('node:path')
  const { Window } = await import('happy-dom')
  const { createTestServer } = await import('./vite-test-server.ts')

  const win = new Window({ url: 'http://127.0.0.1:4319/admin' })
  const g = globalThis as typeof globalThis & Record<string, unknown>
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>()
  const install = (key: string, value: unknown) => {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }
  install('window', win)
  install('document', win.document)
  install('HTMLElement', win.HTMLElement)
  install('HTMLInputElement', win.HTMLInputElement)
  install('HTMLTextAreaElement', win.HTMLTextAreaElement)
  install('HTMLSelectElement', win.HTMLSelectElement)
  install('Element', win.Element)
  install('Node', win.Node)
  install('DocumentFragment', win.DocumentFragment)
  install('MutationObserver', win.MutationObserver)
  install('getComputedStyle', win.getComputedStyle.bind(win))
  install('requestAnimationFrame', (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 0))
  install('cancelAnimationFrame', (id: number) => win.clearTimeout(id))
  install('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(win.document, 'visibilityState', { value: 'visible', configurable: true })

  const folders: { id: string; name: string; intro: string; position: number; qaCount: number; knowledgeCount: number; pendingCount: number; children: [] }[] = []
  const posts: unknown[] = []
  install('fetch', (async (url: string, init?: RequestInit) => {
    const target = new URL(String(url), 'http://127.0.0.1')
    if (target.pathname === '/api/topics' && (!init?.method || init.method === 'GET')) {
      return Response.json({ items: [...folders] })
    }
    if (target.pathname === '/api/topics' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}')) as { op: string; id: string; name: string; intro?: string }
      posts.push(body)
      if (body.op === 'create') {
        folders.push({ id: body.id, name: body.name, intro: body.intro ?? '', position: folders.length, qaCount: 0, knowledgeCount: 0, pendingCount: 0, children: [] })
      }
      return Response.json({ ok: true })
    }
    if (target.pathname === '/api/topics/items') {
      return Response.json({ items: [], total: 0, page: 1, pageSize: 8 })
    }
    return Response.json({ error: 'unexpected' }, { status: 404 })
  }) as typeof fetch)

  const root = path.resolve(import.meta.dirname, '..')
  const vite = await createTestServer({
    root, configFile: false,
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: { '@': path.join(root, 'src') } },
    plugins: [(await import('@vitejs/plugin-react')).default()],
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
    ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
  })
  try {
    const { act, createElement } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { TopicManage } = await vite.ssrLoadModule('/src/admin/TopicManage.tsx') as { TopicManage: () => unknown }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const flush = async () => { await act(async () => { await new Promise(r => setTimeout(r, 0)) }) }
    await act(async () => { root.render(createElement(TopicManage)) })
    await flush()

    assert.match(host.textContent ?? '', /还没有话题/)
    assert.match(host.textContent ?? '', /到分类表里添加第一个文件夹。/)
    assert.equal(host.querySelector('[role="alert"]'), null)

    const clickTab = async (label: string) => {
      const btn = [...host.querySelectorAll('button')].find(node => (node.textContent ?? '').startsWith(label))
      assert.ok(btn, label)
      await act(async () => { btn.click() })
      await flush()
    }

    await clickTab('待确认')
    assert.match(host.textContent ?? '', /没有待确认的归类/)

    await clickTab('分类表')
    assert.match(host.textContent ?? '', /新文件夹/)
    assert.equal(host.querySelector('[role="alert"]'), null)

    const inputs = host.querySelectorAll('form input')
    const idInput = inputs[0] as HTMLInputElement
    const nameInput = inputs[1] as HTMLInputElement
    const setVal = (el: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set
      setter?.call(el, value)
      el.dispatchEvent(new win.Event('input', { bubbles: true }))
    }
    await act(async () => {
      setVal(idInput, 'getting-started')
      setVal(nameInput, '入门指南')
    })
    const form = host.querySelector('form')!
    await act(async () => { form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true })) })
    await flush()

    assert.deepEqual(posts, [{ op: 'create', id: 'getting-started', name: '入门指南', intro: '' }])
    await clickTab('文件夹')
    assert.match(host.textContent ?? '', /入门指南/)
    assert.doesNotMatch(host.textContent ?? '', /还没有话题/)

    await act(async () => { root.unmount() })
    host.remove()
  } finally {
    await vite.close()
    for (const [key, desc] of savedGlobals) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete g[key]
    }
  }
})
