// 首页的 WebSite + Organization JSON-LD（#795）。
// /llms.txt 不在这里：由 #1373 提供。
import { siteJsonLd } from "../lib/geo-jsonld.js";

/** 首页的外壳里加 WebSite + Organization。不改正文（正文归列表页的切片）。没有站点源、不是 HTML 200 就原样返回。 */
export async function withSiteJsonLd(res, origin) {
  if (!origin || res.status !== 200 || !/^text\/html\b/i.test(res.headers.get("content-type") ?? "")) return res;
  const html = await res.text();
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  const tag = siteJsonLd(origin);
  return new Response(/<\/head>/i.test(html) ? html.replace(/<\/head>/i, () => `${tag}</head>`) : html, { status: res.status, headers });
}
