// 公开页服务端输出的读取与回退（#1364，总 issue #1363）。读访客同一条公开接口，不带 cookie。
// 三态：found / missing / unknown。unknown（超时、5xx、429、内容不对）发原来的外壳，200，不误报。
// 答案页 /a/ 是例外：unknown 改成 503，不发外壳（#1695，entry-page.js）。
// 缓存只存读到的数据，不存响应体，作废规则复用 projection-cache.js 的 revision。
import { cached, projectionRevision } from "./projection-cache.js";

/** 单条页面（问答、答案）沿用的读取上限。 */
export const DETAIL_TIMEOUT_MS = 3_000;
/** 列表页的默认读取上限：超时回退外壳，首字节不被慢接口拖住（#1339）。 */
export const LIST_TIMEOUT_MS = 1_200;
export const BODY_MAX = 256 * 1024;

/**
 * 读 `path`，返回 `{ kind: "found", data }`、`{ kind: "missing" }` 或 `{ kind: "unknown" }`。
 * `validate(parsedJson)` 返回要交给调用方的数据；返回 undefined 就是内容不对，按 unknown。
 * `missingNeedsJson`：404 必须带 JSON content-type 才算 missing（问答页），否则是路由层的 404，按 unknown。
 */
export async function loadPublic(load, path, { timeoutMs = LIST_TIMEOUT_MS, bodyMax = BODY_MAX, validate = (json) => json, missingNeedsJson = false, detail = false } = {}) {
  // detail 只给答案页区分超时和上游失败。不传时仍是原来的 { kind: "unknown" }，别的页面不用改。
  const unknown = (reason, status) => (detail ? { kind: "unknown", reason, ...(status === undefined ? {} : { status }) } : { kind: "unknown" });
  let timer;
  let pending;
  try {
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), timeoutMs); });
    pending = Promise.resolve().then(() => load(path));
    const res = await Promise.race([pending, timeout]);
    if (!res) {
      // 超时后的响应不再读。取消正文，避免重试时上一笔还占着连接。
      pending.then((late) => Promise.resolve(late?.body?.cancel?.()).catch(() => {}), () => {});
      return unknown("timeout");
    }
    if (res.status === 404 && (!missingNeedsJson || /^application\/json\b/i.test(res.headers.get("content-type") ?? ""))) {
      await res.body?.cancel?.();
      return { kind: "missing" };
    }
    if (res.status !== 200) { await res.body?.cancel?.(); return unknown("status", res.status); }
    const raw = await res.text();
    if (raw.length > bodyMax) return unknown("oversize");
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch { return unknown("invalid"); }
    let data;
    try { data = validate(parsed); }
    catch { return unknown("throw"); }
    return data === undefined ? unknown("invalid") : { kind: "found", data };
  } catch { return unknown("throw"); }
  finally { clearTimeout(timer); }
}

/**
 * 同 loadPublic，但读到的数据按 projection_revision 缓存在 isolate 里。revision 变了（任何写入，包括撤回）
 * 下一次请求就重读，所以撤回立即生效。unknown 不缓存。`name` 要包含路径和查询串。
 * 只用于数据来自 D1 投影的路由；没有 `sql` 时不要用，直接 loadPublic。
 */
export async function loadPublicCached(sql, name, load, path, options, domain) {
  const revision = await projectionRevision(sql, domain);
  const miss = Symbol("unknown");
  try {
    return await cached(sql, `page:${name}`, revision, async () => {
      const found = await loadPublic(load, path, options);
      if (found.kind === "unknown") throw miss;
      return found;
    });
  } catch {
    return { kind: "unknown" };
  }
}

export const redirect301 = (request, location) =>
  new Response(request.method === "HEAD" ? null : "", { status: 301, headers: { "content-type": "text/plain; charset=utf-8", Location: location } });

/**
 * missing 的响应：状态码 404。`notFound(shellResponse)` 由 #1361 提供页面内容，没有时发外壳本身。
 * 这里不写 404 页的样式。
 */
export async function missingResponse(shellRes, notFound) {
  if (notFound) {
    const custom = await notFound(shellRes);
    if (custom) return new Response(custom.body, { status: 404, headers: custom.headers });
  }
  return new Response(shellRes.body, { status: 404, headers: shellRes.headers });
}

/** 用 `html` 替换外壳响应的正文，保留状态码和头，去掉过期的 content-length。 */
export function documentResponse(shellRes, html) {
  const headers = new Headers(shellRes.headers);
  headers.delete("content-length");
  return new Response(html, { status: shellRes.status, headers });
}

/**
 * 一个页面的收尾：missing → 404；unknown、非 GET、外壳不是 200 → 原外壳；found → `build(html)` 的结果。
 * `shell()` 返回 index.html 的响应；`build(shellHtml, data)` 返回写好的 HTML，返回 undefined 就发原外壳。
 */
export async function finishPage(request, found, { shell, build, notFound }) {
  const res = await shell();
  if (found.kind === "missing") return missingResponse(res, notFound);
  if (found.kind !== "found" || request.method !== "GET" || res.status !== 200) return res;
  const shellHtml = await res.text();
  return documentResponse(res, build(shellHtml, found.data) ?? shellHtml);
}
