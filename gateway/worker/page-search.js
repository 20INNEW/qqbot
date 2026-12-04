// 搜索页 /search?q= 的服务端正文（#1656）。不跑脚本的访问者读到第一页结果，或页面上已有的空状态。
// 浏览器里 React 照旧接管 #root。
//
// 读的是访客同一条 /api/public/search（不带 cookie），所以分组、可见性和脱敏跟页面一致。
// 这次读取带 SEARCH_RENDER_HEADER，不记入 search_zero；浏览器自己的请求仍然记。
// 读不到就发原来的外壳，200。不读 User-Agent。
import { ENTRY_CANONICAL_PATH, ENTRY_ID } from "../lib/entry-permalink.js";
import { link, list, qaPublicText, renderPage, text } from "../lib/page-document.js";
import { qaReadableQuestion } from "../lib/qa-document.js";
import { QA_CANONICAL_PATH, QA_CODE, QA_ID } from "../lib/qa-permalink.js";
import { finishPage, LIST_TIMEOUT_MS, loadPublic } from "./page-render.js";

/** 页面自己的读取。公开 API 入口会剥掉它，访客加了也不算。 */
export const SEARCH_RENDER_HEADER = "x-qqbot-search-render";

const MAX_Q = 120;
// 和 dashboard-ui SearchPage 的 PAGE_SIZE、search-groups 的 SEARCH_PREVIEW 一致。
const PAGE_SIZE = "20";
const INTERVIEW_PREVIEW = 5;
const EMPTY_LEAD = "答案、原始讨论和面经里都没有。";
const EMPTY_NEXT = "换个说法试试。";

const clip = (value, max) => {
  const chars = [...value];
  return chars.length <= max ? value : `${chars.slice(0, max).join("")}…`;
};
const word = (value) => qaPublicText(typeof value === "string" ? value : "");

/** GET /search 且恰好一个可用的 q。没有 q、重复、空白或超过 120 字仍走原来的外壳。 */
export function searchPageRequest(url) {
  if (url.pathname !== "/search") return undefined;
  const values = url.searchParams.getAll("q");
  if (values.length !== 1) return undefined;
  const q = values[0].trim();
  if (!q || [...q].length > MAX_Q) return undefined;
  return { q };
}

/** 公开搜索入口在把请求交给路由之前调用：去掉页面读取标记。 */
export function dropSearchRenderHeader(request) {
  if (!request.headers.has(SEARCH_RENDER_HEADER)) return request;
  const headers = new Headers(request.headers);
  headers.delete(SEARCH_RENDER_HEADER);
  return new Request(request, { headers });
}

/** 搜索页写 HTML 时自己发的那次读取。公开 API 入口会先剥掉这个头。 */
export function isSearchRenderRead(request) {
  return request.headers.get(SEARCH_RENDER_HEADER) === "1";
}

/**
 * 要不要把这次搜索记成零结果（#1505）。页面渲染那一次不算；某一组失败或不是第一页也不算。
 * `page` 是 entries 的页码。三组都给出空的 items 才算零。
 */
export function searchZeroEligible(request, page, entries, qa, interviews) {
  if (isSearchRenderRead(request)) return false;
  const empty = (part) => Array.isArray(part?.items) && part.items.length === 0;
  return request.method === "GET" && page === "1" && empty(entries) && empty(qa) && empty(interviews);
}

function asSection(value) {
  if (!value || typeof value !== "object") return undefined;
  if (Array.isArray(value.items) && Number.isSafeInteger(value.total) && value.total >= 0) return { items: value.items, total: value.total };
  if (typeof value.error === "string") return { error: true };
  return undefined;
}

/** loadPublic 的校验：三组都在，每组是一页或一节失败。多出来的 knowledge 忽略。 */
export function validateSearch(json) {
  if (!json || typeof json !== "object" || Array.isArray(json)) return undefined;
  const out = {};
  for (const key of ["entries", "qa", "interviews"]) {
    const section = asSection(json[key]);
    if (!section) return undefined;
    out[key] = section;
  }
  return out;
}

function entryHref(entry) {
  if (typeof entry?.path === "string" && ENTRY_CANONICAL_PATH.test(entry.path)) return entry.path;
  if (typeof entry?.id === "string" && ENTRY_ID.test(entry.id) && ENTRY_CANONICAL_PATH.test(`/a/${entry.id}`)) return `/a/${entry.id}`;
  return "";
}

function qaHref(item) {
  if (item?.kind !== "qa") return "";
  if (typeof item.path === "string" && QA_CANONICAL_PATH.test(item.path)) return item.path;
  if (typeof item.id === "string" && (QA_CODE.test(item.id) || QA_ID.test(item.id))) return `/qa/${item.id}`;
  return "";
}

function interviewHref(item) {
  if (typeof item?.id !== "string" || !/^[\w-]{1,64}$/.test(item.id)) return "";
  return `/interviews?id=${encodeURIComponent(item.id)}`;
}

function takeRows(items, hrefOf, titleOf, summaryOf) {
  const rows = [];
  for (const item of Array.isArray(items) ? items : []) {
    const href = hrefOf(item);
    const title = clip(titleOf(item), 80);
    if (!href || !title) continue;
    const summary = clip(summaryOf(item), 120);
    rows.push({ href, title, summary });
  }
  return rows;
}

const entryRows = (items) => takeRows(items, entryHref, (entry) => word(entry?.title), (entry) => word(entry?.conclusion));
const qaRows = (items) => takeRows(
  items,
  qaHref,
  (item) => {
    const title = qaReadableQuestion(typeof item?.question?.text === "string" ? item.question.text : "");
    const sub = typeof item?.listSubtitle === "string" ? word(item.listSubtitle) : "";
    return sub ? `${title}（${sub}）` : title;
  },
  (item) => word(item?.answer?.text),
);

function interviewTitle(item) {
  const title = word(item?.title);
  if (title) return title;
  const place = [item?.company, item?.role, item?.round].map(word).filter(Boolean).join(" · ");
  return place || "面试经历";
}

function interviewSummary(item, q) {
  const questions = Array.isArray(item?.questions) ? item.questions.filter((part) => typeof part === "string") : [];
  const needle = q.trim().toLowerCase();
  const hit = needle ? questions.find((part) => part.toLowerCase().includes(needle)) : undefined;
  const experience = Array.isArray(item?.experience) ? item.experience.find((part) => typeof part === "string" && part.trim()) : "";
  return word(hit || questions[0] || experience || "");
}

const interviewRows = (items, q) => takeRows(items, interviewHref, interviewTitle, (item) => interviewSummary(item, q));

function catalogMore(path, q, total, shown, label) {
  if (!(total > shown)) return undefined;
  return { href: `${path}?${new URLSearchParams({ q })}`, label };
}

function groupHtml(label, rows, { more, note } = {}) {
  if (!rows.length) return "";
  const items = rows.map((row) => `${link(row.href, row.title)}${row.summary ? `<p>${text(row.summary)}</p>` : ""}`);
  const tail = `${note ? `<p>${text(note)}</p>` : ""}${more ? `<p>${link(more.href, more.label)}</p>` : ""}`;
  return `<section><h2>${text(label)}</h2>${list(items, { ordered: true })}${tail}</section>`;
}

const isZero = (section) => !section?.error && section.total === 0 && section.items.length === 0;

function searchDocument(shell, { q, data, origin, noindex }) {
  const entries = data.entries.error ? [] : entryRows(data.entries.items);
  const qa = data.qa.error ? [] : qaRows(data.qa.items);
  const interviews = (data.interviews.error ? [] : interviewRows(data.interviews.items, q)).slice(0, INTERVIEW_PREVIEW);
  const zero = isZero(data.entries) && isZero(data.qa) && isZero(data.interviews);
  if (!zero && !entries.length && !qa.length && !interviews.length) return undefined;
  const path = `/search?${new URLSearchParams({ q })}`;
  const canonical = origin ? `${origin}${path}` : path;
  const shown = clip(word(q), 20);
  if (zero) {
    return renderPage(shell, {
      title: `没找到「${shown}」 · 夹夹`,
      description: `${EMPTY_LEAD}${EMPTY_NEXT}`,
      canonical,
      h1: `没找到「${shown}」`,
      body: `<p>${text(EMPTY_LEAD)}</p><p>${text(EMPTY_NEXT)}</p><p>${link("/", "回首页")}</p>`,
      noindex,
      id: "search-ssr",
    });
  }
  const lead = entries[0]?.title || qa[0]?.title || interviews[0]?.title || shown;
  const body = [
    groupHtml("答案", entries, { note: !data.entries.error && data.entries.total > entries.length ? "还有更多答案。" : "" }),
    groupHtml("原始讨论", qa, { more: data.qa.error ? undefined : catalogMore("/discussions", q, data.qa.total, qa.length, "查看全部原始讨论") }),
    groupHtml("面经", interviews, { more: data.interviews.error ? undefined : catalogMore("/interviews", q, data.interviews.total, interviews.length, "查看全部面经") }),
    `<p>${link("/", "回首页")}</p>`,
  ].join("");
  return renderPage(shell, {
    title: `搜索「${clip(word(q), 40)}」 · 夹夹`,
    description: clip(lead, 120),
    canonical,
    h1: `搜索「${clip(word(q), 80)}」`,
    body,
    noindex,
    id: "search-ssr",
  });
}

/**
 * 把第一页搜索结果写进外壳。`shell()` 是 index.html；`load(path)` 读公开接口。
 * 站点没开放、超时、5xx、内容不对：原来的外壳，不报 404。
 */
export async function serveSearchPage(request, query, { load, shell, origin, noindex }) {
  const params = new URLSearchParams({ q: query.q, page: "1", pageSize: PAGE_SIZE });
  const found = await loadPublic(load, `/api/public/search?${params}`, {
    timeoutMs: LIST_TIMEOUT_MS,
    bodyMax: 512 * 1024,
    validate: validateSearch,
  });
  if (found.kind !== "found") return shell();
  return finishPage(request, found, {
    shell,
    build: (html, data) => searchDocument(html, { q: query.q, data, origin, noindex: Boolean(noindex) }),
  });
}
