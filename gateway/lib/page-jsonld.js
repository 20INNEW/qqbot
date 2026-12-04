// 列表页、话题页的结构化数据（#1370，总 issue #1363 切片 7）。纯函数，不读请求头，同一输入同一输出。
// 只放页面正文已经公开的字段：名称、地址、位置。不放作者、QQ 号、昵称，也不做 SearchAction（/search 在 robots 里是屏蔽的）。
// 问答页 QAPage、答案页 Article 仍归 #795；站点级 WebSite / Organization 也归 #795，这里只引用它们的 @id。

import { qaPublicText } from "./qa-document.js";

/** #795 的 WebSite / Organization 用同样的 `<origin>/#website`、`<origin>/#organization`；如果它先合并且写法不同，改这两个后缀。 */
export const WEBSITE_ID_SUFFIX = "#website";
export const ORGANIZATION_ID_SUFFIX = "#organization";

const CONTEXT = "https://schema.org";
const NAME_MAX = 120;
const DESCRIPTION_MAX = 200;

function cleanOrigin(origin) {
  return String(origin ?? "").trim().replace(/\/+$/, "");
}

function text(value, max) {
  const clean = qaPublicText(value);
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** 站内路径或 http(s) 地址 → 绝对地址；其他协议、协议相对地址、空值返回空串（这一项会被丢掉）。 */
function absoluteUrl(origin, url) {
  const raw = String(url ?? "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) {
    try { return new URL(raw).href; } catch { return ""; }
  }
  if (!raw.startsWith("/") || raw.startsWith("//")) return "";
  return `${cleanOrigin(origin)}${raw}`;
}

/** 内容里的链接带 5 位以上数字时（QQ 号形状）整项丢掉，和正文脱敏的结果保持一致。 */
function safeUrl(origin, url) {
  const abs = absoluteUrl(origin, url);
  return abs && !/\d{5,}/.test(abs.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "")) ? abs : "";
}

/**
 * ItemList：`items` 是页面正文可见的列表，顺序和正文一致。position 从 1 开始，按保留下来的项重新编号，
 * 所以丢掉一项不会留下空位。没有可用的项返回 null。
 * @param {{name: string, url: string}[]} items
 * @param {{origin: string}} options
 */
export function itemList(items, { origin }) {
  const kept = [];
  for (const item of Array.isArray(items) ? items : []) {
    const name = text(item?.name, NAME_MAX);
    const url = safeUrl(origin, item?.url);
    if (name && url) kept.push({ "@type": "ListItem", position: kept.length + 1, url, name });
  }
  if (!kept.length) return null;
  return { "@type": "ItemList", numberOfItems: kept.length, itemListElement: kept };
}

/**
 * CollectionPage（附带 ItemList 作为 mainEntity）。isPartOf 只引用站点的 @id，不重复定义 WebSite。
 * 列表为空时仍返回 CollectionPage，只是没有 mainEntity。
 */
export function collectionPage({ name, description, url, items = [] }, { origin }) {
  const base = cleanOrigin(origin);
  const page = { "@context": CONTEXT, "@type": "CollectionPage", name: text(name, NAME_MAX) };
  const desc = text(description, DESCRIPTION_MAX);
  if (desc) page.description = desc;
  const pageUrl = safeUrl(base, url);
  if (pageUrl) page.url = pageUrl;
  if (base) page.isPartOf = { "@id": `${base}/${WEBSITE_ID_SUFFIX}` };
  const list = itemList(items, { origin: base });
  if (list) page.mainEntity = list;
  return page;
}

/**
 * BreadcrumbList：`crumbs` 和页面上的面包屑一一对应（从首页到当前页）。
 * 最后一项是当前页，调用方可以不给 url；其余项没有可用地址时整项丢掉。
 */
export function breadcrumbs(crumbs, { origin }) {
  const kept = [];
  const list = Array.isArray(crumbs) ? crumbs : [];
  list.forEach((crumb, index) => {
    const name = text(crumb?.name, NAME_MAX);
    if (!name) return;
    const url = safeUrl(origin, crumb?.url);
    const isLast = index === list.length - 1;
    if (!url && !isLast) return;
    kept.push({ "@type": "ListItem", position: kept.length + 1, name, ...(url ? { item: url } : {}) });
  });
  if (!kept.length) return null;
  return { "@context": CONTEXT, "@type": "BreadcrumbList", itemListElement: kept };
}

/** 序列化成可放进 HTML 的 `<script type="application/ld+json">`。< > & 和 U+2028/2029 都转义，数据里的 `</script>` 逃不出标签。 */
export function jsonLdScript(...nodes) {
  const live = nodes.filter(Boolean);
  if (!live.length) return "";
  const data = live.length === 1 ? live[0] : live;
  const body = JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
  return `<script type="application/ld+json">${body}</script>`;
}
