// 问答规范地址 /qa/<短编号>-<短名>，公开投影这一组在 Worker 时（#860）。
// 和答案页（entry-page.js）同一种写法：读访客同一条公开接口 `/api/public/conversations?id=<短编号>`，
// 不带访客 cookie。规范路径用接口里的 `path`，也就是 qaCanonicalPath 的结果，这里不再算短名。
import { QA_CANONICAL_PATH, isCanonicalQaPath, parseQaPermalink } from "../lib/qa-permalink.js";
import { applyQaDocument, qaDocument, qaPublicText } from "../lib/qa-document.js";
import { qaGeo } from "../lib/geo-jsonld.js";
import { documentResponse, loadPublic, missingResponse, redirect301 as redirect } from "./page-render.js";

import { CACHEABLE_MARK } from "./html-edge-cache.js";

const LOOKUP_MS = 3_000;
const BODY_MAX = 256 * 1024;

/**
 * found：公开的问答；missing：接口用 JSON 404 说不存在、不公开或公开内容已关闭；
 * unknown：超时、5xx、429 或内容不对，按原来的外壳处理，不误报 404（#791）。读取走 page-render.js 的 loadPublic。
 */
export async function lookupQa(code, load) {
  const found = await loadPublic(load, `/api/public/conversations?id=${code}`, {
    timeoutMs: LOOKUP_MS,
    bodyMax: BODY_MAX,
    missingNeedsJson: true,
    validate: (json) => {
      const item = json?.items?.[0];
      if (!item) return undefined;
      // A unique prefix of a standalone message (#1676). The page 301s to /discussions?id=<full>.
      if (item.kind === "standalone" && typeof item.id === "string" && item.id.startsWith(code) && item.id.length > code.length) return item;
      if (item.kind !== "qa" || typeof item.path !== "string") return undefined;
      if (!QA_CANONICAL_PATH.test(item.path)) return undefined;
      // Stored short code, or a unique prefix of the message id when the stored code is longer.
      const prefixed = typeof item.id === "string" && item.id.startsWith(code) && item.id.length > code.length;
      if (item.code !== code && !prefixed) return undefined;
      if (item.code === code && !item.path.startsWith(`/qa/${code}-`)) return undefined;
      if (typeof item.question?.text !== "string" || typeof item.answer?.text !== "string") return undefined;
      return item;
    },
  });
  return found.kind === "found" ? { kind: "found", item: found.data } : found;
}

const RELATED_MS = 800;

/** 同话题的公开问答，给页面底部的相关链接用。没有话题、读不到、超时都返回空，不影响正文（#1368）。 */
export async function loadRelated(topic, load) {
  const slug = typeof topic?.slug === "string" ? topic.slug : topic?.id;
  if (typeof slug !== "string" || !/^[a-z0-9-]{1,40}$/.test(slug)) return [];
  const found = await loadPublic(load, `/api/public/conversations?view=qa&topic=${slug}&pageSize=8`, {
    timeoutMs: RELATED_MS,
    bodyMax: BODY_MAX,
    validate: (json) => Array.isArray(json?.items) ? json.items.filter((i) => i?.kind === "qa") : undefined,
  });
  return found.kind === "found" ? found.data : [];
}

/**
 * 找到时：短名不对、没有短名或带查询串就 301 到规范地址；是规范地址就在外壳里写标题、描述、canonical、
 * Open Graph 和正文，和源站回答时 index.js 的 withQaArticle 写出的一样。不存在：外壳照发，状态码 404。
 * 读不到：原来的外壳，200。`shell(canonical)` 返回 index.html 的响应；`origin` 是站点 https 源，可以为空。`mcp`：/mcp 打开时，正文末尾写接入 MCP 的入口（#1188）。
 */
export async function serveQaPage(request, { load, shell, origin, noindex, mcp = false, time = (_name, work) => work }) {
  const url = new URL(request.url);
  const { code } = parseQaPermalink(url.pathname);
  const found = await time("lookup", lookupQa(code, load));
  if (found.kind === "found" && found.item.kind === "standalone") return redirect(request, `/discussions?id=${found.item.id}`);
  if (found.kind === "found" && !isCanonicalQaPath(url.pathname, url.search, found.item.path)) return redirect(request, found.item.path);
  const path = found.kind === "found" ? found.item.path : undefined;
  const res = await time("shell", shell(path));
  if (found.kind === "missing") return missingResponse(res);
  if (!path || request.method !== "GET" || res.status !== 200) return res;
  const { question, answer } = found.item;
  // 提问和回答去掉联系方式后都是空的，就不写正文，只留 canonical。
  if (!qaPublicText(question.text) && !qaPublicText(answer.text)) return res;
  const href = origin ? `${origin}${path}` : path;
  const related = await loadRelated(found.item.topic, load);
  // #795：QAPage JSON-LD 和出处一行。#1507：写进了公开正文才打缓存标记。
  const out = documentResponse(res, applyQaDocument(await res.text(), qaDocument(question.text, answer.text, href, noindex, { topic: found.item.topic, related, path, lowInfo: found.item.lowInfo === true, geo: qaGeo(found.item, href), markdownHref: `${href}.md`, mcp })));
  out.headers.set(CACHEABLE_MARK, "1");
  return out;
}
