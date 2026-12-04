// 公开页的 Markdown 版本（#1369）。同一个页面两种格式：`Accept: text/markdown`（权重高于 text/html）
// 或规范路径后加 `.md`。/qa/ 和 /a/ 的读取、三态和脱敏与 HTML 同一套（qa-page.js / entry-page.js 的 lookup）。
// /a/ 的 HTML 对超时多试一次（#1695，serveEntryPage）；这里仍是 lookup 的默认单次读取，读不到已经是 503。
// 文字由 gateway/lib/page-markdown.js 和 HTML 共用。/mcp 的文字在 lib/mcp-intro.js，和介绍页 HTML 同一份（#1621）。
// 不读 User-Agent。新页面在 TARGETS 里加一行登记。
import { isCanonicalQaPath, parseQaPermalink } from "../lib/qa-permalink.js";
import { parseEntryPermalink } from "../lib/entry-permalink.js";
import { qaPublicText } from "../lib/qa-document.js";
import { entryMarkdown, prefersMarkdown, qaMarkdown, stripMarkdownSuffix } from "../lib/page-markdown.js";
import { MCP_PATH, mcpMarkdown } from "../lib/mcp-intro.js";
import { lookupQa } from "./qa-page.js";
import { lookupEntry, samePath } from "./entry-page.js";

export { prefersMarkdown };

const plain = (status, body, extra = {}) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", vary: "Accept", ...extra } });

/** 每类页面：认出路径、读数据、给出规范路径和 Markdown。`found` 为 undefined 表示页面没有可公开的内容（按 404）。 */
const TARGETS = [
  {
    match: (path) => parseQaPermalink(path),
    lookup: (m, load) => lookupQa(m.code, load),
    canonical: (f) => f.item.path,
    isCanonical: (url, f) => isCanonicalQaPath(url.pathname, url.search, f.item.path),
    // 低信息问答的 HTML 是 noindex，Markdown 版本也要 noindex，否则 .md 会被单独收录。
    noindex: (f) => f.item.lowInfo === true,
    render: (f, href) => (qaPublicText(f.item.question.text) || qaPublicText(f.item.answer.text) ? qaMarkdown(f.item.question.text, f.item.answer.text, href) : undefined),
  },
  {
    match: (path) => parseEntryPermalink(path),
    lookup: (m, load) => lookupEntry(m.id, load),
    canonical: (f) => f.entry.path,
    isCanonical: (url, f) => samePath(url, f.entry.path),
    render: (f, href, absolute) => entryMarkdown(f.entry, href, absolute),
  },
  {
    // #1621: /mcp 介绍页。没有用户内容，不查公开投影；MCP 关掉时和 HTML 一样不存在。
    match: (path) => (path === MCP_PATH ? { path } : undefined),
    lookup: (_m, _load, ctx) => (ctx?.mcp ? { kind: "found" } : { kind: "missing" }),
    canonical: () => MCP_PATH,
    isCanonical: (url) => url.pathname === MCP_PATH && url.search === "",
    render: (_f, href) => mcpMarkdown(href),
  },
];

/** 请求要的是不是 Markdown 版本的页面：已登记的路径，加上 `.md` 或 Accept 偏好。不是就返回 undefined。 */
export function markdownRequest(request) {
  if (!["GET", "HEAD"].includes(request.method)) return undefined;
  const url = new URL(request.url);
  const bare = stripMarkdownSuffix(url.pathname);
  const wants = bare !== undefined || prefersMarkdown(request.headers.get("accept"));
  if (!wants) return undefined;
  const path = bare ?? url.pathname;
  for (const target of TARGETS) {
    const m = target.match(path);
    if (m) return { target, m, explicit: bare !== undefined, path };
  }
  return undefined;
}

/**
 * found：200，`text/markdown`，`Vary: Accept`，`Link: <规范 HTML 地址>; rel="canonical"`。
 * 地址不是规范的（短名不对、带查询串）：301 到规范地址（显式 `.md` 的保留 `.md`）。
 * 不存在或已撤下，或公开文字去掉联系方式后是空的：404 `text/plain`。读不到：503，不误报 404。
 * `origin` 是站点 https 源，可以为空；链接一律绝对，为空时用请求自己的源。
 */
export async function serveMarkdownPage(request, hit, options) {
  const { load, origin } = options;
  const url = new URL(request.url);
  const base = origin || url.origin;
  const { target, m, explicit } = hit;
  const found = await target.lookup(m, load, { mcp: options.mcp === true });
  if (found.kind === "missing") return plain(404, request.method === "HEAD" ? null : "not found");
  if (found.kind !== "found") return plain(503, request.method === "HEAD" ? null : "unavailable", { "retry-after": "30" });
  const canonical = target.canonical(found);
  const suffix = explicit ? ".md" : "";
  if (!target.isCanonical({ pathname: hit.path, search: url.search, origin: url.origin }, found)) {
    return new Response(request.method === "HEAD" ? null : "", { status: 301, headers: { "content-type": "text/plain; charset=utf-8", vary: "Accept", Location: `${canonical}${suffix}` } });
  }
  const href = `${base}${canonical}`;
  const body = target.render(found, href, (path) => `${base}${path}`);
  if (body === undefined) return plain(404, request.method === "HEAD" ? null : "not found");
  return new Response(request.method === "HEAD" ? null : body, {
    status: 200,
    headers: {
      "content-type": "text/markdown; charset=utf-8", vary: "Accept", link: `<${href}>; rel="canonical"`,
      ...(target.noindex?.(found) ? { "x-robots-tag": "noindex" } : {}),
    },
  });
}
