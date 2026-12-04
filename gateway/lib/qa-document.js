// 把一条公开问答写进已经做好的页面外壳（#513）。爬虫不跑脚本，只能看见这份 HTML。
// 规范路径不在这里生成，调用方传入 qaCanonicalPath 的结果。

import { redactPublicAccounts } from "./public-accounts.js";

/** 去掉邮箱、手机号和 QQ 号。标题、描述、正文和短名都调用它，不要另写一套。
 *  账号形状见 public-accounts.js（含裸露的 5–11 位，但跳过 URL、UUID 和 id）。
 *  不要在这里再扫一遍数字：第二次扫描分不清链接里的 id。读取时脱敏，不改存储。 */
export function stripContacts(text) {
  return redactPublicAccounts(String(text ?? ""));
}

/** Question or answer text safe to put in a public title, description or article. */
export function qaPublicText(text) {
  return stripContacts(text)
    .replace(/\s+/g, " ")
    .replace(/\s+([，。！？、；：,.!?;:])/g, "$1")
    .replace(/[，,、]+(?=\s|[。！？；：]|$)/g, "")
    .trim();
}

const TITLE_MAX = 40;
const DESCRIPTION_MAX = 120;
const QA_DESCRIPTION_MAX = 160;

// 与 src/dashboard/public-links.ts 的 LINK_PATTERN 一样排除汉字：中文紧跟链接时不被吞进链接。
const URL_TOKEN = /https?:\/\/[^\s<>"'，。！？、；：（）()\p{Script=Han}]+/giu;
const REST_ENOUGH = 20;

function linkLabel(raw) {
  let url;
  try { url = new URL(raw); } catch { return ""; }
  const host = url.hostname.replace(/^www\./i, "");
  let last = url.pathname.split("/").filter(Boolean).pop() ?? "";
  try { last = decodeURIComponent(last); } catch { /* keep the raw segment */ }
  last = last.replace(/\.(pdf|html?|php|aspx?)$/i, "");
  return last ? `${host} ${last}` : host;
}

/**
 * 公开标题和短名用的提问文字（#1278）。提问以链接开头、其余文字很少时，不用裸 URL：
 * 去掉链接，剩下的文字加「域名 路径末段」；整条提问只有链接就只用后者。
 * 链接出现在前 TITLE_MAX 个字符之外，或者去掉链接后文字已经足够（REST_ENOUGH 个字符），原样不动。
 * 只看提问，不看答案：规范路径在好几处只拿到提问文字，标题和短名必须由同一个输入得出。
 */
export function qaReadableQuestion(question) {
  const text = qaPublicText(question);
  const first = [...text.matchAll(URL_TOKEN)][0];
  if (!first || [...text.slice(0, first.index)].length >= TITLE_MAX) return text;
  const rest = text.replace(URL_TOKEN, " ").replace(/\s+/g, " ").replace(/^[\s，。！？、；：,.!?;:()（）-]+|[\s，,、;；:：-]+$/g, "");
  if ([...rest].length >= REST_ENOUGH) return rest;
  const label = linkLabel(first[0].replace(/[.,;:!?]+$/, ""));
  return [rest, label].filter(Boolean).join(" ") || text;
}

// 句末标点（含换行）。「.」只在后面是空白或结尾时算句号，免得切开 3.5、a.b。
const isSentenceEnd = (chars, i) => /[。！？!?；;\n]/u.test(chars[i]) || (chars[i] === "." && (i + 1 >= chars.length || /\s/.test(chars[i + 1])));
const SOFT_BREAK = /[，、,：:\s]/u;
const TITLE_SHORT = 10;

/** 句子切分：每段带着自己的句末标点。 */
function sentences(text) {
  const chars = [...text];
  const out = [];
  let cur = "";
  chars.forEach((ch, i) => {
    cur += ch;
    if (isSentenceEnd(chars, i)) { out.push(cur); cur = ""; }
  });
  if (cur) out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/**
 * 在不超过 max 个字符处截断：优先在句末、其次在逗号/空格处断开，英文单词不切开；
 * 实在没有断点才硬切。停在句末标点上就原样返回，否则以省略号收尾（结果最多 max + 1 个字符）。
 */
function clipAtBoundary(text, max) {
  const chars = [...text];
  if (chars.length <= max) return text;
  const floor = Math.floor(max / 2);
  for (let i = max - 1; i >= floor; i--) {
    // 句末标点后面不能是下一个字符还连着的英文/数字（max 之后的字符也要看）。
    if (isSentenceEnd(chars, i)) return chars.slice(0, i + 1).join("").trim();
  }
  let cut = max;
  const midWord = /[\w-]/.test(chars[max - 1]) && /[\w-]/.test(chars[max]);
  for (let i = max - 1; i >= floor; i--) {
    if (SOFT_BREAK.test(chars[i])) { cut = i; break; }
    if (midWord && i === floor) cut = max; // 英文词中间且没有断点：只能硬切
  }
  const kept = chars.slice(0, cut).join("").replace(/[\s，、,：:；;]+$/u, "");
  return `${kept}…`;
}

/**
 * 标题取提问的第一句（太短就并上后一句，直到装不下）；第一句超长时在标点或词边界截断并以省略号收尾。
 * 不在句中硬切：issue #1337。
 */
export function qaTitle(question) {
  const text = qaReadableQuestion(question);
  const parts = sentences(text);
  let head = parts[0] ?? "";
  if ([...head].length > TITLE_MAX) head = clipAtBoundary(head, TITLE_MAX);
  else {
    for (let i = 1; i < parts.length && [...head].length < TITLE_SHORT; i++) {
      const next = `${head}${/[\w]$/.test(head) && /^\w/.test(parts[i]) ? " " : ""}${parts[i]}`;
      if ([...next].length > TITLE_MAX) break;
      head = next;
    }
  }
  return `${head || "原始讨论"} · 夹夹`;
}

// 回答开头的引用前缀：「回复 群友 7：」「正在回复 群友 7：」，或「回复 群友 7 “被引用的话”」。
// 公开响应里已经是「回复 <化名>：」。名字前要有空白，
// 免得把「回复邮件：…」这类句子当成前缀。没有冒号时只有后面紧跟引号才算前缀，引号里的话一并去掉。
const REPLY_LEAD = /^\*{0,2}(?:正在)?回复[ \u3000]+[^：:“”「」"\n]{1,64}?(?:[ \u3000]*[：:]\*{0,2}[ \u3000]*|[ \u3000]*(?=[“「"]))/u;
const REPLY_QUOTE = /^(?:“[^”]*”?|「[^」]*」?|"[^"]*"?)[ \u3000]*[：:]?[ \u3000]*/u;

/** 去掉回答开头的「回复 xxx」引用前缀（以及紧跟的引用）；去完没有内容时返回空串。 */
export function stripReplyPrefix(text) {
  const t = String(text ?? "").trim();
  const m = REPLY_LEAD.exec(t);
  if (!m) return t;
  let rest = t.slice(m[0].length);
  if (!/[：:]/.test(m[0])) rest = rest.replace(REPLY_QUOTE, "");
  return rest.trim();
}

/** 描述写成「问：… 答：…」两段，各自在句子边界截断，合计不超过 DESCRIPTION_MAX 个字符。
 *  回答先去掉「回复 群友」前缀。说话人不是参数。 */
export function qaDescription(question, answer) {
  const q = qaPublicText(question);
  const a = qaPublicText(stripReplyPrefix(qaPublicText(answer)));
  if (!q && !a) return "";
  if (!a) return clipAtBoundary(q, QA_DESCRIPTION_MAX);
  if (!q) return clipAtBoundary(a, QA_DESCRIPTION_MAX);
  const labels = 4; // 「问：」「答：」，外加两段之间的空格
  const room = QA_DESCRIPTION_MAX - labels;
  const qLen = [...q].length;
  const aLen = [...a].length;
  let qMax = Math.min(qLen, Math.max(Math.floor(room / 2), room - aLen));
  let aMax = Math.min(aLen, room - qMax);
  qMax = Math.min(qLen, room - aMax);
  return `问：${clipAtBoundary(q, qMax)} 答：${clipAtBoundary(a, aMax)}`;
}

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function insertHead(html, snippet) {
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, () => `${snippet}</head>`);
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${snippet}`);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${snippet}</head>`);
  return `<head>${snippet}</head>${html}`;
}

function upsertMeta(html, attr, key, content) {
  const tag = `<meta ${attr}="${key}" content="${esc(content)}" />`;
  const re = new RegExp(`<meta\\s+${attr}="${key}"\\s+content="[^"]*"\\s*/?>`, "i");
  return re.test(html) ? html.replace(re, () => tag) : insertHead(html, tag);
}

function upsertCanonical(html, href) {
  const tag = `<link rel="canonical" href="${esc(href)}" />`;
  const re = /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i;
  return re.test(html) ? html.replace(re, () => tag) : insertHead(html, tag);
}

/** 问答页的结构化内容（#1369）：Markdown 从这里出，文字只在这里决定一次。 */
export function qaContent(question, answer) {
  return { title: qaPublicText(question) || "问答", answer: qaPublicText(answer) };
}

const ARTICLE_STYLE = 'style="max-width:40rem;margin:2rem auto;padding:0 1.25rem;font:18px/1.7 sans-serif;color:#1c1915"';

// 回答开头的「回复 <昵称>：」「正在回复 <昵称>：」是引用前缀，不是正文（#1368）。昵称不带冒号和换行。
const REPLY_PREFIX = /^[ \t\u3000]*(?:\*\*)?(?:正在)?回复[ \t\u3000]*[^：:\n*]{0,64}[：:](?:\*\*)?[ \t\u3000]*/;
// 站内路径只认规范写法（ASCII 短名），遇到全角标点、汉字、空白就停，和 #1316 / #1329 的链接规则一致。
const INNER_PATH = /(?<![\w/.])\/(?:qa\/[a-f0-9]{8,23}-[A-Za-z0-9._~%-]+|a\/[A-Za-z0-9][\w-]{0,63}(?:-[A-Za-z0-9._~%-]+)?)(?![\w%~-])/g;
const INLINE = new RegExp(`\\[([^\\]\\n]{1,200})\\]\\((https?:\\/\\/[^\\s)<>"']+|\\/(?:qa|a)\\/[^\\s)<>"']+)\\)|\`([^\`\\n]{1,200})\`|(${URL_TOKEN.source})|(${INNER_PATH.source})`, "giu");
const BODY_INPUT_MAX = 20000;
const TRAILING = /[.,;:!?]+$/;

function anchor(href, label) {
  const external = /^https?:/i.test(href);
  return `<a href="${esc(href)}"${external ? ' rel="nofollow noopener noreferrer"' : ""}>${esc(label)}</a>`;
}

function safeInner(href) {
  const path = href.split(/[?#]/)[0];
  return /^\/qa\/[a-f0-9]{8,23}-[A-Za-z0-9._~%-]+$/.test(path) || /^\/a\/[A-Za-z0-9][\w-]{0,63}(?:-[A-Za-z0-9._~%-]+)?$/.test(path);
}

/** 一行文字里的行内结构：反引号代码、[文字](链接)、裸链接和站内路径；其余转义成文字。 */
function inlineHtml(text) {
  let out = "";
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    out += esc(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[3] !== undefined) out += `<code>${esc(m[3])}</code>`;
    else if (m[1] !== undefined) out += /^https?:/i.test(m[2]) || safeInner(m[2]) ? anchor(m[2], m[1]) : esc(m[0]);
    else if (m[4] !== undefined) {
      const tail = m[4].match(TRAILING)?.[0] ?? "";
      const url = tail ? m[4].slice(0, -tail.length) : m[4];
      out += `${anchor(url, url)}${esc(tail)}`;
    } else out += anchor(m[5], m[5]);
  }
  return out + esc(text.slice(at)).replace(/\*\*/g, "");
}

/**
 * 正文：先去联系方式，再按行结构输出。只产生 p、ul、ol、li、pre、code、a、h2、h3、blockquote，
 * 其余标签、属性都被转义成文字。空白只在行内合并，换行和缩进决定结构（#1368）。
 */
export function qaBodyHtml(text, { stripReply = false } = {}) {
  // INLINE 遇到未闭合的 [ 会逐个位置向后探 200 字，输入越长越慢。正文页只展示有限长度，先截断再解析。
  let source = stripContacts(String(text ?? "").slice(0, BODY_INPUT_MAX)).replace(/\r\n?/g, "\n").replace(/[\u2028\u2029]/g, "\n");
  if (stripReply) source = source.replace(REPLY_PREFIX, "");
  const blocks = [];
  let para = [];
  let list = null;
  let quote = [];
  let code = null;
  const flush = () => {
    if (para.length) blocks.push(`<p>${para.map(inlineHtml).join("<br>")}</p>`);
    if (quote.length) blocks.push(`<blockquote><p>${quote.map(inlineHtml).join("<br>")}</p></blockquote>`);
    if (list) blocks.push(`<${list.tag}>${list.items.map((i) => `<li>${inlineHtml(i)}</li>`).join("")}</${list.tag}>`);
    para = []; quote = []; list = null;
  };
  for (const raw of source.split("\n")) {
    if (code) {
      if (/^\s*```/.test(raw)) { blocks.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`); code = null; } else code.push(raw);
      continue;
    }
    if (/^\s*```/.test(raw)) { flush(); code = []; continue; }
    const line = raw.replace(/[ \t\u3000]+/g, " ").trim();
    if (!line) { flush(); continue; }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const bullet = /^(?:[-•·]|\*(?!\*))\s*(.+)$/.exec(line);
    const ordered = /^\d{1,3}[.、)）]\s*(.+)$/.exec(line);
    const quoted = /^>\s?(.*)$/.exec(line);
    if (heading) { flush(); blocks.push(`<${heading[1].length <= 2 ? "h2" : "h3"}>${inlineHtml(heading[2])}</${heading[1].length <= 2 ? "h2" : "h3"}>`); }
    else if (quoted) { if (!quote.length) flush(); quote.push(quoted[1]); }
    else if (ordered || bullet) {
      const tag = ordered ? "ol" : "ul";
      if (list && list.tag !== tag) flush();
      if (!list) { flush(); list = { tag, items: [] }; }
      list.items.push((ordered ?? bullet)[1]);
    } else { if (list || quote.length) flush(); para.push(line); }
  }
  if (code) blocks.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
  flush();
  return blocks.join("");
}

const INNER_LABEL_MAX = 60;
const RELATED_MAX = 5;
const SAFE_TOPIC = /^[a-z0-9-]{1,40}$/;
const SAFE_CANONICAL = /^\/qa\/[a-f0-9]{8,23}-[A-Za-z0-9._~%-]+$/;

function crumbs(list) {
  const last = list.length - 1;
  return `<nav aria-label="面包屑"><ol style="list-style:none;padding:0;margin:0 0 1rem;font-size:.9rem">${list
    .map((c, i) => `<li style="display:inline">${c.href && i < last ? `<a href="${esc(c.href)}">${esc(c.label)}</a>` : esc(c.label)}${i < last ? " › " : ""}</li>`)
    .join("")}</ol></nav>`;
}

/** 话题：只收 id/slug 合法、名字去联系方式后非空的。 */
function cleanTopic(topic) {
  const slug = typeof topic?.slug === "string" ? topic.slug : typeof topic?.id === "string" ? topic.id : "";
  const name = qaPublicText(topic?.name);
  return SAFE_TOPIC.test(slug) && name ? { slug, name } : undefined;
}

/** 相关问答：只收规范路径和有文字的，去掉自己，最多 RELATED_MAX 条。公开内容由调用方的公开接口保证。 */
export function qaRelatedLinks(related, selfPath) {
  const seen = new Set([selfPath]);
  const out = [];
  for (const r of Array.isArray(related) ? related : []) {
    if (typeof r?.path !== "string" || !SAFE_CANONICAL.test(r.path) || seen.has(r.path)) continue;
    const label = [...qaReadableQuestion(r.question?.text ?? r.title)].slice(0, INNER_LABEL_MAX).join("").trim();
    if (!label) continue;
    seen.add(r.path);
    out.push({ href: r.path, label });
    if (out.length === RELATED_MAX) break;
  }
  return out;
}

/** #1188: the entry to the MCP introduction at the bottom of an answer page (the same words as the app's MCP_ENTRY_TEXT).
 * Written only where /mcp is on (`mcp`), so production does not link to a 404 before launch. */
export const mcpEntryHtml = () => `<aside><p><a href="/mcp">想在 Claude Code、Cursor 里直接问夹夹？接入夹夹 MCP</a></p></aside>`;

/** Visible question and answer. Contact-shaped text is already removed by stripContacts. `topic`、`related`、`path` 可选：底部的面包屑、话题链接、相关问答。`mcp`：/mcp 打开时写入口（#1188）。 */
export function qaArticle(question, answer, { topic, related, path, provenance = "", mcp = false } = {}) {
  const q = qaPublicText(question);
  const qBody = qaBodyHtml(question);
  const aBody = qaBodyHtml(answer, { stripReply: true });
  const t = cleanTopic(topic);
  const links = qaRelatedLinks(related, path);
  const trail = [{ label: "首页", href: "/" }, ...(t ? [{ label: t.name, href: `/topics/${t.slug}` }] : [{ label: "问答", href: "/discussions" }]), { label: q ? [...q].slice(0, INNER_LABEL_MAX).join("") : "问答" }];
  let out = `<article id="qa-ssr" ${ARTICLE_STYLE}><h1 style="font-size:1.6rem;line-height:1.35">${esc(q || "问答")}</h1>${provenance}`;
  if (qBody) out += `<section><h2>提问</h2>${qBody}</section>`;
  if (aBody) out += `<section><h2>回答</h2>${aBody}</section>`;
  if (t) out += `<p>所属话题：<a href="/topics/${esc(t.slug)}">${esc(t.name)}</a></p>`;
  if (links.length) out += `<section><h2>相关问答</h2><ul>${links.map((l) => `<li><a href="${esc(l.href)}">${esc(l.label)}</a></li>`).join("")}</ul></section>`;
  return `${out}${mcp ? mcpEntryHtml() : ""}${crumbs(trail)}</article>`;
}

/**
 * Replace the shell's shared title, description and Open Graph tags, and put the
 * question and answer inside `#root` so a crawler sees them without running JS.
 * `noindex` adds a robots meta; it does not change robots.txt.
 */
export function applyQaDocument(html, { title, description, canonical, article, noindex, ogType = "article", jsonLd, alternate }) {
  let out = html;
  const titleTag = `<title>${esc(title)}</title>`;
  out = /<title>[^<]*<\/title>/i.test(out) ? out.replace(/<title>[^<]*<\/title>/i, () => titleTag) : insertHead(out, titleTag);
  out = upsertMeta(out, "name", "description", description);
  out = upsertMeta(out, "property", "og:title", title);
  out = upsertMeta(out, "property", "og:description", description);
  out = upsertMeta(out, "property", "og:url", canonical);
  out = upsertMeta(out, "property", "og:type", ogType);
  out = upsertCanonical(out, canonical);
  // 调用方给的是完整的 <script type="application/ld+json">，内容在 weekly-picks.js 里转义过。
  if (jsonLd) out = insertHead(out, jsonLd);
  // #1369：同一页的 Markdown 版本，地址由调用方给（规范地址 + .md）。
  if (alternate) out = insertHead(out, `<link rel="alternate" type="text/markdown" href="${esc(alternate)}" />`);
  if (noindex) out = upsertMeta(out, "name", "robots", "noindex, nofollow");
  if (/<div id="root">\s*<\/div>/.test(out)) out = out.replace(/<div id="root">\s*<\/div>/, () => `<div id="root">${article}</div>`);
  else if (/<body[^>]*>/i.test(out)) out = out.replace(/<body[^>]*>/i, (m) => `${m}${article}`);
  else out += article;
  return out;
}

/** 回答的第一句（#1338）：低信息提问的标题用它，不用「看看这个」。 */
export function qaAnswerHead(answer) {
  const text = qaPublicText(answer);
  const first = text.split(/(?<=[。！？!?\n])/u)[0] ?? "";
  return first.trim();
}

/** `extra.lowInfo`：提问没有上下文就读不懂（qa-info.js）。标题改用回答的第一句，并且一定 noindex。 */
export function qaDocument(question, answer, canonical, noindex, extra = {}) {
  const lowInfo = extra === true || extra?.lowInfo === true;
  if (typeof extra !== "object" || extra === null) extra = {};
  const head = lowInfo ? qaAnswerHead(answer) : "";
  return {
    title: head ? qaTitle(head) : qaTitle(question),
    description: qaDescription(question, answer),
    canonical,
    article: qaArticle(question, answer, { ...extra, provenance: extra.geo?.provenance, path: extra.path ?? (typeof canonical === "string" ? canonical.replace(/^https?:\/\/[^/]+/, "") : undefined) }),
    noindex: Boolean(noindex || lowInfo),
    ...(extra.geo?.jsonLd ? { jsonLd: extra.geo.jsonLd } : {}),
    // noindex 页不声明 Markdown 版本（#1369）：声明了就等于把它推给爬虫。
    alternate: lowInfo ? undefined : extra.markdownHref,
  };
}

// 答案页（#794）。和问答共用转义、去联系方式和 applyQaDocument，只是正文的结构不同。
// 只写访客本来就能看到的字段：标题、结论、要点、各方理由、来源链接。不写贡献者。
const ENTRY_SOURCE = /^[a-f0-9]{24}$/;

export function entryTitle(title) {
  return `${qaPublicText(title) || "答案"} · 夹夹`;
}

export function entryDescription(entry) {
  const text = [entry.conclusion, ...(Array.isArray(entry.points) ? entry.points : [])].map(qaPublicText).filter(Boolean).join(" ");
  const chars = [...text];
  if (chars.length <= DESCRIPTION_MAX) return text;
  return `${chars.slice(0, DESCRIPTION_MAX).join("").replace(/\s+$/, "")}…`;
}

const texts = (list) => (Array.isArray(list) ? list : []).filter((s) => typeof s === "string").map(qaPublicText).filter(Boolean);

/** 答案页的结构化内容（#1369）。HTML 正文和 Markdown 都从这里出。 */
export function entryContent(entry) {
  const sides = Array.isArray(entry.discussion?.sides) ? entry.discussion.sides : [];
  return {
    title: qaPublicText(entry.title) || "答案",
    conclusion: qaPublicText(entry.conclusion),
    points: texts(entry.points),
    sides: sides.map((side) => ({ label: qaPublicText(side?.label), reasons: texts(side?.reasons) })).filter((side) => side.label || side.reasons.length),
    consensus: qaPublicText(entry.discussion?.consensus),
    sources: (Array.isArray(entry.sourceIds) ? entry.sourceIds : []).filter((id) => typeof id === "string" && ENTRY_SOURCE.test(id)),
  };
}

export function entryArticle(entry, { provenance = "", mcp = false } = {}) {
  const { title, conclusion, points, sides: sideRows, consensus, sources } = entryContent(entry);
  let out = `<article id="entry-ssr" style="max-width:40rem;margin:2rem auto;padding:0 1.25rem;font:18px/1.7 sans-serif;color:#1c1915"><h1 style="font-size:1.6rem;line-height:1.35">${esc(title)}</h1>${provenance}`;
  if (conclusion) out += `<p>${esc(conclusion)}</p>`;
  if (points.length) out += `<h2>要点</h2><ol>${points.map((p) => `<li>${esc(p)}</li>`).join("")}</ol>`;
  if (sideRows.length) out += `<h2>各方的理由</h2>${sideRows.map((side) => `<h3>${esc(side.label)}</h3>${side.reasons.length ? `<ul>${side.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}`).join("")}`;
  if (consensus) out += `<p>${esc(consensus)}</p>`;
  if (sources.length) out += `<h2>来源</h2><ul>${sources.map((id, i) => `<li><a href="/qa/${id}">原始讨论 ${i + 1}</a></li>`).join("")}</ul>`;
  return `${out}${crumbs([{ label: "首页", href: "/" }, { label: "答案", href: "/entries" }, { label: title ? [...title].slice(0, INNER_LABEL_MAX).join("") : "答案" }])}${mcp ? mcpEntryHtml() : ""}</article>`;
}

export function entryDocument(entry, canonical, noindex, alternate, geo = {}) {
  const mcp = geo.mcp === true;
  return {
    title: entryTitle(entry.title),
    description: entryDescription(entry),
    canonical,
    article: entryArticle(entry, { provenance: geo.provenance, mcp }),
    noindex: Boolean(noindex),
    alternate,
    ...(geo.jsonLd ? { jsonLd: geo.jsonLd } : {}),
  };
}
