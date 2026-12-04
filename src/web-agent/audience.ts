/**
 * Web answers must not name internal roles. The QQ persona still lists them, and
 * 问夹夹 reuses that prompt.
 */

/** Used when dropping the internal sentences leaves nothing to show. */
export const WEB_PUBLIC_FALLBACK = '我可以帮你查群里已经公开的内容。';

// 数据库管理员 stays: it does not match 只有管理员. QQ answers do not use this filter.
const INTERNAL_ROLE = /主助手|主\s*Pi|主\s*agent|forward_to_agent|只有管理员|全局管理员|转交给主|转发给主/iu;

/** Drop clauses that name an internal handoff or an admin-only gate. Technical 「管理员」 stays. */
export function omitInternalRoles(text: string): string {
  const parts = text.split(/([。！？\n，,；;]+)/u);
  let out = '';
  for (let i = 0; i < parts.length; i += 2) {
    const sentence = parts[i] ?? '';
    const delim = parts[i + 1] ?? '';
    if (sentence && INTERNAL_ROLE.test(sentence)) continue;
    out += sentence + delim;
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}
