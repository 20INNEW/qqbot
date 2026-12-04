/**
 * #1333: a block, challenge or captcha page is not the article. Caching it for 30 days would tell the model the link
 * was already read and not to fetch again. Conservative: a short page that says so, or a known challenge title. Also Imperva (Incapsula), PerimeterX, DataDome and the WeChat「环境异常」page.
 * No Node imports: the group Worker bundles this file.
 */
const TITLE = /^\s*(just a moment\.{0,3}|attention required!?( \| cloudflare)?|access denied|please wait\.{0,3}|are you a robot\??|verify you are human|security check|403 forbidden|429 too many requests|error 1020|请稍候|请稍等|安全验证|人机验证|访问验证|验证码|访问被拒绝|访问受限|环境异常|当前环境异常|incapsula incident|pardon our interruption|press & hold to confirm you are a human)\s*$/i;
const BODY = /(checking your browser|enable javascript and cookies to continue|cf-chl|cf-browser-verification|challenge-platform|verify you are (a )?human|are you a robot|captcha|too many requests|access denied|request blocked|unusual traffic|403 forbidden|429 too many|performing security verification|ddos protection|请完成(安全)?验证|滑动验证|拖动滑块|人机验证|访问过于频繁|您的访问被拒绝|安全验证|检测到异常流量|环境异常|完成验证后即可继续访问|incapsula incident|_incapsula_resource|incap_ses|request unsuccessful\\. incapsula|px-captcha|perimeterx|press (&|and|&amp;) hold|captcha-delivery\\.com|datadome|dd_cookie_test|please enable js and disable any ad blocker)/i;
/** Real articles are long; challenge pages are a few lines. A long page that mentions a captcha is still an article. */
const SHORT = 1500;

export function isBlockedPage(page: { title: string; text: string }): boolean {
  if (TITLE.test(page.title.trim())) return true;
  const body = page.text.trim();
  return body.length < SHORT && BODY.test(`${page.title}\n${body}`);
}
