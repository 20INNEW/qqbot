// 公开页服务端输出的共用部分（#1364，总 issue #1363）。纯函数，不读请求，更不看 User-Agent：
// 同一个 URL、同样的数据，输出逐字节相同。读取与回退在 worker/page-render.js。
import { applyQaDocument, esc, qaPublicText } from "./qa-document.js";

export { esc, qaPublicText, stripContacts } from "./qa-document.js";

/** 访客可见的文字：先去联系方式，再转义。切片里拼 body 时所有文字都走它。 */
export const text = (value) => esc(qaPublicText(value));

/** 链接。href 只收站内路径或 http(s)，其余退化成纯文字，避免 javascript: 之类。 */
export function link(href, label) {
  const ok = typeof href === "string" && (/^\/(?!\/)/.test(href) || /^https?:\/\//i.test(href));
  return ok ? `<a href="${esc(href)}">${text(label)}</a>` : text(label);
}

/** `<ul>`/`<ol>`；items 是已经转义好的 HTML 片段（用 text() 或 link() 得到）。空列表返回空串。 */
export function list(items, { ordered = false } = {}) {
  const rows = (Array.isArray(items) ? items : []).filter(Boolean);
  const tag = ordered ? "ol" : "ul";
  return rows.length ? `<${tag}>${rows.map((row) => `<li>${row}</li>`).join("")}</${tag}>` : "";
}

const LD_ESCAPES = { "<": "\\u003c", ">": "\\u003e", "&": "\\u0026", "\u2028": "\\u2028", "\u2029": "\\u2029" };

function cleanValue(value) {
  if (typeof value === "string") return qaPublicText(value);
  if (Array.isArray(value)) return value.map(cleanValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleanValue(v)]));
  return value;
}

/** 完整的 `<script type="application/ld+json">`。字符串值先去联系方式；`< > &` 和 U+2028/2029 转义，写不出 `</script>`。 */
export function jsonLdScript(data) {
  const json = JSON.stringify(cleanValue(data)).replace(/[<>&\u2028\u2029]/g, (c) => LD_ESCAPES[c]);
  return `<script type="application/ld+json">${json}</script>`;
}

const alternateTag = ({ href, type, hreflang }) =>
  `<link rel="alternate"${type ? ` type="${esc(type)}"` : ""}${hreflang ? ` hreflang="${esc(hreflang)}"` : ""} href="${esc(href)}" />`;

/**
 * 把一页写进外壳：`<head>` 里的 title / description / canonical / Open Graph / alternate / JSON-LD / robots，
 * 和 `#root` 里的 `<article><h1>…</h1>body</article>`。
 *
 * - `title`、`description`、`h1` 是纯文字：这里去联系方式并转义，调用方传原文。
 * - `body` 是 HTML 片段，必须用 text() / link() / list() 拼，不要直接拼访客文字。
 * - `canonical` 是完整地址或站内路径；`alternates` 是 `[{ href, type?, hreflang? }]`；`jsonLd` 是对象，不是字符串。
 * - `id` 是 article 的 id（默认 `page-ssr`）。`noindex` 写 robots meta，不改 robots.txt。
 * 不读 User-Agent，没有随机或时间输入。
 */
export function renderPage(shell, { title, description, canonical, h1, body = "", jsonLd, alternates = [], noindex = false, ogType = "website", id = "page-ssr" }) {
  const article = `<article id="${esc(id)}" style="max-width:40rem;margin:2rem auto;padding:0 1.25rem;font:18px/1.7 sans-serif;color:#1c1915"><h1 style="font-size:1.6rem;line-height:1.35">${text(h1)}</h1>${body}</article>`;
  const extra = [...alternates.map(alternateTag), ...(jsonLd ? [jsonLdScript(jsonLd)] : [])].join("");
  return applyQaDocument(shell, {
    title: qaPublicText(title),
    description: qaPublicText(description),
    canonical,
    article,
    noindex: Boolean(noindex),
    ogType,
    jsonLd: extra || undefined,
  });
}
