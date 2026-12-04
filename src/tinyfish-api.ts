/**
 * TinyFish search and fetch over HTTP with the key passed in. No filesystem, so the same code runs on the
 * origin (tinyfish.ts reads the key from disk) and in the gateway Worker (key from a secret, #845).
 */
export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/**
 * How long TinyFish may serve a cached fetch, in seconds (#1788).
 * Omitting `ttl` means any cached copy is acceptable, which is how a listing page came back months stale.
 * Own sites ask for a live fetch (`0`); every other host gets a short bound.
 */
export const TINYFISH_OWN_SITE_TTL_SEC = 0;
export const TINYFISH_OTHER_SITE_TTL_SEC = 3600;
const DEFAULT_OWN_FETCH_HOSTS = ["blog.example.com", "site.example"];

function ownFetchHosts(): Set<string> {
  const hosts = new Set(DEFAULT_OWN_FETCH_HOSTS);
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const env = proc?.env;
  if (!env) return hosts;
  for (const key of ["TINYFISH_LIVE_HOSTS"]) {
    const raw = env[key];
    if (raw) {
      for (const part of raw.split(",")) {
        const h = part.trim().toLowerCase().replace(/^www\./, "");
        if (h) hosts.add(h);
      }
    }
  }
  for (const urlKey of ["PUBLIC_SITE_URL", "BLOG_ORIGIN"]) {
    const raw = env[urlKey];
    if (!raw) continue;
    try {
      const h = new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
      if (h) hosts.add(h);
    } catch { /* ignore invalid url */ }
  }
  return hosts;
}

export function tinyfishFetchTtl(pageUrl: string): number {
  try {
    const host = new URL(pageUrl).hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
    if (ownFetchHosts().has(host)) return TINYFISH_OWN_SITE_TTL_SEC;
  } catch { /* not a URL: still bound the cache */ }
  return TINYFISH_OTHER_SITE_TTL_SEC;
}

export async function searchWithKey(key: string, query: string, count = 5, signal?: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<SearchResult[]> {
  const url = `https://api.search.tinyfish.ai/?query=${encodeURIComponent(query)}`;
  const res = await fetchImpl(url, { headers: { "X-API-Key": key }, signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]) });
  if (!res.ok) throw new Error(`tinyfish ${res.status}`);
  const data = (await res.json()) as any;
  // 兼容不同返回结构：results / organic / data
  const items: any[] = data.results ?? data.organic ?? data.data ?? [];
  return items.slice(0, count).map((r) => ({
    title: String(r.title ?? r.name ?? ""),
    url: String(r.url ?? r.link ?? ""),
    snippet: String(r.snippet ?? r.description ?? r.content ?? "").slice(0, 400),
  }));
}

export async function fetchWithKey(key: string, url: string, signal?: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<{ title: string; text: string }> {
  const res = await fetchImpl("https://api.fetch.tinyfish.ai/", {
    method: "POST",
    headers: { "X-API-Key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ urls: [url], ttl: tinyfishFetchTtl(url) }),
    signal: AbortSignal.any([AbortSignal.timeout(30000), ...(signal ? [signal] : [])]),
  });
  if (!res.ok) throw new Error(`tinyfish fetch ${res.status}`);
  const data = (await res.json()) as any;
  const item = (data.results ?? [])[0];
  if (!item) throw new Error("fetch 无结果");
  return {
    title: String(item.title ?? ""),
    // 上限 24000 字符：TinyFish 原文常超 1 万（长文/X 长推线程可达 2 万+），
    // 旧值 6000 会把文章截在半截导致 bot 回答不完整（2026-09-05 群内事故）
    text: String(item.text ?? item.content ?? item.description ?? "").slice(0, 24000),
  };
}
