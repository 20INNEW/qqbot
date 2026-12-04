// 话题文件夹页 /topics、/topics/<slug>、/topics/<slug>/<sub> 的服务端输出（#1366，接手 #535；总方案 #1363）。
// 读访客同一条公开接口：总览读 /api/public/topics，文件夹读 /api/public/topics?id=<slug>（按小节分好组的全部条目， 比 entries?topic=
// 的分页少一轮请求）。条目数以接口为准，这里不重算。
import { ENTRY_CANONICAL_PATH } from "../lib/entry-permalink.js";
import { esc, qaPublicText as publicText, renderPage } from "../lib/page-document.js";
import { finishPage, loadPublic, redirect301 as redirect } from "./page-render.js";

const TOPIC_SLUG = /^[a-z0-9-]{1,40}$/;
const TOPIC_PAGE = /^\/topics(?:\/([a-z0-9-]{1,40})(?:\/([a-z0-9-]{1,40}))?)?$/;
const SOURCE_ID = /^[a-f0-9]{24}$/;
const SHOWN_MAX = 200;
const BLURB_MAX = 120;
const SUFFIX = " · 夹夹";

/** 这个地址是话题页吗：`{ slug, sub }`，总览是两个空串；不是就 undefined。 */
export function parseTopicPage(pathname) {
  const m = TOPIC_PAGE.exec(pathname);
  return m ? { slug: m[1] ?? "", sub: m[2] ?? "" } : undefined;
}

/**
 * 旧链接的规范地址（#535）：`/topics?id=x` → `/topics/x`，其余参数原样带上（文件夹上的 `filter=picks` 仍是它的精华）。
 * `/entries?topic=x` 不在这里：答案库至今用它做文件夹筛选（topicHref），301 会让筛选失效。
 */
export function legacyTopicLocation(url) {
  if (url.pathname !== "/topics") return undefined;
  const ids = url.searchParams.getAll("id");
  if (ids.length !== 1 || !TOPIC_SLUG.test(ids[0])) return undefined;
  const rest = new URLSearchParams(url.search);
  rest.delete("id");
  return `/topics/${ids[0]}${rest.size ? `?${rest}` : ""}`;
}

const clip = (text, max) => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max).join("").replace(/\s+$/, "")}…`;
};
const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);
const word = (value) => (typeof value === "string" ? publicText(value) : "");

function parseOverview(json) {
  if (!Array.isArray(json?.items)) return undefined;
  const items = json.items.filter((t) => typeof t?.slug === "string" && TOPIC_SLUG.test(t.slug) && word(t.name)).map((t) => ({
    slug: t.slug, name: word(t.name), intro: word(t.intro), entryCount: count(t.entryCount),
  }));
  return { items };
}

function parseEntry(e) {
  if (typeof e?.path !== "string" || !ENTRY_CANONICAL_PATH.test(e.path)) return undefined;
  const title = word(e.title);
  if (!title) return undefined;
  const source = (Array.isArray(e.sourceIds) ? e.sourceIds : []).find((id) => typeof id === "string" && SOURCE_ID.test(id));
  return { path: e.path, title, blurb: clip(word(e.conclusion), BLURB_MAX), source };
}

const parseEntries = (list) => (Array.isArray(list) ? list : []).map(parseEntry).filter(Boolean);

function parseFolder(json, slug) {
  const t = json?.items?.[0];
  if (!t || t.id !== slug || !word(t.name) || !Array.isArray(t.steps)) return undefined;
  return {
    slug, name: word(t.name), intro: word(t.intro),
    steps: t.steps.map((s) => ({ name: word(s?.name), slug: typeof s?.slug === "string" && TOPIC_SLUG.test(s.slug) ? s.slug : "", entries: parseEntries(s?.entries) })),
    unstepped: parseEntries(t.unstepped),
  };
}

const link = (href, text) => `<a href="${esc(href)}">${esc(text)}</a>`;
const crumbs = (items) => `<nav aria-label="面包屑">${items.map(([href, text]) => (href ? link(href, text) : esc(text))).join(" › ")}</nav>`;

function entryList(entries) {
  const shown = entries.slice(0, SHOWN_MAX);
  const rows = shown.map((e) => `<li>${link(e.path, e.title)}${e.blurb ? `<p>${esc(e.blurb)}</p>` : ""}${e.source ? `<p>${link(`/qa/${e.source}`, "原始讨论")}</p>` : ""}</li>`);
  return `<ul>${rows.join("")}</ul>${entries.length > shown.length ? `<p>只列出前 ${SHOWN_MAX} 条，共 ${entries.length} 条。</p>` : ""}`;
}

function overviewDocument(data) {
  const total = data.items.reduce((sum, t) => sum + t.entryCount, 0);
  const rows = data.items.map((t) => `<li>${link(`/topics/${t.slug}`, t.name)}（${t.entryCount} 条答案）${t.intro ? `<p>${esc(clip(t.intro, BLURB_MAX))}</p>` : ""}</li>`);
  return {
    title: `话题${SUFFIX}`,
    description: data.items.length ? `夹夹整理的 ${data.items.length} 个话题文件夹，共 ${total} 条答案：${clip(data.items.map((t) => t.name).join("、"), 60)}。` : "夹夹整理的话题文件夹。",
    h1: "话题",
    noindex: data.items.length === 0,
    body: `${crumbs([["/", "首页"], [undefined, "话题"]])}${rows.length ? `<ul>${rows.join("")}</ul>` : "<p>还没有话题文件夹。</p>"}<p>${link("/entries", "全部答案")}</p>`,
  };
}

function folderDocument(folder, step) {
  const total = folder.steps.reduce((sum, s) => sum + s.entries.length, 0) + folder.unstepped.length;
  const trail = [["/", "首页"], ["/topics", "话题"]];
  if (step) {
    const entries = step.entries;
    trail.push([`/topics/${folder.slug}`, folder.name], [undefined, step.name]);
    return {
      title: `${step.name} · ${folder.name} · 话题${SUFFIX}`,
      description: `${folder.name} 的「${step.name}」：${entries.length} 条答案${entries[0] ? `，如 ${clip(entries[0].title, 40)}` : ""}。`,
      h1: step.name,
      noindex: entries.length === 0,
      body: `${crumbs(trail)}${entries.length ? entryList(entries) : "<p>这个小节还没有答案。</p>"}`,
    };
  }
  trail.push([undefined, folder.name]);
  const subs = folder.steps.filter((s) => s.slug);
  let body = `${crumbs(trail)}${folder.intro ? `<p>${esc(folder.intro)}</p>` : ""}`;
  if (subs.length) body += `<h2>小节</h2><ul>${subs.map((s) => `<li>${link(`/topics/${folder.slug}/${s.slug}`, s.name)}（${s.entries.length} 条）</li>`).join("")}</ul>`;
  for (const s of folder.steps) if (s.entries.length) body += `<h2>${esc(s.name)}</h2>${entryList(s.entries)}`;
  if (folder.unstepped.length) body += `<h2>${folder.steps.some((s) => s.entries.length) ? "其他" : "答案"}</h2>${entryList(folder.unstepped)}`;
  if (!total) body += "<p>这个文件夹还没有答案。</p>";
  return {
    title: `${folder.name} · 话题${SUFFIX}`,
    description: clip(folder.intro ? `${folder.intro}（${total} 条答案）` : `${folder.name}：${total} 条答案。`, 160),
    h1: folder.name,
    noindex: total === 0,
    body,
  };
}

/**
 * /topics 总览、/topics/<slug>、/topics/<slug>/<sub>。带查询串的地址（`?filter=picks`、`?q=`）内容不同，原来的外壳照发。
 * 文件夹或小节不存在：外壳照发，状态码 404。读不到：原来的外壳，200。
 * `shell()` 返回 index.html 的响应；`origin` 是站点 https 源，可以为空；`noindex` 来自 staging。
 */
export async function serveTopicPage(request, { load, shell, origin, noindex }) {
  const url = new URL(request.url);
  const legacy = legacyTopicLocation(url);
  if (legacy) return redirect(request, legacy);
  const page = parseTopicPage(url.pathname);
  if (!page || url.search) return shell();
  const build = (document) => (shellHtml, data) => {
    const doc = document(data);
    return renderPage(shellHtml, { ...doc, canonical: origin ? `${origin}${url.pathname}` : url.pathname, noindex: doc.noindex || Boolean(noindex) });
  };
  if (!page.slug) {
    const found = await loadPublic(load, "/api/public/topics", { validate: parseOverview });
    return finishPage(request, found, { shell, build: build(overviewDocument) });
  }
  const found = await loadPublic(load, `/api/public/topics?id=${page.slug}`, { validate: (json) => parseFolder(json, page.slug) });
  if (found.kind === "found" && page.sub) {
    const step = found.data.steps.find((s) => s.slug === page.sub);
    if (!step) return finishPage(request, { kind: "missing" }, { shell, build: () => undefined });
    return finishPage(request, found, { shell, build: build((folder) => folderDocument(folder, step)) });
  }
  return finishPage(request, found, { shell, build: build((folder) => folderDocument(folder)) });
}
