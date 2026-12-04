import { replacePublicLinks } from './public-links.js';

// Publication-only rules. Do not reuse the bot's outgoing guard or change its
// private/admin storage policy. Ordinary names, technical numbers and vocabulary
// are not evidence of a secret. URLs have their own capability-link boundary.
const SECRET_FORMAT = /\b(?:sk|rk|re|cf|ghp|gho|cfat|cfut|xox[baprs])[-_][a-z0-9_-]{8,}|\bgithub_pat_[a-z0-9_]{12,}|\bAKIA[A-Z0-9]{16}\b|\beyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+|\b\d{6,12}:[a-z0-9_-]{30,}|-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH)/i;
// “token是否提供” asks about availability, not an assignment at 是.
// Explicit candidate-value questions such as “token是否为abc123” remain blocked.
const SECRET_ASSIGNMENT = /(?:["']?\b(?:password|passwd|api[_ -]?key|access[_ -]?token|auth[_ -]?token|client[_ -]?secret|secret|token)["']?|密码|口令|密钥|验证码)[ \t]*(?:[:=：]|是否(?:是|为)|是(?!否)|为)[ \t]*["']?[^\s"'，。；;]+/i;
// Bare "Bearer authentication" describes a protocol, not an authorization value.
const AUTH_VALUE = /\bbearer[ \t]+[a-z]{24,}\b|\bbearer[ \t]+(?=[a-z0-9._~+/-]{8,}=*(?:\s|$))(?=[a-z0-9._~+/-]*[0-9._~+/-])[a-z0-9._~+/-]+=*|\bauthorization["']?[ \t]*[:=][ \t]*["']?(?:basic|bearer)[ \t]+[a-z0-9._~+/-]+=*/i;
const CONTACT = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?<!\d)1[3-9]\d{9}(?!\d)|(?:电话|手机|phone|tel)\s*[:：=]?\s*\+?[\d() -]{7,}\d|(?<!\w)\+\d{1,3}[ -](?:\d[ ()-]*){7,14}\d|(?:QQ|扣扣|Q Q)[号号码:：\s]{0,4}\d{5,11}|(?:@|CQ:at,qq=)\d{5,11}\b/i;
const PRIVATE = /(?:\/Users\/|\/home\/|file:\/\/)[^\s]+|(?:请勿|不要|禁止)(?:公开|外传)|(?:内部机密|保密资料)/i;
export function publicRisk(text: string, options: { allowOversize?: boolean } = {}): string | null {
  if (typeof text !== 'string' || !text.trim() || (!options.allowOversize && text.length > 16000)) return 'empty_or_oversize';
  // Inspect prose separately: article slugs/IDs and @authors are not credentials
  // or contacts. Sensitive URLs are scrubbed before review and publication.
  const prose = replacePublicLinks(text).replace(/https?:\/\/[^\s<>\]）\p{Script=Han}]+/giu, '');
  if (SECRET_FORMAT.test(prose) || SECRET_ASSIGNMENT.test(prose) || AUTH_VALUE.test(prose)) return 'credential';
  if (CONTACT.test(prose)) return 'contact';
  if (PRIVATE.test(prose)) return 'private_data';
  if (/^\s*\[[^\]]+\]\s*$/.test(text)) return 'media_placeholder';
  return null;
}

export function cleanPublicText(text: string, _aliases: string[] = []): string {
  return replacePublicLinks(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '');
}
