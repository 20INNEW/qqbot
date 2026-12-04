/** Admin topic management (#531, #1216). */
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
