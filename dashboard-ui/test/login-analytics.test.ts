/** Login form checks and the events that form actually sends (#477). */
import { describe, test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { Window } from 'happy-dom'
import type { ViteDevServer } from 'vite'
import { createTestServer } from './vite-test-server.ts'
import { setUsageAdmin } from '../src/public/is-admin.ts'

const win = new Window({ url: 'https://site.example/login' })
const g = globalThis as typeof globalThis & Record<string, unknown>
const install = (key: string, value: unknown) => {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
}
install('window', win)
install('document', win.document)
install('HTMLElement', win.HTMLElement)
install('Element', win.Element)
install('Node', win.Node)
install('localStorage', win.localStorage)
install('sessionStorage', win.sessionStorage)
install('location', win.location)
install('history', win.history)
install('MutationObserver', win.MutationObserver)
install('DocumentFragment', win.DocumentFragment)
install('getComputedStyle', win.getComputedStyle.bind(win))
install('requestAnimationFrame', (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 0))
install('cancelAnimationFrame', (id: number) => win.clearTimeout(id))
install('IS_REACT_ACT_ENVIRONMENT', true)
const media = (query: string) => ({
  matches: query.includes('min-width: 1024px'), media: query, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false },
})
g.matchMedia = media
win.matchMedia = media as typeof win.matchMedia

type Ev = { name: string; data: Record<string, unknown> }
const seen: Ev[] = []
g.umami = { track(name: string, data?: Record<string, unknown>) { seen.push({ name, data: data ?? {} }) } }

const EMAIL = 'reader@example.org'
const POISON = `验证码失败 ${EMAIL} 10001`
type Held = { status: number; body: Record<string, unknown> }
let startReply: Held = { status: 200, body: { ok: true } }
let verifyReply: Held = { status: 400, body: { error: POISON, reason: 'code_wrong' } }
let linkReply: Held = { status: 200, body: { ok: true, created: true, isAdmin: true } }
let holdVerify: ((value: Held) => void) | null = null
const calls: string[] = []

g.fetch = (async (url: string) => {
  const target = String(url)
  calls.push(target)
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  if (target.includes('/api/auth/me')) return json(401, { loggedIn: false })
  if (target.includes('/api/auth/email/start')) return json(startReply.status, startReply.body)
  if (target.includes('/api/auth/email/verify')) return new Promise(resolve => { holdVerify = value => resolve(json(value.status, value.body)) })
  if (target.includes('/api/auth/email/link')) return json(linkReply.status, linkReply.body)
  return json(404, { error: 'no' })
}) as typeof fetch

const vite: ViteDevServer = await createTestServer({
  configFile: path.join(import.meta.dirname, '../vite.config.ts'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
})
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { LoginPage } = await vite.ssrLoadModule('/src/public/LoginPage.tsx') as { LoginPage: () => unknown }

async function flush() {
  for (let i = 0; i < 20; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}
function button(label: string) {
  return [...document.querySelectorAll('button')].find(node => node.textContent?.replace(/\s+/g, '') === label) as HTMLButtonElement | undefined
}
function setValue(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(el, value)
  el.dispatchEvent(new win.Event('input', { bubbles: true }))
}
async function mount() {
  seen.length = 0
  calls.length = 0
  holdVerify = null
  setUsageAdmin(false, true)
  history.replaceState(null, '', '/login')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(LoginPage)) })
  await flush()
  return { async unmount() { await act(async () => { root.unmount() }); host.remove() } }
}
async function reachCode(rootUnmount?: { unmount(): Promise<void> }) {
  const page = rootUnmount ?? await mount()
  const email = document.querySelector<HTMLInputElement>('#login-email')
  assert.ok(email)
  await act(async () => { setValue(email, EMAIL) })
  startReply = { status: 200, body: { ok: true } }
  await act(async () => { button('发送登录邮件')!.click() })
  await flush()
  assert.ok(document.querySelector('#login-code'))
  return page
}
function assertNoIdentity(events: Ev[]) {
  const dumped = JSON.stringify(events)
  assert.doesNotMatch(dumped, /@|reader|10001|example\.org/)
  for (const event of events) {
    assert.equal(typeof event.data.is_admin, 'boolean')
    assert.equal(event.name === 'auth_page_view', false)
  }
}

describe('login form', { concurrency: 1 }, () => {
  test('empty and bad email errors sit under the input on blur and input, before send', async () => {
    const page = await mount()
    const email = document.querySelector<HTMLInputElement>('#login-email')!
    assert.equal(document.querySelector('#login-email-error'), null)
    await act(async () => { email.focus(); email.blur() })
    assert.equal(document.querySelector('#login-email-error'), null, 'autofocus blur does not say 请输入邮箱')
    await act(async () => { setValue(email, 'not-yet') })
    assert.equal(document.querySelector('#login-email-error'), null, 'typing alone does not show the error')
    await act(async () => { window.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); email.focus(); email.blur() })
    const empty = document.querySelector('#login-email-error')
    assert.equal(empty?.textContent, '邮箱格式不正确')
    assert.equal(email.nextElementSibling, empty)
    assert.equal(email.getAttribute('aria-invalid'), 'true')
    assert.doesNotMatch(document.querySelector('#login-msg')?.textContent ?? '', /请输入邮箱/)
    await act(async () => { setValue(email, 'not-an-email') })
    assert.equal(document.querySelector('#login-email-error')?.textContent, '邮箱格式不正确')
    assert.equal(calls.some(url => url.includes('email/start')), false, 'input does not wait for send')
    await act(async () => { button('发送登录邮件')!.click() })
    await flush()
    assert.equal(calls.some(url => url.includes('email/start')), false)
    assert.equal(document.querySelector('#login-email-error')?.textContent, '邮箱格式不正确')
    await act(async () => { setValue(email, '') })
    assert.equal(document.querySelector('#login-email-error')?.textContent, '请输入邮箱')
    await act(async () => { button('发送登录邮件')!.click() })
    await flush()
    assert.equal(document.querySelector('#login-email-error')?.textContent, '请输入邮箱')
    assert.equal(calls.some(url => url.includes('email/start')), false, 'an empty submit does not send')
    await act(async () => { setValue(email, EMAIL) })
    assert.equal(document.querySelector('#login-email-error'), null)
    assert.deepEqual(seen, [])
    await page.unmount()
  })

  test('submitting an empty email shows 请输入邮箱 and does not send', async () => {
    const page = await mount()
    assert.equal(document.querySelector('#login-email-error'), null)
    await act(async () => { button('发送登录邮件')!.click() })
    await flush()
    assert.equal(document.querySelector('#login-email-error')?.textContent, '请输入邮箱')
    assert.equal(calls.some(url => url.includes('email/start')), false)
    await page.unmount()
  })

  test('the six-digit code shows 登录中… and then fires login_fail, login_success and 注册', async () => {
    const page = await reachCode()
    const code = document.querySelector<HTMLInputElement>('#login-code')!
    await act(async () => { setValue(code, '12345') })
    assert.equal(button('登录')?.textContent?.includes('登录中'), false)
    assert.equal(holdVerify, null)
    await act(async () => { setValue(code, '123456') })
    assert.ok(holdVerify)
    assert.match(button('登录中…')?.textContent ?? '', /登录中…/)
    assert.equal(button('登录中…')?.disabled, true)
    assert.deepEqual(seen, [])
    const wrong = { status: 400, body: { error: POISON, reason: 'code_wrong' } }
    await act(async () => { holdVerify!(wrong) })
    await flush()
    assert.deepEqual(seen, [{ name: 'login_fail', data: { method: 'code', reason: 'code_wrong', is_admin: false } }])
    assert.equal(button('登录')?.textContent?.includes('登录中'), false)

    seen.length = 0
    await act(async () => { setValue(document.querySelector<HTMLInputElement>('#login-code')!, '123456') })
    assert.match(button('登录中…')?.textContent ?? '', /登录中…/)
    await act(async () => { holdVerify!({ status: 400, body: { error: POISON, reason: 'code_expired' } }) })
    await flush()
    assert.deepEqual(seen, [{ name: 'login_fail', data: { method: 'code', reason: 'code_expired', is_admin: false } }])

    seen.length = 0
    await act(async () => { setValue(document.querySelector<HTMLInputElement>('#login-code')!, '123456') })
    assert.match(button('登录中…')?.textContent ?? '', /登录中…/)
    await act(async () => { holdVerify!({ status: 200, body: { ok: true, created: true, isAdmin: true, email: EMAIL } }) })
    await flush()
    assert.deepEqual(seen, [
      { name: 'login_success', data: { method: 'code', is_new_user: true, is_admin: true } },
      { name: '注册', data: { is_admin: true } },
    ])
    assertNoIdentity(seen)

    seen.length = 0
    await act(async () => { setValue(document.querySelector<HTMLInputElement>('#login-code')!, '654321') })
    await act(async () => { holdVerify!({ status: 200, body: { ok: true, created: false, isAdmin: false, email: EMAIL } }) })
    await flush()
    assert.deepEqual(seen, [
      { name: 'login_success', data: { method: 'code', is_new_user: false, is_admin: false } },
    ])
    assertNoIdentity(seen)
    await page.unmount()
  })

  test('a failed send fires login_fail send_failed and leaves the address out', async () => {
    const page = await mount()
    startReply = { status: 502, body: { error: POISON, reason: 'send_failed' } }
    const email = document.querySelector<HTMLInputElement>('#login-email')!
    await act(async () => { setValue(email, EMAIL) })
    await act(async () => { button('发送登录邮件')!.click() })
    await flush()
    assert.deepEqual(seen, [{ name: 'login_fail', data: { method: 'code', reason: 'send_failed', is_admin: false } }])
    assertNoIdentity(seen)
    assert.match(document.querySelector('#login-msg')?.textContent ?? '', /10001/, 'the page can show the server text')
    await page.unmount()
  })

  test('a magic link fires login_success with method link and does not invent login_fail', async () => {
    history.replaceState(null, '', `/login#token=${'a'.repeat(43)}`)
    seen.length = 0
    calls.length = 0
    linkReply = { status: 200, body: { ok: true, created: false, isAdmin: false, email: EMAIL } }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => { root.render(createElement(LoginPage)) })
    await flush()
    const confirm = button('确认登录')
    assert.ok(confirm)
    assert.equal(button('登录中…'), undefined)
    await act(async () => { confirm.click() })
    await flush()
    assert.deepEqual(seen, [
      { name: 'login_success', data: { method: 'link', is_new_user: false, is_admin: false } },
    ])
    assertNoIdentity(seen)
    await act(async () => { root.unmount() })
    host.remove()
    history.replaceState(null, '', '/login')
  })
})

after(async () => {
  setUsageAdmin(false, true)
  await vite.close()
  await win.happyDOM.abort()
})
