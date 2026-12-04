/**
 * #1333: the address a link is stored under. Two spellings of the same page must give one key, so tracking
 * parameters, the fragment, the case of scheme and host, default ports and a trailing slash do not count.
 * Returns undefined for anything that is not a plain public http(s) address, or that carries a credential; such a link is never cached.
 * No Node imports: the group Worker and the site Worker both bundle this file.
 */
const TRACKING = /^(utm_.*|fbclid|gclid|dclid|msclkid|igshid|igsh|mc_cid|mc_eid|spm|share_source|share_medium|share_plat|share_id|from_source|vd_source|ref_src|referrer|_hsenc|_hsmi|yclid|si)$/i;
/**
 * Credentials carried in the query, matched by name, loosely (`authToken`, `x-amz-signature`, `api_key`, `refresh_token`, `pw`, `pass`...).
 * A link that carries one is NOT cached at all: the page behind it may be gated by that token, and the stored copy would be shown
 * to every member under the stripped address. normalizeLinkUrl returns undefined for it, so nothing is stored, keyed, shown or searched.
 */
const SENSITIVE = /^(sig|key|auth|code|pw|pwd|pass|passwd|passcode|sid|jwt|ticket|otp|session|sessionid)$|token|secret|passw|signature|credential|api[_-]?key|apikey|(^|[_-])(sig|auth|key)([_-]|$)/i;
/** A value that is itself a credential, whatever the parameter is called. */
const SECRET_VALUE = /^(eyJ[\w-]{5,}\.[\w-]{5,}\.|(sk|pk|rk)-[\w-]{8,}|gh[pousr]_\w{10,}|xox[abprs]-|AKIA[0-9A-Z]{12,}|Bearer\s)/i;

/** True when the query (or a link nested inside a value, as in `?link=https://x/?token=...`) carries a credential. */
function carriesCredential(params: URLSearchParams, depth = 0): boolean {
  for (const [name, value] of params) {
    if (SENSITIVE.test(name) || SECRET_VALUE.test(value.trim())) return true;
    if (depth < 3 && /^[a-z][a-z0-9+.-]*:\/\//i.test(value.trim())) {
      try {
        const inner = new URL(value.trim());
        if (inner.username || inner.password || carriesCredential(inner.searchParams, depth + 1)) return true;
      } catch { /* not a URL */ }
    }
  }
  return false;
}

/** `s` and `t` are only share parameters on these hosts; elsewhere they can select the page. */
const SHARE_PARAM_HOSTS = new Set(["x.com", "twitter.com"]);
const X_HOSTS = new Set(["twitter.com", "mobile.twitter.com", "www.twitter.com", "x.com", "www.x.com", "mobile.x.com"]);

export function normalizeLinkUrl(raw: string): string | undefined {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return undefined; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username || url.password) return undefined;
  if (carriesCredential(url.searchParams)) return undefined;
  let host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || host === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":") || host.endsWith(".local") || host.endsWith(".internal")) return undefined;
  if (X_HOSTS.has(host)) host = "x.com";
  else host = host.replace(/^www\./, "");
  const port = url.port && !((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) ? `:${url.port}` : "";
  const path = url.pathname.replace(/\/{2,}/g, "/").replace(/(.)\/+$/, "$1");
  const params = [...url.searchParams.entries()]
    .filter(([name]) => !TRACKING.test(name) && !(SHARE_PARAM_HOSTS.has(host) && /^[st]$/i.test(name)))
    .sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv));
  const query = params.length ? `?${params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}` : "";
  return `https://${host}${port}${path === "/" ? "" : path}${query}`;
}

/**
 * #1788: a listing, not an article. These pages change, so they must not use the 30-day digest. Judged on the
 * normalized path: a leading `/en` is ignored,
 * `www` and a trailing slash already are. Articles (`/blog/<slug>/post`, `/notes/<slug>`) stay cacheable.
 * Do not fold a numeric page or a `tag`/`tags` segment back into the article rule — `/notes/2` and
 * `/notes/tags` are lists on the blog origin (see articleUrl in content-announcement-core.ts).
 */
export function isDigestListingUrl(raw: string): boolean {
  const normalized = normalizeLinkUrl(raw);
  if (!normalized) return false;
  let path = new URL(normalized).pathname;
  if (path.length > 1) path = path.replace(/\/+$/, "");
  path = path.replace(/^\/en(?=\/|$)/, "") || "/";
  if (path === "/" || path === "/blog" || path === "/notes") return true;
  if (/^\/(?:blog|notes)\/\d+$/.test(path)) return true;
  if (/^\/(?:blog|notes)\/page(?:\/\d+)?$/.test(path)) return true;
  if (/^\/(?:(?:blog|notes)\/)?tags?(?:\/.*)?$/.test(path)) return true;
  return false;
}

/** The 24-hex key of a normalized address; also the id in the digest page's address. */
export async function linkDigestKey(normalized: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized)));
  return [...bytes.slice(0, 12)].map(b => b.toString(16).padStart(2, "0")).join("");
}

/**
 * #1333 (round 2): the store key of one link in one group. The cache is per group, so a link two groups asked about is two rows
 * and one group's questions and digest are never another's. The group number only feeds the hash; it is not recoverable from it.
 */
export function digestKey(groupId: string, normalized: string): Promise<string> {
  return linkDigestKey(`${groupId}\n${normalized}`);
}

export const LINK_DIGEST_KEY = /^[0-9a-f]{24}$/;

/**
 * Parameters that name the person or group the link was made for (a QQ number, a group number), with or without a `[]` suffix:
 * `uin`, `owner_uin`, `group`, `group_code`, `qq`... Matched after the suffix is cut.
 */
const IDENTITY_PARAM = /^(?:(?:[a-z]+[_-]?)?uin|group|group_?code|group_?id|gid|qq|qq_?(?:id|num|number|no)|uid|user_?id|openid)$/i;
/** An identity parameter written inside a value or a fragment, however many times its `=` and `&` were percent-encoded. */
const NESTED_IDENTITY = /(?:^|[?&#;/\s])(?:[a-z]+[_-]?)?(?:uin|group|group_?code|group_?id|gid|qq|qq_?(?:id|num|number|no)|uid|user_?id|openid)(?:\[[^\]]*\])?=/i;
/** A path segment that is a QQ or group number after one of these segments: `/u/123456789/`, `/group/123456789`. */
const IDENTITY_SEGMENT = /^(?:u|user|users|uin|qq|group|groups|g|member|members|profile)$/i;

function decodedLayers(value: string): string[] {
  const layers = [value];
  for (let i = 0; i < 3; i++) {
    try { const next = decodeURIComponent(layers[layers.length - 1]!); if (next === layers[layers.length - 1]) break; layers.push(next); } catch { break; }
  }
  return layers;
}

/**
 * The address as it may be shown on a page or in a search: identity parameters, a fragment, a number in `/u/<number>/` and any
 * parameter whose value carries an identity parameter of its own (`next=/join?uin%3D...`) removed. The stored address, used to fetch,
 * is not changed.
 */
export function displayUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const [name, value] of [...u.searchParams.entries()]) {
      if (IDENTITY_PARAM.test(name.replace(/\[[^\]]*\]$/, "")) || decodedLayers(value).some(v => NESTED_IDENTITY.test(v))) u.searchParams.delete(name);
    }
    u.hash = "";
    const segments = u.pathname.split("/");
    u.pathname = segments.filter((seg, i) => !(/^\d{5,}$/.test(seg) && IDENTITY_SEGMENT.test(segments[i - 1] ?? "")))
      .map(seg => seg.includes(";") ? seg.split(";").filter((part, j) => j === 0 || !decodedLayers(part).some(v => NESTED_IDENTITY.test(`;${v}`))).join(";") : seg)
      .join("/") || "/";
    return u.href;
  } catch { return ""; }
}
