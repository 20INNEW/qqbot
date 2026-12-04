import { loginMailHtml, MAIL_MASCOT } from './login-mail.js';

/**
 * The login-code mail (#212, #260, #304) without any configuration lookups, so the origin and the
 * Worker (#324) build the same message. `site` is the public site's base URL, when there is one.
 */
export function buildLoginCodeMessage(to: string, code: string, link: string | undefined, opts: { staging: boolean; site?: string }) {
  const mascot = opts.site ? new URL(MAIL_MASCOT, opts.site).href : undefined;
  // #260: link first, code as the fallback (in-app mail browsers keep the session to themselves).
  const body = link
    ? `点击下面的链接登录（10 分钟内有效，只能使用一次）：\n${link}\n\n如果链接打不开，或者是在手机邮箱 App 里打开的，也可以在登录页输入验证码：${code}`
    : `你的登录验证码是 ${code}，10 分钟内有效，只能使用一次。`;
  return {
    to,
    subject: `${opts.staging ? '[测试] ' : ''}夹夹登录验证码：${code}`, // #283: staging mail is marked
    text: `${body}\n\n如果不是你本人操作，请忽略本邮件，你的账号不会有任何变化。`,
    html: loginMailHtml({ code, link, staging: opts.staging, mascot }), // #304: styled, with a welcome; the text stays as the fallback
  };
}

/** #260, #342: `<site>login#token=…` (the fragment never reaches a server or its logs); none without a site. */
export function buildLoginLink(token: string, site: string | undefined): string | undefined {
  if (!site) return undefined;
  const url = new URL('login', site); url.hash = new URLSearchParams({ token }).toString();
  return url.href;
}
