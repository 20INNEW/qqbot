/**
 * Shared HTML shell for 夹夹 mail (#304, #1649). Tables and inline styles carry the light layout;
 * the <style> block only adds dark mode and phone width where a client supports it. The only remote
 * resource is the mascot image, passed in by the caller. Text this module interpolates is escaped.
 * The HTML slots (`heroHtml`, `bodyHtml`, `footerHtml`, `preheader`, button label) are inserted as
 * the caller built them. `extraCss` is appended only for mail that needs classes the verification
 * mail does not use, so that mail's rendered bytes stay put (test/fixtures/login-mail).
 */
export const mailColors = {
  page: '#fbf7ef', card: '#ffffff', border: '#e6decf', head: '#e3f0fb', ink: '#252d6e', muted: '#62678f',
  cream: '#f6e9d4', dot: '#fe6544', badge: '#ffede6', badgeInk: '#a8361a',
};

const DARK_CSS = `
  @media (prefers-color-scheme: dark) {
    .jj-bg { background:#15161c !important; }
    .jj-card { background:#1d1f28 !important; border-color:#2e3040 !important; }
    .jj-head { background:#22324a !important; }
    .jj-ink { color:#f1eadc !important; }
    .jj-muted { color:#a9acc4 !important; }
    .jj-btn { background:#89c3f2 !important; }
    .jj-btn-text { color:#15161c !important; }
    .jj-codebox { background:#2a2c38 !important; border-color:#343747 !important; }
    .jj-rule { background:#2e3040 !important; }
    .jj-badge { background:#3a2420 !important; color:#ff9a80 !important; }
  }
  @media (max-width: 520px) {
    .jj-shell { padding:20px 10px !important; }
    .jj-pad { padding-left:24px !important; padding-right:24px !important; }
    .jj-code { font-size:30px !important; letter-spacing:6px !important; padding-left:6px !important; }
  }`;

/** Dark rules for classes only subscription mail uses. Not part of the verification mail. */
export const SUBSCRIPTION_MAIL_CSS = `
  @media (prefers-color-scheme: dark) {
    .jj-item { background:#2a2c38 !important; border-color:#343747 !important; }
    .jj-link { color:#89c3f2 !important; }
  }`;

export const MAIL_SANS = `-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Microsoft YaHei', 'Segoe UI', sans-serif`;
export const MAIL_HEADING = `'ZCOOL KuaiLe', ${MAIL_SANS}`;
export const MAIL_MONO = `'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, 'Courier New', monospace`;

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ESCAPES[c]);
export const safeUrl = (url?: string) => {
  try { return url && /^https?:$/.test(new URL(url).protocol) ? url : undefined; } catch { return undefined; }
};

export const mailRule = `<div class="jj-rule" style="height:1px;line-height:1px;font-size:0;background:${mailColors.border};">&nbsp;</div>`;

/** Does not escape: the caller passes text that is already safe, or HTML it built itself. */
export const mailParagraph = (text: string, style = '') =>
  `<p class="jj-muted" style="margin:0;font-family:${MAIL_SANS};font-size:15px;line-height:24px;color:${mailColors.muted};${style}">${text}</p>`;

export function mailHeading(text: string): string {
  return `<h1 class="jj-ink" style="margin:0 0 10px;font-family:${MAIL_HEADING};font-size:22px;line-height:30px;font-weight:700;color:${mailColors.ink};">${escapeHtml(text)}</h1>`;
}

/** `label` is HTML the caller built (the login button's arrow is an entity). The href is escaped here. */
export function mailButton(link: string, label: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr><td align="center" class="jj-btn" style="background:${mailColors.ink};border-radius:16px;">
              <a href="${escapeHtml(link)}" target="_blank" rel="noopener" class="jj-btn-text" style="display:block;padding:16px 24px;font-family:${MAIL_SANS};font-size:16px;line-height:20px;font-weight:700;color:${mailColors.page};text-decoration:none;border-radius:16px;">${label}</a>
            </td></tr>
          </table>`;
}

/** Mascot when the caller has a site image, else the text wordmark with its dot. */
export function mailHero(mascot: string | undefined, staging: boolean, headline: string, subtitle: string): string {
  const badge = staging
    ? `<div style="margin:0 0 14px;"><span class="jj-badge" style="display:inline-block;padding:4px 12px;border-radius:999px;background:${mailColors.badge};color:${mailColors.badgeInk};font-family:${MAIL_SANS};font-size:12px;line-height:16px;font-weight:700;">测试环境</span></div>`
    : '';
  const mark = mascot
    ? `<img src="${escapeHtml(mascot)}" width="112" height="112" alt="夹夹" style="display:block;margin:0 auto;width:112px;height:112px;border:0;outline:none;text-decoration:none;font-family:${MAIL_HEADING};font-size:28px;line-height:112px;color:${mailColors.ink};">`
    : `<div class="jj-ink" style="font-family:${MAIL_HEADING};font-size:34px;line-height:40px;font-weight:700;color:${mailColors.ink};">夹夹<span style="display:inline-block;width:10px;height:10px;margin-left:5px;border-radius:50%;background:${mailColors.dot};vertical-align:top;margin-top:4px;"></span></div>`;
  return `<tr><td align="center" class="jj-head jj-pad" style="background:${mailColors.head};padding:32px 40px 28px;border-radius:26px 26px 0 0;text-align:center;">
          ${badge}${mark}
          <div class="jj-ink" style="margin-top:16px;font-family:${MAIL_HEADING};font-size:24px;line-height:32px;font-weight:700;color:${mailColors.ink};">${escapeHtml(headline)}</div>
          ${mailParagraph(subtitle, 'margin-top:6px;font-size:14px;line-height:22px;')}
        </td></tr>`;
}

export interface MailDocument {
  /** Raw document title. Escaped here. */
  title: string;
  /** Already escaped. Inserted as-is so a second pass would break entities. */
  preheader: string;
  heroHtml: string;
  bodyHtml: string;
  footerHtml: string;
  /** Appended to the shared dark-mode stylesheet. Empty for the verification mail. */
  extraCss?: string;
}

export function renderMailDocument({ title, preheader, heroHtml, bodyHtml, footerHtml, extraCss = '' }: MailDocument): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="x-apple-disable-message-reformatting">
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>${escapeHtml(title)}</title>
  <style>
  body { margin:0; padding:0; -webkit-text-size-adjust:100%; }${DARK_CSS}${extraCss}
  </style>
</head>
<body class="jj-bg" style="margin:0;padding:0;background:${mailColors.page};">
  <div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${preheader}${'&zwnj;&nbsp;'.repeat(40)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="jj-bg" style="background:${mailColors.page};">
    <tr><td align="center" class="jj-shell" style="padding:40px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="jj-card" style="max-width:480px;background:${mailColors.card};border:1.5px solid ${mailColors.border};border-radius:28px;border-collapse:separate;overflow:hidden;">
        ${heroHtml}
        <tr><td class="jj-pad" style="padding:36px 40px 32px;">
          ${bodyHtml}
        </td></tr>
        <tr><td class="jj-pad" style="padding:0 40px 32px;">
          ${footerHtml}
        </td></tr>
      </table>
      ${mailParagraph('这封邮件由夹夹自动发送，请不要直接回复。', 'margin-top:20px;font-size:12px;line-height:18px;text-align:center;')}
    </td></tr>
  </table>
</body>
</html>
`;
}
