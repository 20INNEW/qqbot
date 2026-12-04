/** ego-browser regression script for dashboard audit issues #5-#8 against
 * test/mock-api-server.mjs. Run: `ego-browser nodejs < test/browser-scenarios.mjs`
 * after writing /tmp/qqdash-browser-config.json:
 * { "base": "http://127.0.0.1:4319", "out": "/abs/dir", "mode": "before|after", "spaceId": 12? }
 * Every scenario records observations and a pass flag for the fixed behaviour. */
const fs = await import('node:fs/promises')
const config = JSON.parse(await fs.readFile('/tmp/qqdash-browser-config.json', 'utf8'))
const { base, out, mode } = config
const task = config.spaceId ? await taskSpace(config.spaceId) : await taskSpace('qqdash audit ui fixes')
console.log(JSON.stringify({ spaceId: task.spaceId }))
const page = task.page('p1')
const results = []
const only = config.only ? new Set(config.only) : null

const rules = async (list = [], extra = {}) => { await fetch(`${base}/__mock/rules`, { method: 'POST', body: JSON.stringify({ rules: list, authed: true, ...extra }) }) }
const text = () => page.evaluate(() => document.body.innerText)
const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
const viewport = async (width, height, mobile) => page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile })
const shot = async name => page.screenshot({ path: `${out}/${mode}-${name}.png`, fullPage: true })
const waitText = async (needle, timeout = 6000) => { try { await page.waitForFunction(n => document.body.innerText.includes(n), needle, { timeout }); return true } catch { return false } }
const leak = t => /Unexpected|DOCTYPE|JSON|SyntaxError|Failed to execute|Expected ','|position \d+|\/srv\/private|origin-internal|internal error|forbidden \/|SYNTHETIC|凭据|\/私有/.test(t)
const clickRefresh = () => page.click('loc=role:button[name="刷新内容"]', { label: 'click refresh' })
async function search(q) { await page.fill('loc=role:textbox[name="搜索讨论"]', q); await page.press('loc=role:textbox[name="搜索讨论"]', 'Enter') }

async function scenario(name, fn) {
  if (only && !only.has(name)) return
  try { const r = await fn(); results.push({ name, ...r }) } catch (e) { results.push({ name, pass: false, error: String(e?.message ?? e).slice(0, 300) }) }
  await rules()
}

await viewport(390, 844, true)

await scenario('s5-stats-503', async () => {
  await rules([{ path: '/api/public/stats', status: 503, error: '统计暂时不可用' }])
  await page.goto(`${base}/`); const main = await waitText('合成问答 默认 #1'); const t = await text(); await shot('s5-stats-503-390')
  return { pass: main && !leak(t), mainVisible: main, statsErrorShown: t.includes('统计暂不可用') }
})
await scenario('s5-knowledge-hang', async () => {
  await rules([{ path: '/api/public/knowledge', match: { pageSize: '3' }, hang: true }])
  await page.goto(`${base}/`); const main = await waitText('合成问答 默认 #1', 4000); await shot('s5-knowledge-hang-390')
  return { pass: main, mainVisible: main }
})
await scenario('s5-knowledge-502-html', async () => {
  await rules([{ path: '/api/public/knowledge', match: { pageSize: '3' }, status: 502, kind: 'html' }])
  await page.goto(`${base}/`); const main = await waitText('合成问答 默认 #1'); const t = await text()
  return { pass: main && !leak(t), mainVisible: main, leaked: leak(t) }
})
await scenario('s5-trends-knowledge-fail', async () => {
  await rules([{ path: '/api/public/knowledge', status: 502, kind: 'html' }, { path: '/api/public/messages', status: 502, kind: 'html' }])
  await page.goto(`${base}/trends`); const ok = await waitText('群友消息'); await page.waitForTimeout(800); const t = await text(); await shot('s5-trends-390')
  return { pass: ok && t.includes('40') && !t.includes('暂时没有加载成功') && !leak(t), statsVisible: t.includes('40') }
})
await scenario('s6-discussion-refresh-503', async () => {
  await page.goto(`${base}/`); await waitText('合成问答 默认 #1')
  await rules([{ path: '/api/public/conversations', status: 503, error: '服务维护中' }])
  await clickRefresh(); await page.waitForTimeout(1500); const t = await text(); await shot('s6-refresh-503-390')
  const kept = t.includes('合成问答 默认 #1'), notice = t.includes('刷新失败')
  await rules(); let recovered = false
  if (notice) { await page.click('text="重试"', { label: 'retry refresh' }); await page.waitForTimeout(1200); recovered = !(await text()).includes('刷新失败') }
  return { pass: kept && notice && recovered && !leak(t), kept, notice, recovered }
})
await scenario('s6-report-refresh-503', async () => {
  await page.goto(`${base}/?view=reports`); await waitText('合成报告正文 all')
  await rules([{ path: '/api/public/reports', status: 502, kind: 'html' }])
  await clickRefresh(); await page.waitForTimeout(1500); const t = await text(); await shot('s6-report-refresh-390')
  return { pass: t.includes('合成报告正文 all') && t.includes('刷新失败') && !leak(t), kept: t.includes('合成报告正文 all') }
})
await scenario('s6-scope-switch-error', async () => {
  await page.goto(`${base}/`); await waitText('合成问答 默认 #1')
  await rules([{ path: '/api/public/conversations', match: { q: '新范围' }, status: 503 }])
  await search('新范围'); await page.waitForTimeout(1500); const t = await text(); await shot('s6-scope-switch-390')
  return { pass: !t.includes('合成问答 默认') && t.includes('暂时没有加载成功') && !t.includes('刷新失败') && !leak(t), oldShown: t.includes('合成问答 默认') }
})
await scenario('s6-stats-scope-switch', async () => {
  await page.goto(`${base}/trends`); await waitText('群友消息'); await page.waitForTimeout(500)
  await rules([{ path: '/api/public/stats', match: { from: '2026-09-20' }, status: 503 }])
  await page.goto(`${base}/`); await waitText('合成问答 默认 #1')
  // Date change is a new scope; the old totals (60 records) must not remain as current.
  await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent?.includes('全部日期')); b?.click() })
  await page.waitForSelector('#from', { timeout: 3000 }); await page.evaluate(() => { const input = document.querySelector('#from'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '2026-09-20'); input.dispatchEvent(new Event('input', { bubbles: true })) }); await page.press('#from', 'Escape'); await page.waitForTimeout(1500)
  const t = await text(); await shot('s6-stats-scope-390')
  const requested = (await (await fetch(`${base}/__mock/log`)).json()).some(r => r.path.includes('stats?from=2026-09-20'))
  return { pass: requested && !/60\s*条记录/.test(t), requested, text: t.match(/[—\d]+\s*条记录/)?.[0], trendNote: t.includes('统计暂不可用') }
})
await scenario('s6-stale-response', async () => {
  await page.goto(`${base}/`); await waitText('合成问答 默认 #1')
  await rules([{ path: '/api/public/conversations', match: { q: '慢查询' }, delay: 2500 }])
  await search('慢查询'); await page.waitForTimeout(200); await search('快查询'); await page.waitForTimeout(3500)
  const t = await text()
  return { pass: t.includes('合成问答 快查询 #1') && !t.includes('合成问答 慢查询'), fast: t.includes('快查询 #1'), slow: t.includes('合成问答 慢查询') }
})
for (const [name, rule] of [['s7-html-502', { status: 502, kind: 'html' }], ['s7-empty-504', { status: 504, kind: 'empty' }], ['s7-badjson-200', { status: 200, kind: 'badjson' }], ['s7-json-400', { status: 400, error: '问答查询参数无效' }], ['s7-json-503-secret', { status: 503, error: '加载失败，凭据=SYNTHETIC_SECRET_MARKER' }], ['s7-json-400-private-path', { status: 400, error: '读取 /私有/凭据 失败' }], ['s7-text-403', { status: 403, kind: 'text' }]]) {
  await scenario(name, async () => {
    await rules([{ path: '/api/public/conversations', ...rule }])
    await page.goto(`${base}/`); await waitText('暂时没有加载成功'); await page.waitForTimeout(500); const t = await text(); await shot(`${name}-390`)
    const alert = await page.evaluate(() => [...document.querySelectorAll('[role=alert]')].map(n => n.innerText).join(' | '))
    return { pass: !leak(t) && alert.length > 0, alert: alert.slice(0, 200), leaked: leak(t) }
  })
}
await scenario('s7-detail-404', async () => {
  await page.goto(`${base}/?view=qa&id=bad`); await waitText('内容暂不可用'); const t = await text()
  return { pass: t.includes('内容暂不可用') && !leak(t) && (await page.evaluate(() => document.querySelectorAll('[data-conversation-id]').length)) === 0 }
})
await scenario('s7-interviews-badjson', async () => {
  await rules([{ path: '/api/public/interviews', status: 200, kind: 'badjson' }])
  await page.goto(`${base}/interviews`); await page.waitForTimeout(1500); const t = await text(); await shot('s7-interviews-badjson-390')
  return { pass: !leak(t) && t.includes('重试'), leaked: leak(t) }
})
const autoLine = async () => (await text()).split('\n').filter(l => l.startsWith('自动更新') || l.startsWith('已收录') || l.includes('最早可见')).join(' / ')
await scenario('s8-meta-delay', async () => {
  await rules([{ path: '/api/public/meta', delay: 4000 }])
  await page.goto(`${base}/`); await waitText('合成问答 默认 #1'); const line = await autoLine(); await shot('s8-meta-loading-390')
  return { pass: !line.includes('未启用') && !line.includes('暂无'), line }
})
await scenario('s8-meta-fail', async () => {
  await rules([{ path: '/api/public/meta', status: 502, kind: 'html' }])
  await page.goto(`${base}/`); await waitText('合成问答 默认 #1'); await page.waitForTimeout(800); const line = await autoLine(); await shot('s8-meta-fail-390')
  return { pass: !line.includes('未启用') && !line.includes('暂无') && /不可获取/.test(line), line }
})
await scenario('s8-meta-disabled', async () => {
  await rules([{ path: '/api/public/meta', body: { enabled: true, historyStartDate: '2026-09-05', description: '', limitations: '', deletionNotice: '', automation: { enabled: false, state: 'idle', schedule: '', lastUpdate: null, lastIngestedAt: null, lastPublishedAt: null } } }])
  await page.goto(`${base}/`); await waitText('合成问答 默认 #1'); await page.waitForTimeout(800); const line = await autoLine(); await shot('s8-meta-disabled-390')
  return { pass: line.includes('未启用') && line.includes('暂无'), line }
})
await scenario('s8-meta-empty-history', async () => {
  await rules([{ path: '/api/public/meta', body: { enabled: true, historyStartDate: null, description: '', limitations: '', deletionNotice: '', automation: { enabled: true, state: 'ok', schedule: '', lastUpdate: null, lastIngestedAt: null, lastPublishedAt: null } } }])
  await page.goto(`${base}/`); await waitText('合成问答 默认 #1'); await page.waitForTimeout(800); const line = await autoLine()
  return { pass: line.includes('已启用') && line.includes('暂无记录'), line }
})
await scenario('s8-meta-ok-and-review-error', async () => {
  await rules([{ path: '/api/public/meta', body: { enabled: true, historyStartDate: '2026-09-05', description: '', limitations: '', deletionNotice: '', automation: { enabled: true, state: 'error', schedule: '', lastUpdate: '2026-09-21T10:00:00Z', lastIngestedAt: null, lastPublishedAt: null } } }])
  await page.goto(`${base}/`); await waitText('合成问答 默认 #1'); await page.waitForTimeout(800); const line = await autoLine()
  return { pass: line.includes('暂时失败，保留已公开内容'), line }
})
await scenario('admin-logout-clears', async () => {
  await rules([], { authed: true })
  await page.goto(`${base}/admin`); const shown = await waitText('合成问答 默认 #1')
  await page.click('loc=role:button[name="退出登录"]', { label: 'logout' }); const login = await waitText('管理员登录'); const t = await text(); await shot('admin-logout-390')
  return { pass: shown && login && !t.includes('合成问答'), shown, login }
})
await scenario('admin-session-expired-401', async () => {
  await rules([], { authed: true })
  await page.goto(`${base}/admin`); await waitText('合成问答 默认 #1')
  await rules([{ path: '/api/conversations', status: 401, error: '未登录' }], { authed: false })
  await clickRefresh(); const login = await waitText('管理员登录', 4000); const t = await text()
  return { pass: login && !t.includes('合成问答'), login, privateStillShown: t.includes('合成问答') }
})
await scenario('admin-logout-network-fail', async () => {
  await rules([], { authed: true })
  await page.goto(`${base}/admin`); await waitText('合成问答 默认 #1')
  await rules([{ path: '/api/logout', status: 502, kind: 'html' }])
  await page.click('loc=role:button[name="退出登录"]', { label: 'logout' }); await page.waitForTimeout(1200); const t = await text()
  return { pass: !leak(t), leaked: leak(t), note: t.includes('退出') ? 'still on admin with error toast' : '' }
})
await scenario('admin-me-502', async () => {
  await rules([{ path: '/api/me', status: 502, kind: 'html' }])
  await page.goto(`${base}/admin`); await page.waitForTimeout(1500); const t = await text(); await shot('admin-me-502-390')
  return { pass: !leak(t) && !t.includes('管理员密码') && t.includes('重试'), showsLoginForm: t.includes('管理员密码') }
})
for (const [label, w, h, m] of [['390', 390, 844, true], ['375', 375, 812, true], ['1280', 1280, 900, false]]) {
  await scenario(`layout-${label}`, async () => {
    await viewport(w, h, m)
    await page.goto(`${base}/`); await waitText('合成问答 默认 #1')
    await rules([{ path: '/api/public/conversations', status: 502, kind: 'html' }, { path: '/api/public/stats', status: 503 }])
    await clickRefresh(); await page.waitForTimeout(1500); const a = await noOverflow(); await shot(`layout-refresh-fail-${label}`)
    await rules([{ path: '/api/public/conversations', status: 502, kind: 'html' }, { path: '/api/public/meta', status: 503 }])
    await page.goto(`${base}/`); await waitText('暂时没有加载成功'); await page.waitForTimeout(600); const b = await noOverflow(); await shot(`layout-initial-fail-${label}`)
    await rules(); await page.goto(`${base}/`); await waitText('合成问答 默认 #1'); await page.waitForTimeout(800); const c = await noOverflow(); await shot(`layout-ok-${label}`)
    return { pass: a && b && c, noOverflow: [a, b, c] }
  })
}
await page.cdp('Emulation.clearDeviceMetricsOverride', {})
await fs.writeFile(`${out}/${mode}-results.json`, JSON.stringify(results, null, 2))
console.log(JSON.stringify(results.map(r => ({ name: r.name, pass: r.pass, ...Object.fromEntries(Object.entries(r).filter(([k]) => !['name', 'pass'].includes(k))) }))))
if (config.finish) await task.finish({ keep: [] })
