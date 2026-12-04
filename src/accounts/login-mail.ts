import {
  escapeHtml, mailButton, mailColors, mailHeading, mailHero, mailParagraph, mailRule, MAIL_HEADING, MAIL_MONO, MAIL_SANS, renderMailDocument, safeUrl,
} from './mail-layout.js';

/**
 * The login mail as HTML (#304), sent next to the unchanged plain text. The shell lives in mail-layout.ts;
 * this file only fills the verification-code slots. The rendered document is locked by
 * test/fixtures/login-mail (#1649): do not restyle it here.
 */
export interface LoginMailContent { code: string; link?: string; staging?: boolean; mascot?: string }

/** Published at the site root next to og.png; Filo where the artwork is present, else a neutral tile. */
export const MAIL_MASCOT = 'mail-mascot.png';

export { escapeHtml };

const C = mailColors;

function codeBox(code: string) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr><td align="center" class="jj-codebox" style="background:${C.cream};border:1.5px dashed #d9c7a6;border-radius:18px;padding:22px 12px;">
              <span class="jj-code jj-ink" style="font-family:${MAIL_MONO};font-size:36px;line-height:44px;font-weight:700;letter-spacing:8px;padding-left:8px;color:${C.ink};-webkit-user-select:all;user-select:all;">${escapeHtml(code)}</span>
            </td></tr>
          </table>`;
}

function divider(label: string) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 18px;">
            <tr>
              <td width="50%" valign="middle">${mailRule}</td>
              <td valign="middle" nowrap class="jj-muted" style="padding:0 14px;font-family:${MAIL_SANS};font-size:13px;line-height:18px;color:${C.muted};white-space:nowrap;">${label}</td>
              <td width="50%" valign="middle">${mailRule}</td>
            </tr>
          </table>`;
}

export function loginMailHtml({ code, link, staging = false, mascot }: LoginMailContent): string {
  const href = safeUrl(link);
  const title = href ? '只差一步就能登录啦' : '这是你的登录验证码';
  const lead = href
    ? '点击下面的按钮完成登录。链接 10 分钟内有效，只能使用一次。'
    : '在登录页输入下面的验证码，10 分钟内有效，只能使用一次。';
  const main = href
    ? `${mailButton(href, '登录夹夹&nbsp;&rarr;')}
          ${divider('或者输入验证码')}
          ${codeBox(code)}
          ${mailParagraph('如果链接打不开，或者是在手机邮箱 App 里打开的，回到登录页输入验证码就好。', 'margin-top:16px;font-size:13px;line-height:21px;')}`
    : codeBox(code);
  const preheader = `${staging ? '[测试] ' : ''}验证码 ${escapeHtml(code)}，10 分钟内有效。欢迎来到夹夹！`;
  const bodyHtml = `${mailHeading(title)}
          ${mailParagraph(lead, 'margin-bottom:28px;')}
          ${main}`;
  const footerHtml = `${mailRule}
          ${mailParagraph('登录后就能在网页上问夹夹，还可以绑定 QQ，让网页和 QQ 的对话互通。期待和你聊天！', 'margin-top:20px;font-size:14px;line-height:22px;')}
          <p class="jj-ink" style="margin:8px 0 0;font-family:${MAIL_HEADING};font-size:15px;line-height:22px;font-weight:700;color:${C.ink};">—— 夹夹</p>
          ${mailParagraph('如果不是你本人操作，请忽略本邮件，你的账号不会有任何变化。', 'margin-top:20px;font-size:12px;line-height:20px;')}`;

  return renderMailDocument({
    title: `${staging ? '[测试] ' : ''}夹夹登录验证码`,
    preheader,
    heroHtml: mailHero(safeUrl(mascot), staging, '嗨，欢迎来到夹夹！', '群友的面经、问答和日报，夹夹都帮你整理好了。'),
    bodyHtml,
    footerHtml,
  });
}
