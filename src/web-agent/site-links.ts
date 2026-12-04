/**
 * #1269: site links inside an answer body are site-relative, like the 来源 lines. The model sometimes writes the
 * production host (`https://<site-host>/qa/<code>`), which is a 404 on staging, or a `/qa/` with no id, which is a
 * 404 everywhere. This runs on the final text, on the origin and in the edge Worker alike, so it imports nothing.
 */
export const PROD_SITE_HOSTS = ['site.example', 'www.site.example'];

function configuredSiteHosts(): string[] {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const env = proc?.env;
  const out = [...PROD_SITE_HOSTS];
  if (env?.SITE_HOSTS) {
    for (const h of env.SITE_HOSTS.split(',')) {
      const cleaned = h.trim().toLowerCase();
      if (cleaned) out.push(cleaned);
    }
  }
  if (env?.PUBLIC_SITE_URL) {
    try {
      const host = new URL(env.PUBLIC_SITE_URL).hostname.toLowerCase();
      if (host) out.push(host, host.startsWith('www.') ? host.slice(4) : `www.${host}`);
    } catch { /* ignore invalid PUBLIC_SITE_URL */ }
  }
  return out;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A /qa/ path with no id after it: `/qa`, `/qa/`, `/qa?x`, `/qa#x`.
const NO_ID = /^\/qa\/?(?:[?#].*)?$/;
const TRAIL = /[)\]}>，。；、！？,.;:!?"'”）】」]+$/;

/** `https://host/path` on one of `hosts` to `/path`; anything else (other hosts, relative paths) is returned unchanged. */
function toSitePath(url: string, hosts: readonly string[]): string {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return url;
    if (!hosts.some(h => h.toLowerCase() === u.hostname.toLowerCase())) return url;
    return `${u.pathname}${u.search}${u.hash}`;
  } catch { return url; }
}

/** Whether `offset` sits inside code: a fenced block (``` or ~~~ lines, fences included) or an odd number of backticks earlier on its line. */
function codeTester(str: string): (offset: number) => boolean {
  const fenced: Array<[number, number]> = [];
  let open: { ch: string; len: number; start: number } | null = null;
  let pos = 0;
  for (const line of str.split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      if (m && m[1][0] === open.ch && m[1].length >= open.len && !line.slice(m[0].length).trim()) { fenced.push([open.start, pos + line.length]); open = null; }
    } else if (m) open = { ch: m[1][0], len: m[1].length, start: pos };
    pos += line.length + 1;
  }
  if (open) fenced.push([open.start, str.length]);
  return offset => fenced.some(([s, e]) => offset >= s && offset <= e)
    || ((str.slice(str.lastIndexOf('\n', offset - 1) + 1, offset).match(/`/g) ?? []).length % 2) === 1;
}

/** `%E6%A0%A1` back to readable text; a malformed escape leaves the text as it was. */
export function readablePath(path: string): string {
  try { return decodeURIComponent(path); } catch { return path; }
}

/** A removed link leaves no double space: the spaces after it go too when it follows a space or starts the text. */
const gapAfterDrop = (gap: string, str: string, offset: number) => (offset === 0 || /\s/.test(str[offset - 1]) ? '' : gap);

export function relativizeSiteLinks(text: string, extraHosts: readonly string[] = []): string {
  if (!text) return text;
  const hosts = [...new Set([...configuredSiteHosts(), ...extraHosts.map(h => h.trim()).filter(Boolean)])];
  const hostRe = hosts.map(esc).join('|');
  let out = text;
  // Markdown links: [label](url). A link to a /qa/ with no id keeps its label and loses the link.
  out = out.replace(/\[([^\]\n]*)\]\(\s*([^)\s]+)\s*\)/g, (whole, label: string, url: string) => {
    const path = toSitePath(url, hosts);
    if (path.startsWith('/') && NO_ID.test(path)) return label;
    // A label that is the encoded path itself (`[/qa/x-%E6…](/qa/x-%E6…)`) is shown decoded (#1307).
    const shown = label === path && label.startsWith('/') && /%[0-9A-Fa-f]{2}/.test(label) ? readablePath(label) : label;
    return path === url && shown === label ? whole : `[${shown}](${path})`;
  });
  // A bold/underline-wrapped 出处 with an id-less address (`**出处：URL/qa/**`, `**出处**：URL/qa/`, `**出处：** URL/qa/`)
  // goes whole, markers included, so no lone `**` / `__` is left behind.
  const noIdUrl = `https?://(?:${hostRe})(?::\\d+)?/qa/?(?![A-Za-z0-9/.-])`;
  const wrapped = [`出处[:：][ \\t]*${noIdUrl}\\1`, `出处\\1[:：][ \\t]*${noIdUrl}`, `出处[:：]\\1[ \\t]*${noIdUrl}`]
    .map(body => new RegExp(`(\\*\\*|__)${body}[ \\t]*`, 'gi'));
  for (const re of wrapped) {
    const inCode = codeTester(out);
    out = out.replace(re, (whole: string, _m: string, offset: number) => (inCode(offset) ? whole : ''));
  }
  // Bare absolute URLs on our own hosts (not already inside a markdown link target, which is now relative). The tail
  // stops at whitespace, brackets, backticks, `>` and CJK text, so a URL glued to Chinese prose or closing an inline
  // code span or `<autolink>` is not swallowed. A `出处：` lead or an autolink becomes a clickable relative markdown link.
  const urlRe = new RegExp(`(出处(?:\\*\\*|__)?[:：](?:\\*\\*|__)?\\s*)?(<)?https?://(?:${hostRe})(?::\\d+)?(?:(?!https?://)[^\\s<>*\`\\])）」\\u2010-\\u201f\\u2026\\u3000-\\u303f\\u3400-\\u4dbf\\u4e00-\\u9fff\\uff00-\\uffef])*(>)?([ \\t]*)`, 'gi');
  const inCode = codeTester(out);
  out = out.replace(urlRe, (whole: string, lead: string | undefined, open: string | undefined, close: string | undefined, gap: string, offset: number, str: string) => {
    const body = whole.slice((lead?.length ?? 0) + (open ? 1 : 0), whole.length - (close ? 1 : 0) - gap.length);
    // `__出处：URL__`: the closing underscores belong to the emphasis, not the URL.
    const us = str.slice(offset - 2, offset) === '__' && body.endsWith('__') ? '__' : '';
    const core = body.slice(0, body.length - us.length);
    const tail = (TRAIL.exec(core)?.[0] ?? '');
    const bare = core.slice(0, core.length - tail.length);
    const end = tail + us;
    const path = toSitePath(bare, hosts);
    // A lookalike host (`site.example.other.com`) is not ours: leave the whole match as written.
    if (path === bare) return whole;
    // In code nothing is dropped or linked: only the host goes, and `<` `>` stay paired.
    if (NO_ID.test(path)) return inCode(offset) ? whole : end ? end + gap : gapAfterDrop(gap, str, offset);
    if ((lead || open) && !inCode(offset)) return `${lead ?? ''}[${path}](${path})${end}${gap}`;
    return `${lead ?? ''}${open ?? ''}${path}${end}${close ?? ''}${gap}`;
  });
  // #1307/#1328: a bare relative `出处：/qa/…` path is left as written; the dashboard's remarkCiteLinks links it, with its own punctuation boundaries.
  // A `出处：/qa/` the model wrote with no id. A plain mention such as 「/qa/ 页面」 stays.
  const inCodeNow = codeTester(out);
  out = out.replace(/出处[:：]\s*\/qa\/?(?![\w/.-])([ \t]*)/g, (w: string, gap: string, offset: number, str: string) => (inCodeNow(offset) ? w : gapAfterDrop(gap, str, offset)));
  return out;
}

/** What the model is shown for a link: the site path of an absolute http(s) URL, so no host (prod on staging) reaches the prompt. */
export function sitePathOf(url: string): string {
  if (!/^https?:\/\//i.test(url)) return url;
  try { const u = new URL(url); return `${u.pathname}${u.search}${u.hash}`; } catch { return url; }
}
