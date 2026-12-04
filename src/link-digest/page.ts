/**
 * #1333: the digest page of one link, as a self-contained HTML document. Title, source, a one-paragraph summary, the points,
 * and the questions members asked about it. Every string is escaped here; the questions arrive already cleaned
 * (store.ts publicSnippet), so the page prints no account, group number or mention. No Node imports.
 */
import { publicSnippet, type LinkDigest } from "./store.js";
import { displayUrl } from "./normalize.js";

const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const day = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);

const STYLE = `
:root{color-scheme:light dark;--bg:#fafaf7;--fg:#1d1d1b;--muted:#6b6b66;--line:#e3e1d8;--card:#fff;--accent:#8a4b12}
@media(prefers-color-scheme:dark){:root{--bg:#161614;--fg:#ecebe4;--muted:#9a9990;--line:#2e2d29;--card:#1e1e1b;--accent:#e0a96d}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.7 system-ui,-apple-system,"PingFang SC","Noto Sans SC",sans-serif}
main{max-width:720px;margin:0 auto;padding:28px 16px 56px}
.crumb{font-size:14px;color:var(--muted);margin:0 0 16px}.crumb a{color:var(--accent)}
h1{font-size:26px;line-height:1.35;margin:0 0 8px;overflow-wrap:anywhere}
.src{font-size:14px;color:var(--muted);margin:0 0 24px;overflow-wrap:anywhere}.src a{color:var(--accent)}
section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin:0 0 16px}
h2{font-size:15px;margin:0 0 8px;color:var(--muted);font-weight:600}
p{margin:0}ul{margin:0;padding-left:20px}li{margin:4px 0}.empty{color:var(--muted)}
`;

/**
 * `questions` and `asks` are undefined for a reader who has no access to this digest's group: the page then prints the article's
 * digest only, with no question and no count. `home` is the site's own address for the back link ("/" on the site itself). */
export function renderDigestPage(digest: LinkDigest, questions: readonly string[] | undefined, asks: number | undefined, home = "/"): string {
  // Title is page text from the open web (and rows saved before it was cleaned on save): it goes through the same cleaning as questions.
  const title = publicSnippet(digest.title, 200) || digest.host;
  // Summary and points of rows saved before cleaning on save are cleaned on read too (#1566).
  const summary = publicSnippet(digest.summary, 600);
  const cleanPoints = digest.points.map(p => publicSnippet(p, 160)).filter(Boolean);
  const points = cleanPoints.length ? `<ul>${cleanPoints.map(p => `<li>${esc(p)}</li>`).join("")}</ul>` : `<p class="empty">要点还在整理中。</p>`;
  const asked = !questions ? `<p class="empty">追问只给这个群的成员看。</p>` : questions.length ? `<ul>${questions.map(q => publicSnippet(q, 120)).filter(Boolean).map(q => `<li>${esc(q)}</li>`).join("")}</ul>` : `<p class="empty">还没有群友追问。</p>`;
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)} · 夹夹解读</title><style>${STYLE}</style></head>
<body><main>
<p class="crumb"><a href="${esc(home)}">首页</a> / 夹夹解读</p>
<h1>${esc(title)}</h1>
<p class="src">来源：<a href="${esc(displayUrl(digest.url))}" rel="noopener noreferrer nofollow" target="_blank">${esc(digest.host)}</a>${asks === undefined ? "" : ` · 被问过 ${asks} 次`} · ${day(digest.fetchedAt)} 抓取</p>
<section><h2>一段话总结</h2>${summary ? `<p>${esc(summary)}</p>` : `<p class="empty">解读还在整理中。</p>`}</section>
<section><h2>要点</h2>${points}</section>
<section><h2>群友追问过的问题</h2>${asked}</section>
</main></body></html>`;
}

/** What a visitor sees: no page content, only the way in. 401, never indexed. */
export function renderLoginRequired(loginPath = "/"): string {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>请先登录 · 夹夹解读</title><style>${STYLE}</style></head>
<body><main><h1>请先登录</h1><section><p>夹夹解读只给登录用户看。<a href="${esc(loginPath)}" style="color:var(--accent)">回到首页登录</a>后再打开这个链接。</p></section></main></body></html>`;
}

/** A signed-in account asking for a digest that is gone or expired. */
export function renderMissing(home = "/"): string {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>没有这页解读 · 夹夹解读</title><style>${STYLE}</style></head>
<body><main><h1>没有这页解读</h1><section><p>这篇的解读已过期或不存在。<a href="${esc(home)}" style="color:var(--accent)">回到首页</a></p></section></main></body></html>`;
}
