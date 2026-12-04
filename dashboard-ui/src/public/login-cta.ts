// 「去登录」clicks (#524, #569). Report first, then move. The event fields stay source and is_admin;
// the return path is not one of them.
import { LOGIN_CTA_SOURCES, loginCtaClickEvent, report, type LoginCtaSource } from './analytics.ts'
import { usageAdmin } from './is-admin.ts'
import { navigate } from './router.ts'

export type LoginCtaClick = {
  button: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  /** The <a target> attribute. A new tab is left to the browser. */
  target: string
  defaultPrevented: boolean
  preventDefault(): void
}

type LoginCtaEvent = {
  button: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  /** A prepared click carries the attribute here. A DOM event's target is the element, not a string. */
  target?: unknown
  currentTarget?: { target?: string } | null
  defaultPrevented: boolean
  preventDefault(): void
  nativeEvent?: object
}

/** A primary button click that would replace this page. Modified clicks and new tabs are not. */
export function isPlainLoginClick(click: Pick<LoginCtaClick, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'target'>): boolean {
  return click.button === 0 && !click.metaKey && !click.ctrlKey && !click.shiftKey && !click.altKey && (click.target === '' || click.target === '_self')
}

/** The fields `followLoginCta` reads off an anchor click. A missing currentTarget is a plain click,
 * not a throw: reading it used to happen before `report`, and the click then opened /login with no event. */
export function loginCtaFromClick(event: LoginCtaEvent): LoginCtaClick {
  const attr = event.currentTarget && typeof event.currentTarget.target === 'string' ? event.currentTarget.target : ''
  const prepared = typeof event.target === 'string' ? event.target : ''
  return {
    button: event.button,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    target: event.currentTarget ? attr : prepared,
    defaultPrevented: event.defaultPrevented,
    preventDefault: () => event.preventDefault(),
  }
}

const handled = new WeakSet<object>()

function nativeOf(event: { nativeEvent?: object }): object | null {
  const native = event.nativeEvent
  return native && typeof native === 'object' ? native : null
}

/** `login_cta_click`, then a same-site login navigation.
 * `report` runs to completion before the click is read and before the address changes: staging's
 * UMAMI_DEBUG prints in that call, and `umami.track` is started before `navigate`. A throw while
 * reading `currentTarget` cannot drop the event. A plain click does not also follow the href, so
 * the document bubble listener cannot open `/login` first.
 * `via` is `capture` only for the document listener. If the native event cannot be read, that
 * listener is the only report; the anchor onClick must not send a second one. */
export function followLoginCta(source: LoginCtaSource, href: string, event: LoginCtaEvent, isAdmin: unknown = usageAdmin(), via: 'capture' | 'anchor' = 'anchor'): void {
  let key: object | null = null
  let nativeFailed = false
  try { key = nativeOf(event) } catch { nativeFailed = true; key = null }
  // The capture listener and the anchor's onClick share one native click. Count it once.
  if (key) {
    if (handled.has(key)) return
    handled.add(key)
  } else if (nativeFailed && via !== 'capture') {
    return
  }
  report(loginCtaClickEvent(source, isAdmin))
  let click: LoginCtaClick | null = null
  try { click = loginCtaFromClick(event) } catch { click = null }
  if (!click || !isPlainLoginClick(click) || click.defaultPrevented) return
  click.preventDefault()
  // Same turn as the report. A deferred view transition would let the click finish, and a full
  // load of /login could drop umami's fetch before it left the browser.
  navigate(href)
}

function isLoginSource(value: string | null): value is LoginCtaSource {
  return value !== null && (LOGIN_CTA_SOURCES as readonly string[]).includes(value)
}

function loginAnchor(event: MouseEvent): Element | null {
  const raw = event.target
  const el = raw instanceof Element ? raw : raw instanceof Node ? raw.parentElement : null
  const found = el?.closest?.('a[data-login-cta]') ?? null
  return found && found.tagName === 'A' ? found : null
}

/** Document capture listener. It runs before the bubble listener that opens public pages, and
 * before the anchor's React onClick. `data-login-cta` is one of LOGIN_CTA_SOURCES; the href is
 * not an event field. */
export function interceptLoginCta(event: MouseEvent): void {
  const anchor = loginAnchor(event)
  if (!anchor) return
  const source = anchor.getAttribute('data-login-cta')
  if (!isLoginSource(source)) return
  const href = anchor.getAttribute('href')
  if (!href) return
  followLoginCta(source, href, {
    button: event.button,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    currentTarget: { target: anchor.getAttribute('target') ?? '' },
    defaultPrevented: event.defaultPrevented,
    preventDefault: () => event.preventDefault(),
    nativeEvent: event,
  }, usageAdmin(), 'capture')
}
