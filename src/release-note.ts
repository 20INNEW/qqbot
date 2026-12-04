/**
 * The release note itself: the manifest's shape and the public-text rules. No file, git or network access, so the
 * cloud group Worker and release scripts check a note with the same code as the bot and the pre-commit check (#869, #1741).
 * release-announcement.ts re-exports these; the bot's boot snapshot and local ledger stay there.
 */
export const RELEASE_MANIFEST = "release-announcement.json";
export const RELEASE_PREFIX = "更新提醒：";
export interface Release { id: string; text: string }

/** Reject, never redact/truncate a public note. Trusted maintainer prose is still required:
 * pattern checks cannot prove that arbitrary company/work details are public.
 * Deliberately independent of dashboard.publicRisk (管理员 and /stop are public concepts).
 */
function disabledRelease(value: unknown): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value) && (value as { enabled?: unknown }).enabled === false;
}

/**
 * One release object, or a list in send order. A disabled object is omitted.
 * `null` means the manifest is invalid and must not be sent. An empty list means
 * nothing is enabled.
 */
export function releasesFromManifest(value: unknown): readonly Release[] | null {
  const items = Array.isArray(value) ? value : [value];
  if (Array.isArray(value) && items.length === 0) return null;
  const out: Release[] = [];
  const ids = new Set<string>();
  for (const item of items) {
    const checked = validateRelease(disabledRelease(item) ? { ...(item as object), enabled: true } : item);
    if (!checked || ids.has(checked.id)) return null;
    ids.add(checked.id);
    if (!disabledRelease(item)) out.push(checked);
  }
  return out;
}

export function validateRelease(value: unknown): Readonly<Release> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(k => !["id", "text", "enabled"].includes(k)) || (v.enabled !== undefined && v.enabled !== true)) return null;
  if (typeof v.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(v.id) || typeof v.text !== "string") return null;
  const text = v.text;
  if (!text.trim() || text !== text.trim() || [...(RELEASE_PREFIX + text)].length > 150 || !/\p{Script=Han}/u.test(text)) return null;
  // Plain single-line Unicode text; reject controls, malformed surrogates, Markdown/CQ/mentions.
  if (/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text) || /[@#`*_\[\]<>\\|]|~~|https?:|www\.|(?:^|\s)[-+>]\s|^\d+[.)]\s/iu.test(text)) return null;
  const canaries = [
    /\b(?:sk|rk|re|cf|ghp|gho|github_pat|xox[baprs])[-_][a-z0-9_-]+/i,
    /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/, /\beyJ[a-zA-Z0-9_-]+\./, /BEGIN (?:RSA |OPENSSH )?PRIVATE KEY|bearer\s+\S+/i,
    /(?:password|passwd|secret|token|api[_ -]?key|authorization|bearer|密码|密钥|凭证|令牌)["']?\s*[:=：是为]/i,
    /\d{5,}/, // QQ, phone, Telegram tokens; release IDs are never sent.
    /(?:\/~?|~\/|[a-z]:\\)[a-z0-9_.-]+[\/\\]/i,
    /\/(?:Users|home|tmp|var|etc|opt|root|private|mnt|workspace|dev)\b/i,
    /\b[\w.-]+\.(?:json|md|txt|ts|py|sh|env)\b/i,
    /dev[-_ ]?task|task[-_ ]?id|session[-_ ]?id|diff --git|私有仓库|私人指令|私密指令|内部项目|公司内部|开发报告|私信记录/i,
    /[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9-]{18,}/i,
  ];
  if (canaries.some(re => re.test(text))) return null;
  return Object.freeze({ id: v.id, text });
}
