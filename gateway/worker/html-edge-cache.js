// 公开问答页 /qa/<id>、/a/<id> 的 HTML 边缘缓存（#1507）。
// 缓存键带 projection_revision.n：任何公开内容的写入（下线、修改、审核）都让 n 加一，旧键立刻没人读，
// 所有边缘节点同时失效，不需要逐个清。只缓存“找到并写入了正文”的 200；404、301、读不到的 503 都不缓存（#1695）。
import { projectionRevision } from "./projection-cache.js";

/** 响应头里的内部标记：页面函数确认这份 HTML 写进了公开内容。进缓存前删掉，也不发给访客。 */
export const CACHEABLE_MARK = "x-qqbot-cacheable";
/** 没有人写库时，一份缓存最多留这么久（秒）。和 projection-cache 的 MAX_AGE_MS 一致，防止有人绕过触发器写库。 */
export const EDGE_HTML_TTL_S = 300;

const KEY_PREFIX = "/__edge-html/";

/** 给一段异步工作计时，结果以 Server-Timing（只有时长）发出。 */
export function tracer() {
  const parts = [];
  const time = async (name, work) => {
    const at = performance.now();
    try { return await work; } finally { parts.push(`${name};dur=${(performance.now() - at).toFixed(1)}`); }
  };
  return { time, parts, add: (name, dur, desc) => parts.push(`${name};dur=${dur.toFixed(1)}${desc ? `;desc="${desc}"` : ""}`) };
}

function finish(res, trace, state) {
  const headers = new Headers(res.headers);
  headers.delete(CACHEABLE_MARK);
  headers.delete("content-length");
  trace.add("edge-cache", 0, state);
  const prior = headers.get("server-timing");
  headers.set("server-timing", [prior, ...trace.parts].filter(Boolean).join(", "));
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/**
 * `serve({ time })` 生成页面。只有 GET、没有查询串、读得到版本号时才走缓存，其余一律照常生成。
 * `enabled` 为假（投影还在源站）时也不缓存：那时 D1 的版本号不代表访客读到的内容。
 */
export async function withEdgeHtml(request, env, ctx, { sql, enabled, serve, domain }) {
  const trace = tracer();
  const url = new URL(request.url);
  const cache = globalThis.caches?.default;
  if (!enabled || !sql || !cache || request.method !== "GET" || url.search) return finish(await serve({ time: trace.time }), trace, "bypass");
  const scope = domain ?? (url.pathname.startsWith("/a/") ? ["entries", "topics", "meta"] : ["messages", "topics", "meta"]);
  const revision = await trace.time("revision", projectionRevision(sql, scope));
  if (revision === undefined) return finish(await serve({ time: trace.time }), trace, "bypass");
  const key = new Request(new URL(`${KEY_PREFIX}${revision}${env.MCP_ENABLED === "1" ? "/mcp-on" : ""}${url.pathname}`, url.origin), { method: "GET" });
  const hit = await trace.time("cache", cache.match(key).catch(() => undefined));
  if (hit) return finish(hit, trace, "hit");
  const res = await serve({ time: trace.time });
  if (res.status === 200 && res.headers.get(CACHEABLE_MARK) && !res.headers.has("set-cookie")) {
    const keep = new Response(res.clone().body, { status: 200, headers: res.headers });
    keep.headers.delete(CACHEABLE_MARK);
    keep.headers.set("cache-control", `public, max-age=${EDGE_HTML_TTL_S}`);
    const put = cache.put(key, keep).catch(() => undefined);
    if (typeof ctx?.waitUntil === "function") ctx.waitUntil(put); else await put;
  }
  return finish(res, trace, "miss");
}
