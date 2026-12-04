// Subscription mail (#1035): the account's own two switches, and the unsubscribe link in each mail.
// The site Worker is the authority (gateway/worker/mail-route.js); this only reads and shapes.

export const MAIL_KINDS = ['weekly', 'release'] as const
export type MailKind = typeof MAIL_KINDS[number]
export type MailState = { weekly: boolean; release: boolean; available: boolean }

export const MAIL_LABEL: Record<MailKind, { title: string; off: string; on: string }> = {
  weekly: {
    title: '每周一封夹夹周报',
    off: '周报发布后，把这一周新增和更新的答案发到你的登录邮箱：标题、一句结论和链接。',
    on: '已开启。每周一封，每封邮件底部都能一键退订。',
  },
  release: {
    title: '新版本公告',
    off: '每次发新版本，把更新公告发到你的登录邮箱，内容和「更新公告」页一样。',
    on: '已开启。每发一版一封，每封邮件底部都能一键退订。',
  },
}

export function mailState(raw: unknown): MailState | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  return typeof r.weekly === 'boolean' && typeof r.release === 'boolean' && typeof r.available === 'boolean'
    ? { weekly: r.weekly, release: r.release, available: r.available } : null
}

/** A switch shows while sending is on, and also while it is off for someone who already turned it on, so they can still turn it off. */
export const shownKinds = (s: MailState | null): MailKind[] => s ? MAIL_KINDS.filter(k => s.available || s[k]) : []

/** `/unsubscribe#u=<account id>&k=<kind>&t=<token>`: in the fragment, so it never reaches a server log. */
export function unsubscribeParams(hash: string): { u: string; k: MailKind; t: string } | null {
  const p = new URLSearchParams(hash.replace(/^#/, ''))
  const u = p.get('u') ?? '', k = p.get('k') ?? '', t = p.get('t') ?? ''
  return /^[\w-]{1,64}$/.test(u) && (MAIL_KINDS as readonly string[]).includes(k) && /^[a-f0-9]{64}$/.test(t) ? { u, k: k as MailKind, t } : null
}
