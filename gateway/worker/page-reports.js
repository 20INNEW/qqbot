// 公开页服务端输出，切片 4（#1367，总 issue #1363）：/trends、/reports、/interviews。
// 同一套做法：读访客同一条公开接口，把标题、描述、canonical、h1 和列表写进 SPA 外壳的 #root；不读 User-Agent。
// 读不到（超时、5xx、内容不对）发原来的外壳，状态码 200，不误报。
// 切片 1（#1364）合入后，lookupList 换成 page-render.js 的 loadPublic、pageArticle 换成 renderPage，签名不变，谁后合谁 rebase。
import { applyQaDocument, qaPublicText } from "../lib/qa-document.js";
import { link, list, renderPage, text as safeText } from "../lib/page-document.js";
import { parseReportPath, REPORT_PUBLIC_ID, reportPath, reportPublicId } from "../lib/report-permalink.js";
import { DETAIL_TIMEOUT_MS, loadPublic, missingResponse, redirect301 } from "./page-render.js";

const LOOKUP_MS = 1_200;
const BODY_MAX = 256 * 1024;
const RECENT_DAYS = 14;

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** 读一条公开接口的 JSON。found：200 且是对象；missing：404；unknown：超时、5xx、不是 JSON 或太大。 */
export async function lookupList(load, path, { timeoutMs = LOOKUP_MS } = {}) {
  let timer;
  try {
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), timeoutMs); });
    const res = await Promise.race([load(path), timeout]);
    if (!res) return { kind: "unknown" };
    if (res.status === 404) { await res.body?.cancel?.(); return { kind: "missing" }; }
    if (res.status !== 200) { await res.body?.cancel?.(); return { kind: "unknown" }; }
    const raw = await res.text();
    if (raw.length > BODY_MAX) return { kind: "unknown" };
    const body = JSON.parse(raw);
    return body && typeof body === "object" && !Array.isArray(body) ? { kind: "found", body } : { kind: "unknown" };
  } catch { return { kind: "unknown" }; }
  finally { clearTimeout(timer); }
}

const NAV = [["/", "首页"], ["/entries", "全部答案"], ["/discussions", "讨论"], ["/topics", "话题"], ["/interviews", "面经"], ["/reports", "周报"], ["/about", "关于夹夹"]];
const STYLE = "max-width:40rem;margin:2rem auto;padding:0 1.25rem;font:18px/1.7 sans-serif;color:#1c1915";

/** 页面正文：一个 h1、一句导语、若干段。`html` 由调用方用 esc 拼好；站内导航放在最后，当前页不列。 */
export function pageArticle({ id, h1, lead, html, path }) {
  const nav = NAV.filter(([href]) => href !== path).map(([href, label]) => `<li><a href="${href}">${esc(label)}</a></li>`).join("");
  return `<article id="${id}" style="${STYLE}"><h1 style="font-size:1.6rem;line-height:1.35">${esc(h1)}</h1><p>${esc(lead)}</p>${html}<nav aria-label="站内导航"><ul>${nav}</ul></nav></article>`;
}

const text = (value, max) => {
  const plain = qaPublicText(typeof value === "string" ? value : "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...plain];
  return max && chars.length > max ? `${chars.slice(0, max).join("").replace(/\s+$/, "")}…` : plain;
};
export { text as publicLine };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (value) => (typeof value === "string" && DAY.test(value) ? value : "");

/** /trends：总数加最近若干天。没有任何公开消息时如实说没有。 */
export function trendsDocument(stats) {
  const user = Number(stats?.totalUser), bot = Number(stats?.totalBot), speakers = Number(stats?.activeSpeakers);
  if (![user, bot, speakers].every(Number.isFinite) || !Array.isArray(stats?.dailyTrend)) return undefined;
  const empty = user + bot === 0;
  const days = stats.dailyTrend.filter((d) => day(d?.date) && Number.isFinite(Number(d.user)) && Number.isFinite(Number(d.bot))).slice(-RECENT_DAYS).reverse();
  const lead = "只统计已经公开的记录，不代表群聊的全部。按北京时间自然日聚合。";
  const description = empty ? "还没有已公开的讨论记录，趋势暂时没有数据。" : `已公开 ${user} 条群友消息、${bot} 条夹夹的回答，${speakers} 位群友参与过；附最近 ${days.length} 天的每日数量。`;
  const html = empty
    ? "<p>还没有已公开的讨论记录。</p>"
    : `<h2>总数</h2><ul><li>群友提问与讨论：${user}</li><li>夹夹的回答：${bot}</li><li>参与过的群友：${speakers}</li></ul>`
      + (days.length ? `<h2>最近 ${days.length} 天</h2><ul>${days.map((d) => `<li>${esc(d.date)}：群友 ${Number(d.user)}，夹夹 ${Number(d.bot)}</li>`).join("")}</ul>` : "");
  return { path: "/trends", title: "讨论趋势 · 夹夹", description, article: { id: "trends-ssr", h1: "讨论趋势", lead, html } };
}

/** /reports：最近的周报，标题、摘要和链接。 */
export function reportsDocument(body) {
  if (!Array.isArray(body?.items)) return undefined;
  const items = body.items.filter((r) => r && typeof r.id === "string" && r.id && day(r.from) && day(r.to));
  const lead = "每周的讨论摘要，每一条都能回到原始讨论。";
  const rows = items.map((r) => ({
    href: reportPath(reportPublicId(r)) || `/reports?id=${encodeURIComponent(r.id)}`,
    heading: `周报 · ${r.from.slice(5)} – ${r.to.slice(5)}`,
    summary: text(typeof r.digest?.overview === "string" ? r.digest.overview : r.content, 110),
  }));
  const description = rows.length ? `最近的周报：${rows.slice(0, 3).map((r) => r.heading).join("、")}。${rows[0].summary}`.slice(0, 160) : "暂无已公开的周报，周报生成并审核通过后会出现在这里。";
  const html = rows.length
    ? `<ul>${rows.map((r) => `<li><a href="${esc(r.href)}">${esc(r.heading)}</a>${r.summary ? `<p>${esc(r.summary)}</p>` : ""}</li>`).join("")}</ul>`
    : "<p>暂无已公开的周报。周报生成后会自动审核，通过后出现在这里。</p>";
  return { path: "/reports", title: "周报 · 夹夹", description, article: { id: "reports-ssr", h1: "周报", lead, html } };
}

/** /interviews：最近的面经，公司、岗位、轮次和第一道题。 */
export function interviewsDocument(body) {
  if (!Array.isArray(body?.items)) return undefined;
  const items = body.items.filter((i) => i && typeof i.id === "string" && i.id);
  const lead = "群友投稿，自动整理和审核后公开。未知的信息不补写，审核也不等于事实核验。";
  const rows = items.map((i) => {
    const meta = [i.company, i.role, i.round, day(i.date)].map((v) => text(v, 40)).filter(Boolean).join(" · ");
    const first = Array.isArray(i.questions) ? text(i.questions[0], 90) : "";
    return { href: `/interviews?id=${encodeURIComponent(i.id)}`, title: text(i.title, 60) || meta || "面经", meta, first };
  });
  const total = Number.isSafeInteger(body.total) && body.total >= rows.length ? body.total : rows.length;
  const description = rows.length ? `已公开 ${total} 篇面经，最近的：${rows.slice(0, 3).map((r) => r.title).join("、")}。`.slice(0, 160) : "暂无已公开的面经，群友投稿并审核通过后会出现在这里。";
  // #1697：空列表写清投稿触发词、已有的隐私说明，并指向求职话题。投稿和审核流程不在这里。
  const html = rows.length
    ? `<ul>${rows.map((r) => `<li><a href="${esc(r.href)}">${esc(r.title)}</a>${r.meta && r.meta !== r.title ? `<p>${esc(r.meta)}</p>` : ""}${r.first ? `<p>${esc(r.first)}</p>` : ""}</li>`).join("")}</ul>`
    : `<p>暂无已公开的面经。想投稿？在群里发「投稿公开面经：」加上正文。未知的信息不补写。</p><p>找面试经验可以先看${link("/topics/career-learning", "求职与学习")}。</p>`;
  return { path: "/interviews", title: "面经 · 夹夹", description, article: { id: "interviews-ssr", h1: "面经", lead, html } };
}

/** 把一页的文档写进外壳。`doc` 为 undefined（读不到）时原样返回外壳。 */
export async function applyListPage(request, { shell, origin, noindex }, doc) {
  const res = await shell();
  if (!doc || request.method !== "GET" || res.status !== 200) return res;
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  const html = await res.text();
  // 外壳里没有空的 #root（旧构建、别的外壳）就不写：这几页的正文只替换 #root，不往别处塞。
  if (!/<div id="root">\s*<\/div>/.test(html)) return new Response(html, { status: res.status, headers: res.headers });
  const canonical = origin ? `${origin}${doc.path}` : doc.path;
  const article = pageArticle({ ...doc.article, path: doc.path });
  return new Response(applyQaDocument(html, { title: doc.title, description: doc.description, canonical, article, noindex: Boolean(noindex), ogType: "website" }), { status: res.status, headers });
}

const SOURCES = {
  "/trends": ["/api/public/stats", trendsDocument],
  "/reports": [`/api/public/reports?${new URLSearchParams({ page: "1", pageSize: "15", kind: "weekly" })}`, reportsDocument],
  "/interviews": ["/api/public/interviews?page=1", interviewsDocument],
};

export const REPORT_PAGE_PATHS = Object.keys(SOURCES);

/**
 * 面经的 `?id=` 不做服务端输出：交回客户端渲染，发原外壳，这样 title、canonical、h1 不会是列表的。
 * id 不存在时仍然 404（外壳照发），读不到时 200。报告的 `?id=` 改走 redirectReportQuery（#1672）。
 */
async function serveDetailPage(request, deps, api) {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  const found = await lookupList(deps.load, `${api}?${new URLSearchParams({ id })}`);
  const res = await deps.shell();
  const gone = found.kind === "missing" || (found.kind === "found" && Array.isArray(found.body.items) && found.body.items.length === 0);
  return gone ? missingResponse(res) : res;
}

const DETAIL_API = { "/reports": "/api/public/reports", "/interviews": "/api/public/interviews" };

/** `shell()` 返回 index.html 的响应；`origin` 是站点 https 源，可以为空。 */
export async function serveReportsPage(request, deps) {
  const url = new URL(request.url);
  const path = url.pathname;
  const [api, build] = SOURCES[path] ?? [];
  if (!api) return deps.shell();
  if (path === "/reports" && url.searchParams.has("id")) return redirectReportQuery(request, deps);
  if (DETAIL_API[path] && url.searchParams.has("id")) return serveDetailPage(request, deps, DETAIL_API[path]);
  const found = request.method === "GET" ? await lookupList(deps.load, api) : { kind: "unknown" };
  return applyListPage(request, deps, found.kind === "found" ? build(found.body) : undefined);
}

/** `/` 或 `/index.html` 上旧的 `?view=reports&id=`。只有单独一个 id 才跳；别的查询保持原样。 */
export function legacyReportId(url) {
  if (url.pathname !== "/" && url.pathname !== "/index.html") return "";
  if (url.searchParams.get("view") !== "reports") return "";
  const ids = url.searchParams.getAll("id");
  return ids.length === 1 ? ids[0] : "";
}

function reportHeading(item) {
  const from = day(item?.from), to = day(item?.to), date = day(item?.date);
  if (item?.kind === "weekly" && from && to) return `周报 · ${from.slice(5)} – ${to.slice(5)}`;
  const shown = date || to || from;
  if (!shown) return item?.kind === "daily" ? "日报" : "周报";
  const [, month, dayOfMonth] = shown.split("-");
  return `${Number(month)} 月 ${Number(dayOfMonth)} 日 · ${item?.kind === "daily" ? "日报" : "周报"}`;
}

/** 外壳里的报告正文：概述和条目，没有小报就用正文。文字都过 qaPublicText；客户端 ReportsPage 负责带样式的完整页面。 */
export function reportDetailDoc(item) {
  const id = reportPublicId(item);
  const path = reportPath(id);
  if (!path) return undefined;
  const h1 = reportHeading(item);
  const overview = typeof item?.digest?.overview === "string" ? item.digest.overview.trim() : "";
  const rows = (Array.isArray(item?.digest?.items) ? item.digest.items : []).map((row) => {
    const title = typeof row?.title === "string" ? row.title.trim() : "";
    if (!title) return "";
    const href = typeof row?.discussionUrl === "string" ? row.discussionUrl : "";
    const reason = typeof row?.reason === "string" && row.reason.trim() ? `<p>${safeText(row.reason)}</p>` : "";
    return `${link(href, title)}${reason}`;
  }).filter(Boolean);
  let body = "";
  if (overview || rows.length) body = `${overview ? `<p>${safeText(overview)}</p>` : ""}${list(rows, { ordered: true })}`;
  else if (typeof item?.content === "string" && item.content.trim()) {
    body = item.content.split(/\n{2,}/).map((part) => text(part)).filter(Boolean).map((part) => `<p>${esc(part)}</p>`).join("");
  }
  const description = text(overview || (typeof item?.content === "string" ? item.content : ""), 120) || h1;
  return { path, title: `${h1} · 夹夹`, description, h1, body };
}

function oneReport(body) {
  if (!body || typeof body !== "object" || !Array.isArray(body.items)) return undefined;
  if (body.items.length === 0) return null;
  const item = body.items[0];
  return item && typeof item === "object" ? item : undefined;
}

async function loadReport(load, id) {
  const found = await loadPublic(load, `/api/public/reports?${new URLSearchParams({ id })}`, { timeoutMs: DETAIL_TIMEOUT_MS, validate: (body) => body });
  if (found.kind !== "found") return found;
  const item = oneReport(found.data);
  if (item === undefined) return { kind: "unknown" };
  if (item === null) return { kind: "missing" };
  return { kind: "found", item };
}

async function redirectReportId(request, deps, id, missingIs404) {
  if (REPORT_PUBLIC_ID.test(id)) return redirect301(request, reportPath(id));
  const found = await loadReport(deps.load, id);
  if (found.kind === "found") {
    const path = reportPath(reportPublicId(found.item));
    if (path) return redirect301(request, path);
  }
  if (found.kind === "missing" && missingIs404) return missingResponse(await deps.shell());
  return deps.shell();
}

/** `/reports?id=`：publicId 或能解析出 publicId 的哈希，301 到规范地址。不存在的哈希仍是 404。 */
export async function redirectReportQuery(request, deps) {
  const ids = new URL(request.url).searchParams.getAll("id");
  if (ids.length !== 1) return deps.shell();
  return redirectReportId(request, deps, ids[0], true);
}

/** `/?view=reports&id=` 和 `/index.html?view=reports&id=`。解析不到时保持原来的外壳，不改成 404。 */
export async function redirectLegacyReport(request, deps) {
  const id = legacyReportId(new URL(request.url));
  if (!id) return deps.shell();
  return redirectReportId(request, deps, id, false);
}

/**
 * `/reports/<publicId>`。找到：外壳里写标题、描述、canonical、一个 h1 和脱敏正文。
 * 不存在：外壳照发，404。读不到：原外壳，200。不看 User-Agent。
 */
export async function serveReportPermalink(request, deps) {
  const url = new URL(request.url);
  const id = parseReportPath(url.pathname);
  if (!id) return deps.shell();
  const found = await loadReport(deps.load, id);
  const res = await deps.shell();
  if (found.kind === "missing") return missingResponse(res);
  if (found.kind !== "found" || request.method !== "GET" || res.status !== 200) return res;
  const doc = reportDetailDoc(found.item);
  if (!doc || doc.path !== url.pathname) return missingResponse(res);
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  const html = await res.text();
  if (!/<div id="root">\s*<\/div>/.test(html)) return new Response(html, { status: res.status, headers: res.headers });
  const canonical = deps.origin ? `${deps.origin}${doc.path}` : doc.path;
  return new Response(renderPage(html, {
    title: doc.title, description: doc.description, canonical, h1: doc.h1, body: doc.body, noindex: Boolean(deps.noindex), id: "report-ssr",
  }), { status: res.status, headers });
}
