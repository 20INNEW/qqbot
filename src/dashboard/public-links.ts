import { isIP } from 'node:net';

const HIDDEN = '[链接已隐藏]';
// Record review remains the publication boundary. This is a secondary URL
// scrubber, not a claim that every internet document is public or trustworthy.
const PRIVATE_SEGMENT = /^(?:auth|oauth|authorize|login|signin|invite|invitation|reset|reset-password|password-reset|reset_password|password_reset|private|settings|admin|secrets?|credentials?|access[-_]?tokens?)$/i;
import { SECRET_KEY } from './secret-key.js';
export { SECRET_KEY };
// Keep content selectors, not arbitrary user IDs, tracking or nested redirects.
const CONTENT_KEY = /^(?:id|p|v|page|lang|locale|q|query|search|t|start|version|view|tab|__biz|mid|idx|sn)$/i;
const credential = (s: string) => /(?:sk-[a-z0-9_-]{8,}|(?:ghp|gho|cfat|cfut)_[a-z0-9_-]{12,}|github_pat_[a-z0-9_]{12,})/i.test(s);
const opaque = (s: string) => /[a-z0-9+/_=-]{48,}/i.test(s) || credential(s);
function decoded(s: string): string {
  for (let i = 0; i < 3; i++) { const next = decodeURIComponent(s); if (next === s) break; s = next; }
  return s;
}
export function cleanPublicUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase().replace(/\.$/, '');
    // No literal IPs (including URL-normalized integer/octal IPv4), local names,
    // reserved development domains, credentials or nonstandard ports.
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.port ||
      isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.') || /^(?:internal|intranet|localhost)\./.test(host) ||
      /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|test|invalid|example|onion)$/.test(host)) return HIDDEN;
    const pathname = decoded(u.pathname);
    // Keep @author handles, but don't publish addresses embedded in URL values.
    const contact = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
    if (contact.test(pathname) || [...u.searchParams.values()].some(v => contact.test(decoded(v))) || contact.test(decoded(u.hash))) return HIDDEN;
    if (/[\u0000-\u0020\u007f\\]/.test(pathname) || pathname.split('/').some(s => PRIVATE_SEGMENT.test(s) || credential(s) || opaque(s.replace(/-/g, ' ')))) return HIDDEN;
    // Capability/share links must not become public just because they use HTTPS.
    if (/(?:^|\.)(?:notion\.so|notion\.site|docs\.google\.com|drive\.google\.com|dropbox\.com|1drv\.ms|sharepoint\.com|feishu\.cn|larksuite\.com)$/.test(host)) return HIDDEN;
    for (const [key, value] of u.searchParams) {
      if (SECRET_KEY.test(decoded(key)) || opaque(decoded(value))) return HIDDEN;
    }
    for (const key of [...u.searchParams.keys()]) if (!CONTENT_KEY.test(key)) u.searchParams.delete(key);
    const hash = decoded(u.hash.slice(1));
    if (hash && (/[=&?@]/.test(hash) || /^(?:token|auth|invite|reset|secret|password)(?:[:/]|$)/i.test(hash) || opaque(hash))) return HIDDEN;
    u.hostname = host;
    return u.toString();
  } catch { return HIDDEN; }
}

// Separate trailing prose punctuation so a Chinese sentence doesn't become part
// of the destination; a balanced pair of parentheses is valid inside an article URL.
const LINK_PATTERN = /https?:\/\/[^\s<>\]）\p{Script=Han}，。；！：、"']+/giu;
function linkParts(raw: string) {
  let tail = '';
  while (/[.,;!，。；！：、]$/.test(raw) || (raw.endsWith(')') && (raw.match(/\)/g)?.length ?? 0) > (raw.match(/\(/g)?.length ?? 0))) {
    tail = raw.slice(-1) + tail; raw = raw.slice(0, -1);
  }
  return { url: cleanPublicUrl(raw), tail };
}
export function replacePublicLinks(text: string): string {
  return text.replace(LINK_PATTERN, raw => { const { url, tail } = linkParts(raw); return url + tail; });
}
/** Reuse the exact same punctuation and privacy rules when mapping article destinations. */
export function extractPublicUrls(text: string): string[] {
  return [...new Set([...text.matchAll(LINK_PATTERN)].map(m => linkParts(m[0]).url).filter(url => /^https?:\/\//.test(url)))];
}
