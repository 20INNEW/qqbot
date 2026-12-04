import type { AccountDb } from './account-db.js';
import { publicRisk } from '../dashboard/public-sanitizer.js';

/**
 * Opt-in attribution (#734). A bound member may show a name of their choosing (and one link) instead
 * of their pseudonym. Off by default; turning it off takes effect on the next public response. The
 * stored records keep the pseudonym, so the setting only changes how responses are built
 * (src/dashboard/attributions.ts).
 */
export const NAME_MIN = 2, NAME_MAX = 20, LINK_MAX = 200;
export interface Attribution { enabled: boolean; name: string; link: string | null; updatedAt: string }

const NAME_CHARS = /^[\p{L}\p{N}_.\- ]+$/u;
// Names that would read as someone else: the site, admins, or the default pseudonyms.
const RESERVED = /夹夹|管理员|官方|奶龙|群友\s*\d|^(?:admin|bot|jiajia)$/i;
const LONG_DIGITS = /\d{5,}/;

export const nameKey = (name: string) => name.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

/** Why a display name may not be saved, or undefined when it may. */
export function nameError(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return '请填写显示名';
  const name = raw.trim();
  const length = [...name].length;
  if (length < NAME_MIN || length > NAME_MAX) return `显示名需要 ${NAME_MIN}–${NAME_MAX} 个字`;
  if (!NAME_CHARS.test(name) || /\s{2,}/.test(name)) return '显示名只能包含文字、数字、空格和 _ . -';
  // QQ ids and phone numbers are long digit runs, even when split by spaces or separators.
  if (LONG_DIGITS.test(name.replace(/[\s_.\-]/g, ''))) return '显示名不能包含 QQ 号、手机号这类长数字';
  if (RESERVED.test(name)) return '这个显示名不能用';
  if (publicRisk(name)) return '显示名不能包含联系方式或隐私信息';
  return undefined;
}

/** Why a link may not be saved, or undefined. Only https, no credentials, no contact details. */
export function linkError(raw: unknown): string | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  if (typeof raw !== 'string' || raw.trim().length > LINK_MAX) return `链接不能超过 ${LINK_MAX} 个字符`;
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return '链接格式不对'; }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) return '只能填 https 开头的链接';
  const text = decodeURIComponent(url.href);
  if (text.includes('@') || LONG_DIGITS.test(text)) return '链接里不能有邮箱或 QQ 号、手机号这类长数字';
  return undefined;
}

export async function readAttribution(store: AccountDb, userId: string): Promise<Attribution | null> {
  const row = await store.sql.prepare('SELECT attribution_name, attribution_link, attribution_enabled, updated_at FROM contributor_profiles WHERE account_id=?').bind(userId)
    .first<{ attribution_name: string | null; attribution_link: string | null; attribution_enabled: number; updated_at: string }>();
  return row && row.attribution_name !== null
    ? { enabled: row.attribution_enabled === 1, name: row.attribution_name, link: row.attribution_link, updatedAt: row.updated_at }
    : null;
}

export type SaveResult = { status: 200; body: { ok: true; attribution: Attribution | null } } | { status: 400 | 409; body: { error: string } };

/** `{enabled: false}` turns it off and keeps the name for later; `{enabled: true, name, link?}` turns it on. */
export async function saveAttribution(store: AccountDb, userId: string, body: any, now = new Date().toISOString()): Promise<SaveResult> {
  if (!body || typeof body !== 'object' || typeof body.enabled !== 'boolean' || Object.keys(body).some(k => !['enabled', 'name', 'link'].includes(k))) return { status: 400, body: { error: '参数无效' } };
  if (!body.enabled) {
    // Clear attribution_name_key when disabled so another member can claim the name while keeping attribution_name for later.
    await store.sql.prepare('UPDATE contributor_profiles SET attribution_enabled=0, attribution_name_key=NULL, updated_at=? WHERE account_id=? AND attribution_name IS NOT NULL').bind(now, userId).run();
    return { status: 200, body: { ok: true, attribution: await readAttribution(store, userId) } };
  }
  const why = nameError(body.name) ?? linkError(body.link);
  if (why) return { status: 400, body: { error: why } };
  const name = (body.name as string).trim(), link = typeof body.link === 'string' && body.link.trim() ? body.link.trim() : null;
  try {
    await store.sql.prepare(`INSERT INTO contributor_profiles(account_id, attribution_name, attribution_name_key, attribution_link, attribution_enabled, updated_at) VALUES (?,?,?,?,1,?)
      ON CONFLICT(account_id) DO UPDATE SET attribution_name=excluded.attribution_name, attribution_name_key=excluded.attribution_name_key, attribution_link=excluded.attribution_link, attribution_enabled=1, updated_at=excluded.updated_at`)
      .bind(userId, name, nameKey(name), link, now).run();
  } catch (e: any) {
    // The unique attribution_name_key decides between two people asking for the same active name.
    if (/UNIQUE/i.test(String(e?.message))) return { status: 409, body: { error: '这个显示名已经有人在用了' } };
    throw e;
  }
  return { status: 200, body: { ok: true, attribution: await readAttribution(store, userId) } };
}

/** Everyone shown by name right now: enabled, with a QQ binding that is still live. The QQ id stays on the server. */
export async function activeAttributions(store: AccountDb): Promise<{ qqId: number; name: string; link: string | null }[]> {
  // CROSS JOIN keeps contributor_profiles outside: the few people who turned it on, through the partial index.
  const rows = await store.sql.prepare(`SELECT contributor_profiles.attribution_name AS name, contributor_profiles.attribution_link AS link, qq_bindings.qq_id FROM contributor_profiles
    CROSS JOIN qq_bindings ON qq_bindings.user_id = contributor_profiles.account_id AND qq_bindings.status = 'bound'
    WHERE contributor_profiles.attribution_enabled = 1 AND contributor_profiles.attribution_name IS NOT NULL`)
    .all<{ name: string; link: string | null; qq_id: number }>();
  return rows.map(r => ({ qqId: r.qq_id, name: r.name, link: r.link }));
}
