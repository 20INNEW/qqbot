/**
 * Published-interview shape (#540). No filesystem and no SQLite: the origin store and the Worker
 * both validate with this, so a public row is the same object on either side.
 */

export type Draft = { title: string; company: string; role: string; round: string; date: string; questions: string[]; reverseQuestions: string[]; experience: string[] };
export type PublicInterview = Draft & { id: string; publishedAt: string };

// Defense in depth, not a claim of complete anonymization. No generic company/work keyword ban.
export function sensitive(text: string): boolean {
  const normalized = text.normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '').replace(/\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/g, '[date]');
  return /[\w.+-]+\s*@\s*[\w.-]+\.[a-z]{2,}|(?:https?:\/\/|www\.)|\b(?:\d[\s-]*){7,}\b|(?:QQ|微信|邮箱|手机号|身份证|姓名|住址|学号|工号|密码|密钥|token|secret)\s*[:：=]|(?:\/Users\/|\/home\/)|-----BEGIN|\b(?:sk-|ghp_|github_pat_)[\w-]+/iu.test(normalized);
}

export function exactKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join('|') === [...keys].sort().join('|');
}

export function validDraft(value: unknown, source?: string): value is Draft {
  if (!exactKeys(value, ['title','company','role','round','date','questions','reverseQuestions','experience'])) return false;
  for (const key of ['title','company','role','round','date']) {
    const s = value[key];
    if (typeof s !== 'string' || s.length > 160 || (s && source !== undefined && !source.includes(s))) return false;
  }
  for (const key of ['questions','reverseQuestions','experience']) {
    const items = value[key];
    if (!Array.isArray(items) || items.length > 80 || items.some(s => typeof s !== 'string' || !s.trim() || s.length > 4000 || (source !== undefined && !source.includes(s)))) return false;
  }
  return (value.questions as string[]).length > 0 && JSON.stringify(value).length <= 20000 && !sensitive(JSON.stringify(value));
}

/**
 * A hidden row whose independent review was uncertain (and rejected nothing) keeps its organized draft in `public`,
 * without id and publishedAt, until a global admin publishes it (管理员公开面经 ID).
 */
export const HELD_REASONS: readonly string[] = ['uncertain_privacy', 'uncertain_facts', 'uncertain_value'];

/** The draft a held row keeps, or undefined. Never a published projection: that one carries id and publishedAt. */
export function heldDraft(raw: string | null | undefined): Draft | undefined {
  try {
    const value = raw ? JSON.parse(raw) : undefined;
    return validDraft(value) ? value : undefined;
  } catch { return undefined; }
}

/** One stored `public` cell, or undefined when it is not a published projection. */
export function parsePublished(raw: string): PublicInterview | undefined {
  try {
    const { id, publishedAt, ...draft } = JSON.parse(raw);
    if (!/^[a-f0-9-]{36}$/.test(id) || typeof publishedAt !== 'string' || !validDraft(draft)) return undefined;
    return { ...draft, id, publishedAt };
  } catch { return undefined; }
}
