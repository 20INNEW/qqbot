import { maskEmail, normalizeEmail, type LoginService } from './login.js';
import type { BindingService } from './binding.js';
import { resolveViewer, type InGroup } from './viewer.js';

/**
 * The web account endpoints (#212, #213, #225) as one runtime-independent function (#324): the origin's
 * dashboard server and the Worker (once accounts live in D1) both call it, so their answers are the
 * same by construction. Callers do the transport: cookies in, JSON and headers out, CSRF judged by
 * their own request. Nothing here may import Node-only modules: the Worker bundles this file.
 */
export const USER_COOKIE = 'qb_user';
export const SESSION_MAX_AGE = 30 * 24 * 3600;
export const AUTH_PATHS: ReadonlySet<string> = new Set(['/api/auth/email/start', '/api/auth/email/verify', '/api/auth/email/link', '/api/auth/me', '/api/auth/logout', '/api/auth/logout-all', '/api/auth/qq', '/api/auth/qq/bind', '/api/auth/qq/unbind', '/api/auth/qq/history']);
const GETS = new Set(['/api/auth/me', '/api/auth/qq', '/api/auth/qq/history']);

export interface AuthRequest {
  method: string;
  pathname: string;
  /** The user cookie's value, if any. */
  token: string | undefined;
  ip: string;
  /** Mark the cookie Secure (every request through the gateway, or plain https). */
  secure: boolean;
  /** The caller's same-origin check for this request; only POSTs need it. */
  csrfOk: boolean;
  body(): Promise<unknown>;
}
export interface AuthDeps {
  /** undefined: accounts are configured but login is unavailable (no mail provider, no secret). */
  login: LoginService | undefined | null;
  /** The binding service; undefined without an account secret. */
  binder: BindingService | undefined;
  inGroup: InGroup;
  /** Re-check a bound member's group membership in the background (#213); where QQ is reachable. */
  refresh?(userId: string): void;
  /** Comma-separated emails. Empty or omitted: nobody is an admin (#454, until #452). */
  adminEmails?: string;
  /** Which account-page features this deployment answers (#1317); sent with a signed-in /api/auth/me so pages skip requests for the ones that are off. Omitted where unknown (the origin). */
  features?: AccountFeatures;
}
export interface AccountFeatures { profile: boolean; mcpKeys: boolean; mcpClients: boolean }

/** #454: until an admin role exists (#452), 问夹夹 events use this allowlist. No list means nobody. */
export function isAdminEmail(email: string, allowlist: string | undefined): boolean {
  const mine = normalizeEmail(email);
  if (!mine || typeof allowlist !== 'string' || !allowlist.trim()) return false;
  return allowlist.split(/[,;\s]+/).some(part => normalizeEmail(part) === mine);
}
export interface AuthReply { status: number; body: unknown; headers?: Record<string, string> }

export const userCookie = (token: string, secure: boolean, maxAge: number) =>
  `${USER_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
const json = (status: number, body: unknown, headers?: Record<string, string>): AuthReply => ({ status, body, ...(headers ? { headers } : {}) });

/** One of AUTH_PATHS, with accounts enabled (the caller answers 404 otherwise). */
export async function authApi(req: AuthRequest, deps: AuthDeps): Promise<AuthReply> {
  const { pathname } = req, isGet = GETS.has(pathname);
  if (req.method !== (isGet ? 'GET' : 'POST')) return json(405, { error: 'method not allowed' });
  if (!isGet && !req.csrfOk) return json(403, { error: '请求来源不合法' });
  const login = deps.login;

  if (pathname === '/api/auth/me') {
    const s = await login?.session(req.token);
    // A missing session is the ordinary guest. 200, not 401: every page asks, and the browser
    // logs each 401 as a failed request.
    if (!s) return json(200, { loggedIn: false });
    deps.refresh?.(s.userId);
    return json(200, { loggedIn: true, id: s.userId, tier: (await resolveViewer(s, login!.store, deps.inGroup)).tier, email: maskEmail(s.email), isAdmin: isAdminEmail(s.email, deps.adminEmails), ...(deps.features ? { features: deps.features } : {}) });
  }
  if (pathname.startsWith('/api/auth/qq')) {
    const s = await login?.session(req.token), binder = s ? deps.binder : undefined;
    if (!s || !binder) return json(401, { error: '未登录' });
    if (pathname === '/api/auth/qq') {
      const b = await binder.binding(s.userId);
      // Never the QQ id itself: only whether a binding exists, whether it currently counts and when that was last checked.
      const m = b && await binder.membership(b.qqId);
      return json(200, b ? { bound: true, boundAt: b.boundAt, inGroup: m?.inGroup === true, checkedAt: m?.checkedAt ?? null } : { bound: false, pending: await binder.awaitingConfirm(s.userId) });
    }
    // #225: the account's own binding events; they hold no QQ id at all.
    if (pathname === '/api/auth/qq/history') return json(200, { items: await binder.history(s.userId) });
    if (pathname === '/api/auth/qq/bind') {
      const r = await binder.start(s.userId);
      return r.status === 'ok' ? json(200, { code: r.code, expiresAt: r.expiresAt }) : json(409, { error: '已经绑定了 QQ，请先解除绑定' });
    }
    return await binder.unbind(s.userId) ? json(200, { ok: true }) : json(404, { error: '没有绑定' });
  }
  if (pathname === '/api/auth/logout') {
    await login?.logout(req.token);
    return json(200, { ok: true }, { 'Set-Cookie': userCookie('', req.secure, 0) });
  }
  if (pathname === '/api/auth/logout-all') {
    const s = await login?.session(req.token);
    if (!s) return json(401, { error: '未登录' });
    await login!.logoutAll(s.userId);
    return json(200, { ok: true }, { 'Set-Cookie': userCookie('', req.secure, 0) });
  }
  if (!login) return json(503, { error: '邮箱登录暂不可用' });
  const body = await req.body().catch(() => null) as any;
  if (!body) return json(400, { error: '请求格式不正确' });

  if (pathname === '/api/auth/email/start') {
    const r = await login.start(body.email, req.ip);
    // The same answer whether or not an account exists for this email.
    if (r.status === 'sent') return json(200, { ok: true });
    if (r.status === 'invalid_email') return json(400, { error: '邮箱格式不正确' });
    if (r.status === 'limited') return json(429, { error: '请求过于频繁，请稍后再试' }, { 'Retry-After': String(r.retryAfterSec) });
    if (r.status === 'unavailable') return json(503, { error: '邮箱登录暂不可用' });
    // `reason` is the analytics code only (#477). The message stays the same, and neither field names the address.
    return json(502, { error: '验证码发送失败，请稍后再试', reason: 'send_failed' });
  }
  const link = pathname === '/api/auth/email/link';
  const r = link ? await login.verifyLink(body.token) : await login.verify(body.email, body.code);
  if (r.status !== 'ok') return json(400, { error: link ? '登录链接无效或已过期，请重新获取' : '验证码错误或已过期', ...(r.reason ? { reason: r.reason } : {}) });
  deps.refresh?.(r.userId);
  const session = await login.session(r.token);
  return json(200, { ok: true, created: r.created, isAdmin: session ? isAdminEmail(session.email, deps.adminEmails) : false }, { 'Set-Cookie': userCookie(r.token, req.secure, SESSION_MAX_AGE) });
}
