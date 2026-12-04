// 列表页的服务端正文（#1365，总 issue #1363 的切片 2）：首页 `/`、知识库 `/entries`、问答列表 `/discussions`。
// 不跑脚本的访问者（agent、爬虫、链接预览、curl）读到标题、摘要、可点的链接和分页链接。浏览器里 React 照旧接管 `#root`。
//
// 读访客同一条公开接口（不带 cookie），所以撤回的、访客看不到的内容这里也没有；
// 文字一律先过 qaPublicText；不读 User-Agent，同一个 URL 同样的输出。读不到（超时、5xx、内容不对、页码越界）：原来的外壳，200。
// 答案页 /a/ 读不到改成 503（#1695）。列表页仍发外壳。
// 共用模块（#1364 的 renderPage / loadPublic）合并后，下面的 `read` 和 `applyQaDocument` 换成它们，页面内容不变。
import { ENTRY_CANONICAL_PATH } from "../lib/entry-permalink.js";
import { QA_CANONICAL_PATH } from "../lib/qa-permalink.js";
import { applyQaDocument, qaPublicText, qaReadableQuestion } from "../lib/qa-document.js";

const READ_MS = 1_200;
const BODY_MAX = 512 * 1024;
const MAX_PAGE = 10_000;
const SLUG = /^[a-z0-9-]{1,40}$/;

const HOME_TITLE = "夹夹 · Agent 工程踩坑问答";
const HOME_DESCRIPTION = "做 agent 的工程师在群里真实讨论，夹夹整理成能搜的答案，每条都能回到原话。";
const HOME_ENTRIES = 12;

/** 每个列表页：路径、读哪条接口、一页几条。条数和前端 LibraryPage / QaPage 的 PAGE_SIZE 一致。 */
const LISTS = {
  "/entries": { size: 24, label: "答案", h1: "全部答案", description: "夹夹从群里的真实讨论中整理出来的答案，每条都能回到原始讨论。" },
  "/discussions": { size: 20, label: "原始讨论", h1: "原始讨论", description: "群友向夹夹提的问题和夹夹的回答，按时间从新到旧。" },
};

export const LIST_PAGE_PATHS = new Set(["/", ...Object.keys(LISTS)]);

/** 这个请求要不要由列表页处理：GET，路径是三个之一，查询串为空或只有一个合法的 `page`。带筛选、`id` 的地址仍然是原来的外壳。 */
export function listPageRequest(url) {
  if (!LIST_PAGE_PATHS.has(url.pathname)) return undefined;
  const keys = [...url.searchParams.keys()];
  if (!keys.length) return { path: url.pathname, page: 1 };
  if (keys.length !== 1 || keys[0] !== "page" || url.pathname === "/") return undefined;
  const raw = url.searchParams.get("page");
  if (!/^[1-9]\d{0,4}$/.test(raw) || Number(raw) > MAX_PAGE) return undefined;
  return { path: url.pathname, page: Number(raw) };
}

/** 读一条公开接口；超时、非 200、太大、不是 JSON 都是 undefined。 */
async function read(load, path) {
  let timer;
  try {
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), READ_MS); });
    const res = await Promise.race([load(path), timeout]);
    if (!res) return undefined;
    if (res.status !== 200) { await res.body?.cancel?.(); return undefined; }
    const raw = await res.text();
    if (raw.length > BODY_MAX) return undefined;
    const body = JSON.parse(raw);
    return body && typeof body === "object" && Array.isArray(body.items) ? body : undefined;
  } catch { return undefined; }
  finally { clearTimeout(timer); }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clip = (text, max) => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max).join("").replace(/\s+$/, "")}…`;
};
const text = (value) => (typeof value === "string" ? qaPublicText(value) : "");

const WRAP = 'style="max-width:48rem;margin:2rem auto;padding:0 1.25rem;font:18px/1.7 sans-serif;color:#1c1915"';

function entryRows(items) {
  const rows = [];
  for (const entry of items) {
    if (!entry || typeof entry !== "object") continue;
    const title = text(entry.title);
    // 没有 path 的源站（早于 #794）和前端一样退回 /a/<id>。
    const href = typeof entry.path === "string" ? entry.path : typeof entry.id === "string" ? `/a/${entry.id}` : "";
    if (!title || !ENTRY_CANONICAL_PATH.test(href)) continue;
    rows.push({ href, title: clip(title, 80), summary: clip(text(entry.conclusion), 120) });
  }
  return rows;
}

/** 问答：没有可读提问、地址不规范、`lowInfo`（无上下文的提问、寒暄、只在澄清的回答、有实词的上文追问，#1338 / #1642 / #1655）的都不列。 */
function qaRows(items) {
  const rows = [];
  for (const item of items) {
    if (item?.kind !== "qa" || item.lowInfo === true || typeof item.path !== "string" || !QA_CANONICAL_PATH.test(item.path)) continue;
    const title = qaReadableQuestion(typeof item.question?.text === "string" ? item.question.text : "");
    if (!title) continue;
    rows.push({ href: item.path, title: clip(title, 80), summary: clip(text(item.answer?.text), 120) });
  }
  return rows;
}

const list = (rows) => `<ol>${rows.map((r) => `<li><a href="${esc(r.href)}">${esc(r.title)}</a>${r.summary ? `<p>${esc(r.summary)}</p>` : ""}</li>`).join("")}</ol>`;

function pager(path, page, pages) {
  const href = (n) => (n === 1 ? path : `${path}?page=${n}`);
  const links = [];
  if (page > 1) links.push(`<a rel="prev" href="${esc(href(page - 1))}">上一页</a>`);
  links.push(`<span>第 ${page} / ${pages} 页</span>`);
  if (page < pages) links.push(`<a rel="next" href="${esc(href(page + 1))}">下一页</a>`);
  return `<nav aria-label="分页">${links.join(" ")}</nav>`;
}

function topicRows(items) {
  const rows = [];
  for (const topic of items) {
    if (!topic || typeof topic !== "object") continue;
    const name = text(topic.name);
    if (!name || typeof topic.slug !== "string" || !SLUG.test(topic.slug) || !(Number(topic.entryCount) > 0)) continue;
    rows.push({ href: `/topics/${topic.slug}`, name: clip(name, 40), intro: clip(text(topic.intro), 80), count: Math.floor(Number(topic.entryCount)) });
  }
  return rows;
}

function listDocument({ path, page, spec, rows, total, origin }) {
  const pages = Math.max(1, Math.ceil(total / spec.size));
  const canonicalPath = page === 1 ? path : `${path}?page=${page}`;
  const heading = page === 1 ? spec.h1 : `${spec.h1}（第 ${page} 页）`;
  const body = rows.length
    ? `${list(rows)}${pages > 1 ? pager(path, page, pages) : ""}`
    : `<p>${total ? "这一页暂时没有可列出的内容。" : `还没有公开的${spec.label}。`}</p>`;
  return {
    title: `${page === 1 ? spec.label : `${spec.label}（第 ${page} 页）`} · 夹夹`,
    description: spec.description,
    canonical: origin ? `${origin}${canonicalPath}` : canonicalPath,
    article: `<main id="list-ssr" ${WRAP}><h1 style="font-size:1.6rem;line-height:1.35">${esc(heading)}</h1>${body}<p><a href="/">回首页</a></p></main>`,
    ogType: "website",
  };
}

function homeDocument({ entries, topics, origin }) {
  const topicList = topics.length
    ? `<h2>按专题看</h2><ul>${topics.map((t) => `<li><a href="${esc(t.href)}">${esc(t.name)}</a>（${t.count} 条答案）${t.intro ? `<p>${esc(t.intro)}</p>` : ""}</li>`).join("")}</ul><p><a href="/topics">看全部话题</a></p>`
    : "";
  const latest = entries.length
    ? `<h2>最近更新</h2>${list(entries)}<p><a href="/entries">看全部答案</a> · <a href="/discussions">看原始讨论</a></p>`
    : `<p>还没有公开的答案。</p><p><a href="/discussions">看原始讨论</a></p>`;
  return {
    title: HOME_TITLE,
    description: HOME_DESCRIPTION,
    canonical: origin ? `${origin}/` : "/",
    article: `<main id="list-ssr" ${WRAP}><h1 style="font-size:1.6rem;line-height:1.35">做 agent 卡住的时候，先来看有没有人问过。</h1><p>${esc(HOME_DESCRIPTION)}</p>${topicList}${latest}</main>`,
    ogType: "website",
  };
}

/**
 * 用外壳响应加上列表正文。`req` 来自 listPageRequest；`shell()` 返回 index.html 的响应；`load(path)` 读公开接口。
 * 任何一步读不到都返回原来的外壳（200），不报错、不猜。
 */
export async function serveListPage(request, req, { load, shell, origin, noindex }) {
  const res = await shell();
  if (request.method !== "GET" || res.status !== 200) return res;
  let doc;
  if (req.path === "/") {
    // 首页的话题入口读不到只是少一块；答案读不到就回退。两条接口并行读，各自一次。
    const [picks, topics] = await Promise.all([
      read(load, `/api/public/entries?page=1&pageSize=${HOME_ENTRIES}`),
      read(load, "/api/public/topics"),
    ]);
    if (!picks) return res;
    doc = homeDocument({ entries: entryRows(picks.items), topics: topicRows(topics?.items ?? []), origin });
  } else {
    const spec = LISTS[req.path];
    const query = req.path === "/entries"
      ? `/api/public/entries?page=${req.page}&pageSize=${spec.size}`
      : `/api/public/conversations?page=${req.page}&pageSize=${spec.size}&view=qa`;
    const data = await read(load, query);
    const total = Number(data?.total);
    if (!data || !Number.isSafeInteger(total) || total < 0) return res;
    // 越界的页码（下一页不存在、没有数据却要第 2 页）不写正文，也不报 404。
    if (req.page > Math.max(1, Math.ceil(total / spec.size))) return res;
    const rows = req.path === "/entries" ? entryRows(data.items) : qaRows(data.items);
    doc = listDocument({ path: req.path, page: req.page, spec, rows, total, origin });
  }
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  return new Response(applyQaDocument(await res.text(), { ...doc, noindex: Boolean(noindex) }), { status: res.status, headers });
}
