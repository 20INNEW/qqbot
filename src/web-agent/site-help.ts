import { parseBindMessage } from '../accounts/bind-code.js';
import { SITE_DAILY_LIMIT, renderSiteHelp } from '../site-knowledge.js';

/** #1460: 站点帮助的内容在 src/site-knowledge.ts（网页和 QQ 共用一份）；这里只放网页的绑定固定回答。 */
export { SITE_DAILY_LIMIT };
export const SITE_HELP = renderSiteHelp();

const LOGIN_STEPS = '先在 /login 用邮箱登录，再打开 /account/bind：';
const BIND_STEPS = [
  '1. 页面会生成一个 8 位绑定码，10 分钟内有效、只能用一次。',
  '2. 把绑定码**私聊发给 QQ 上的夹夹**（在群里点夹夹的头像，就能发起临时会话），不是发在这里。',
  '3. 夹夹回复后，要在 5 分钟内在 QQ 里回「确认」，超时了就回网页重新获取绑定码；确认后网页会自动显示绑定成功。',
].join('\n');
const BIND_TAIL = '绑定要求你还在群里，是可选的；不绑定也能在网页上问夹夹。绑定码别发给别人。遇到问题可以点页面底部的「遇到问题？报告给夹夹」。';

/** Words that mean "how do I bind QQ". Short messages only: a long essay that mentions 绑定 goes to the model. */
const BIND_INTENT = /绑\s*定?\s*(?:qq|扣扣)|(?:qq|扣扣).{0,6}绑|绑定码|^\s*(?:(?:怎么|如何|怎样|咋)(?:才能)?)?绑定\s*[?？。.!！]*$/i;

export interface SiteHelpViewer { bound: boolean }

/**
 * #1460: 绑定码样式的消息，或「绑定qq」「怎么绑定」这类短问，直接给固定步骤，不进模型、不扣次数、不存对话。
 * 只做识别，不调用任何绑定接口；回答里不会带用户发来的任何文字，所以绑定码不会被回显。
 */
export function bindGuidance(message: string, viewer: SiteHelpViewer & { signedIn: boolean }): string | undefined {
  const text = message.trim();
  const code = parseBindMessage(text)?.kind === 'bind';
  if (!code && ([...text].length > 40 || !BIND_INTENT.test(text))) return;
  if (viewer.bound) return '你的账号已经绑定了 QQ，不需要再绑定。要换绑，先到 /account 解除绑定，再回 /account/bind 重新获取绑定码。';
  const head = code ? '这看起来是 QQ 绑定码。绑定码不要发在网页问夹夹里（这里不会处理它，也不会保存它），要私聊发给 QQ 上的夹夹。' : '绑定 QQ 的步骤：';
  return [head, viewer.signedIn ? '打开 /account/bind：' : LOGIN_STEPS, BIND_STEPS, '', BIND_TAIL].join('\n');
}
