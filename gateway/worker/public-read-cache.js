// Viewer-independent public JSON at the edge (#1657). Same idea as html-edge-cache.js:
// the key includes projection_revision.n, so a publish or withdrawal stops hitting the old entry
// on every colo at once. Only responses with no per-viewer fields are stored. The client still
// receives Cache-Control: no-store from HEADER_RULES; this cache is the Worker's Cache API.
import { projectionRevision } from "./projection-cache.js";

/** How long an unused entry may sit. A new revision is simply never read again. */
export const PUBLIC_JSON_TTL_S = 60;

/**
 * Look up `suffix` for this revision. `bypass` when there is no Cache API or no revision row
 * (0014 not applied yet): the caller answers from D1 as before.
 */
export async function matchPublicJson(request, sql, suffix, domain) {
  const cache = globalThis.caches?.default;
  if (!cache || !sql || request.method !== "GET") return { state: "bypass" };
  const at = performance.now();
  const revision = await projectionRevision(sql, domain);
  if (revision === undefined) return { state: "bypass", ms: performance.now() - at };
  const key = new Request(new URL(`/__edge-public/${revision}/${suffix}`, new URL(request.url).origin), { method: "GET" });
  try {
    const hit = await cache.match(key);
    const ms = performance.now() - at;
    if (hit) return { state: "hit", response: hit, ms };
    return { state: "miss", cache, key, ms };
  } catch {
    return { state: "bypass", ms: performance.now() - at };
  }
}

/** Store a 200 that carries no viewer-specific fields. The stored copy is public so Cache API keeps it; the caller still returns its own response. */
export function storePublicJson(ctx, slot, response) {
  if (!slot || slot.state !== "miss" || response.status !== 200 || response.headers.has("set-cookie")) return undefined;
  const keep = response.clone();
  keep.headers.set("cache-control", `public, max-age=${PUBLIC_JSON_TTL_S}`);
  const put = slot.cache.put(slot.key, keep).catch(() => undefined);
  if (typeof ctx?.waitUntil === "function") {
    ctx.waitUntil(put);
    return undefined;
  }
  return put;
}

/** `Server-Timing` with only a duration and hit/miss/bypass. No query text. */
export function edgeTimed(response, state, ms = 0) {
  const headers = new Headers(response.headers);
  const prior = headers.get("server-timing");
  headers.set("server-timing", [prior, `edge-cache;dur=${Number(ms).toFixed(1)};desc="${state}"`].filter(Boolean).join(", "));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
