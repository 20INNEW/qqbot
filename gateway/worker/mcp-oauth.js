// #1297：/mcp 的 OAuth 2.1 接入，给只支持 OAuth 的客户端（Claude 网页版、ChatGPT）。按 MCP 授权规范：
// 受保护资源元数据（RFC 9728）、授权服务器元数据（RFC 8414）、动态客户端注册（RFC 7591，只收公开客户端）、
// 授权码 + PKCE（只收 S256）、刷新令牌轮换、吊销（RFC 7009）。
// #1582：另外支持 Client ID Metadata Document（client_id 是 https 地址，授权时去读那份文档）。
// 登录用网站自己的账号会话：授权页没登录时先去 /login，登录后回到这里确认；令牌解析成同一个账号对象（mcp-account.js）。
import { json, clientIp, csrfOk, readJson } from "./http.js";
import { MCP_CONSENT_COPY, MCP_CIMD_COPY } from "./mcp-consent-copy.js";

export const OAUTH_PATHS = new Set(["/oauth/authorize", "/oauth/token", "/oauth/register", "/oauth/revoke"]);
export const SCOPE = "mcp";
export const ACCESS_TTL = 3600;
export const REFRESH_TTL = 30 * 86_400;
const CODE_TTL = 300;
const TOKEN_PREFIX = "jjo_";
const MAX_REDIRECTS = 5;
const NAME_MAX = 60;
// #1582：Client ID Metadata Document 的读取限制。
const CIMD_TTL = 86_400;
const CIMD_TIMEOUT_MS = 5000;
const CIMD_MAX_BYTES = 5 * 1024;
const CIMD_MAX_REDIRECTS = 10;
// 不是公网域名的后缀：本机、局域网和保留给内部用的名字。
const PRIVATE_SUFFIXES = ["localhost", "local", "internal", "lan", "home.arpa", "invalid"];

const hosts = (env) => String(env.ALLOWED_HOSTS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const nowSeconds = (now) => Math.floor(now() / 1000);
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const random = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));
const sha256Hex = async (text) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** 令牌的存储形式。令牌是 32 字节随机数，没有口令那样的低熵问题，单次 SHA-256 就够。 */
export const hashToken = (token) => sha256Hex(`mcp-oauth-v1\0${token}`);

const noStore = { "cache-control": "no-store", pragma: "no-cache" };
const oauthError = (status, error, description, extra = {}) => json(status, { error, error_description: description }, { ...noStore, ...extra });

export const resourceOf = (url) => `${url.origin}/mcp`;

/** 401 的 WWW-Authenticate：告诉客户端去哪里读受保护资源元数据（RFC 9728 §5.1），OAuth 客户端靠它发现授权服务器。 */
export function challenge(url, error) {
  const parts = [`resource_metadata="${url.origin}/.well-known/oauth-protected-resource/mcp"`, `scope="${SCOPE}"`];
  if (error) parts.unshift(`error="${error}"`);
  return `Bearer ${parts.join(", ")}`;
}

// ---- 元数据 ----

export function protectedResourceMetadata(url) {
  return {
    resource: resourceOf(url),
    authorization_servers: [url.origin],
    bearer_methods_supported: ["header"],
    scopes_supported: [SCOPE],
    resource_name: "夹夹",
  };
}

export function authorizationServerMetadata(url) {
  return {
    issuer: url.origin,
    authorization_endpoint: `${url.origin}/oauth/authorize`,
    token_endpoint: `${url.origin}/oauth/token`,
    registration_endpoint: `${url.origin}/oauth/register`,
    revocation_endpoint: `${url.origin}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    // offline_access：我们每次都发刷新令牌，声明出来，ChatGPT 这类客户端才会去拿、才不用每小时重新授权。
    scopes_supported: [SCOPE, "offline_access"],
    // #1582：Claude 网页版默认的「公开身份」就是它；动态注册照常保留。
    client_id_metadata_document_supported: true,
  };
}

/** 重定向地址：https，或本机回环上的 http（本地客户端）。不收带用户信息或片段的地址。 */
export function validRedirectUri(raw) {
  if (typeof raw !== "string" || raw.length > 512) return false;
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (u.username || u.password || u.hash) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
}

/** 客户端自报的名称：去掉控制字符，最多 60 个字符。注册和元数据文档共用。 */
const cleanName = (raw) => (typeof raw === "string" ? [...raw.replace(/[\u0000-\u001f\u007f]/g, " ").trim()].slice(0, NAME_MAX).join("") : "") || "未命名客户端";

// ---- 动态客户端注册 ----

async function register(request, env, now) {
  if (request.method !== "POST") return oauthError(405, "invalid_request", "POST only", { Allow: "POST" });
  if (env.AUTH_LIMIT && !(await env.AUTH_LIMIT.limit({ key: clientIp(request) })).success) return oauthError(429, "slow_down", "请求过于频繁，请稍后再试", { "Retry-After": "60" });
  const body = await readJson(request, 8 * 1024);
  if (!body || typeof body !== "object" || Array.isArray(body)) return oauthError(400, "invalid_client_metadata", "请求体必须是 JSON 对象");
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > MAX_REDIRECTS || !uris.every(validRedirectUri)) {
    return oauthError(400, "invalid_redirect_uri", "redirect_uris 需要 1～5 个 https 地址（本机回环可用 http）");
  }
  // 只收公开客户端（PKCE 代替密钥）：浏览器里的客户端存不住密钥。
  if (body.token_endpoint_auth_method !== undefined && body.token_endpoint_auth_method !== "none") {
    return oauthError(400, "invalid_client_metadata", "只支持 token_endpoint_auth_method=none");
  }
  if (body.grant_types !== undefined && !(Array.isArray(body.grant_types) && body.grant_types.every((g) => g === "authorization_code" || g === "refresh_token"))) {
    return oauthError(400, "invalid_client_metadata", "grant_types 只支持 authorization_code 和 refresh_token");
  }
  const clientName = cleanName(body.client_name);
  // #1557：客户端每次登录都会重新注册。名称和回调地址完全相同就沿用已有的 client_id，不再堆出新的客户端和授权。
  // 公开客户端没有密钥，client_id 不是机密；授权页的确认和 PKCE 都不变，沿用不等于自动放行。
  const redirectUris = [...new Set(uris)].sort();
  const redirectJson = JSON.stringify(redirectUris);
  // 重用时刷新 created_at：用户正停在授权页上时，定时清理不能把这个「还没授权」的客户端删掉（会让授权 400）。
  // 0076 的索引不是 UNIQUE（旧代码还在跑时它会让旧代码的重复注册失败），所以两个并发的首次注册可能各插一行：
  // 无害，两行都能用；之后的注册固定沿用 client_id 最小的那行。
  // 元数据文档的客户端（client_id 是 https 地址，#1582）不参与沿用：注册拿到的永远是自己的 jjc_。
  const t = nowSeconds(now);
  const existing = await env.DB.prepare(
    `UPDATE mcp_oauth_clients SET created_at = ? WHERE client_id = (
       SELECT client_id FROM mcp_oauth_clients WHERE client_name = ? AND redirect_uris = ? AND client_id NOT LIKE 'https:%' ORDER BY client_id LIMIT 1
     ) RETURNING client_id`,
  ).bind(t, clientName, redirectJson).first();
  let clientId = existing?.client_id;
  if (!clientId) {
    clientId = `jjc_${random(18)}`;
    await env.DB.prepare("INSERT INTO mcp_oauth_clients(client_id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)")
      .bind(clientId, clientName, redirectJson, t).run();
  }
  return json(201, {
    client_id: clientId, client_name: clientName, redirect_uris: redirectUris, token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: SCOPE,
  }, noStore);
}

// ---- Client ID Metadata Document（#1582） ----

/**
 * client_id 是不是一个可以去读的元数据文档地址。服务端会按这个地址发请求，所以只收公网域名（防 SSRF）：https、默认端口、有路径、没有用户信息、查询和片段，
 * 主机是至少两段的 DNS 名（不收 IP、localhost、.local、.internal 等），也不是本站自己。
 * 地址必须已经是规范形式（主机小写、没有 . 和 .. 路径段）：文档里的 client_id 要和它逐字相同。
 */
export function cimdClientId(raw, env) {
  if (typeof raw !== "string" || raw.length > 512 || !raw.startsWith("https://") || /[?#]/.test(raw)) return false;
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (u.href !== raw || u.port || u.username || u.password || u.pathname === "/") return false;
  const host = u.hostname;
  if (host.length > 253 || host.startsWith("[") || /^[\d.]+$/.test(host)) return false;
  const labels = host.split(".");
  if (labels.length < 2 || !labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) || !/[a-z]/.test(labels.at(-1))) return false;
  const under = (suffix) => host === suffix || host.endsWith(`.${suffix}`);
  return !PRIVATE_SUFFIXES.some(under) && !hosts(env).some(under);
}

// 不等 cancel 完成：放弃读取的 body 只需要通知对方停止，等它可能永远等不到（例如 tee 出来的流）。
const drop = (stream) => { stream?.cancel().catch(() => {}); };

/** 读到的 body 不超过 max 字节，超过就停止读取、返回 undefined。 */
async function readLimited(res, max) {
  if (Number(res.headers.get("content-length")) > max) { drop(res.body); return undefined; }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { reader.cancel().catch(() => {}); return undefined; }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}

/**
 * 读元数据文档并校验，返回 { name, redirectUris } 或 undefined。GET、不带凭证、不跟随重定向（3xx 当失败；
 * workerd 不支持 redirect: "error"，#388）、5 秒、5 KB、JSON。只收公开客户端，和动态注册一样。失败不缓存。
 */
async function fetchClientDocument(clientId, fetchDoc) {
  let res;
  try {
    res = await fetchDoc(clientId, { method: "GET", headers: { accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(CIMD_TIMEOUT_MS) });
  } catch {
    return undefined;
  }
  let doc;
  try {
    if (res.status !== 200 || !/^application\/([\w.+-]+\+)?json\s*(;|$)/i.test(res.headers.get("content-type") || "")) {
      drop(res.body);
      return undefined;
    }
    const text = await readLimited(res, CIMD_MAX_BYTES);
    if (text === undefined) return undefined;
    doc = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc) || doc.client_id !== clientId) return undefined;
  const uris = doc.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > CIMD_MAX_REDIRECTS || !uris.every(validRedirectUri)) return undefined;
  if (doc.token_endpoint_auth_method !== undefined && doc.token_endpoint_auth_method !== "none") return undefined;
  if (doc.client_secret !== undefined || doc.client_secret_expires_at !== undefined) return undefined;
  // grant_types 不校验：Claude 的文档里有 jwt-bearer，我们只按授权码和刷新令牌发令牌，多写的不影响。
  return { name: cleanName(doc.client_name), redirectUris: [...new Set(uris)].sort() };
}

/**
 * 元数据文档的客户端：缓存在 mcp_oauth_clients 里（client_id 就是地址，授权的外键和「已授权的应用」都照常用），
 * 一天内不重读；缓存里没有这个回调地址时也重读一次（客户端可能刚加了）。读到并且回调地址在里面才写入，
 * 写入时刷新 created_at，定时清理（一天没人授权就删）不会删掉用户正在确认的客户端；
 * 即使在授权页和点「允许」之间被删了，点「允许」时也会重新读取再写入，然后才建授权。
 * 读取失败时保留已有的行（不删已有的授权），只是这次不能授权。
 */
async function cimdClient(clientId, redirectUri, { env, request, now, fetchDoc }) {
  if (!cimdClientId(clientId, env)) return undefined;
  const t = nowSeconds(now);
  const cached = await env.DB.prepare("SELECT client_id, client_name, redirect_uris, created_at FROM mcp_oauth_clients WHERE client_id = ?").bind(clientId).first();
  if (cached && cached.created_at > t - CIMD_TTL && JSON.parse(cached.redirect_uris).includes(redirectUri)) return { ...cached, cimd: true };
  // 每次去读都是我们替对方发请求：和注册共用 AUTH_LIMIT，按 IP 限速。
  if (env.AUTH_LIMIT && !(await env.AUTH_LIMIT.limit({ key: clientIp(request) })).success) return { limited: true };
  const doc = await fetchClientDocument(clientId, fetchDoc);
  if (!doc || !doc.redirectUris.includes(redirectUri)) return undefined;
  const redirectJson = JSON.stringify(doc.redirectUris);
  await env.DB.prepare(
    `INSERT INTO mcp_oauth_clients(client_id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(client_id) DO UPDATE SET client_name = excluded.client_name, redirect_uris = excluded.redirect_uris, created_at = excluded.created_at`,
  ).bind(clientId, doc.name, redirectJson, t).run();
  return { client_id: clientId, client_name: doc.name, redirect_uris: redirectJson, cimd: true };
}

// ---- 授权页 ----

const esc = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// CSP、X-Frame-Options 等由 index.js 的 HEADER_RULES 统一加（form-action 'self'，不放宽）。
const PAGE_HEADERS = { "content-type": "text/html; charset=utf-8", ...noStore };
const page = (status, title, body, head = "") => new Response(
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="referrer" content="same-origin"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>${head}` +
  `<style>:root{color-scheme:light dark}body{font:16px/1.6 system-ui,sans-serif;max-width:30rem;margin:12vh auto;padding:0 16px}` +
  `h1{font-size:1.4rem}.box{border:1px solid #8886;border-radius:14px;padding:16px 20px;margin:16px 0}.actions{display:flex;gap:12px;flex-wrap:wrap}` +
  `button,a.btn{font:inherit;padding:8px 20px;border-radius:999px;border:1px solid #8888;background:transparent;color:inherit;cursor:pointer;text-decoration:none}` +
  `button.ok{background:#1a73e8;border-color:#1a73e8;color:#fff}code{word-break:break-all}</style></head><body>${body}</body></html>`,
  { status, headers: PAGE_HEADERS },
);

/** 元数据文档的客户端在授权页多写两句：身份来自哪个主机、名称是它自报的；回调在本机时提醒一句（MCP 授权规范「Localhost Redirect URI Risks」）。 */
function cimdLines(client, target) {
  if (!client.cimd) return "";
  const loopback = target.protocol === "http:";
  return `<p>${esc(MCP_CIMD_COPY.identity)}<code>${esc(new URL(client.client_id).host)}</code>${esc(MCP_CIMD_COPY.selfReported)}</p>` +
    (loopback ? `<p>${esc(MCP_CIMD_COPY.loopback)}</p>` : "");
}

/**
 * 表单提交之后回到客户端：不能用重定向。浏览器把页面的 form-action 也用在表单提交后的重定向上，
 * 而页面的 CSP 只允许 'self'（不为这一页放宽全站 CSP），所以回 200 页，用 meta refresh 跳过去（不受 form-action 约束），
 * 同时给一个可点的链接兜底。
 */
const handoff = (target, text) => page(200, "返回应用",
  `<h1>${esc(text)}</h1><p>正在返回应用……没有自动跳转的话，<a href="${esc(target)}">点这里</a>。</p>`, `<meta http-equiv="refresh" content="0;url=${esc(target)}">`);

/**
 * 读授权请求并校验。客户端或重定向地址不对时不能往回跳（会变成开放重定向），直接显示错误页。
 * client_id 是 https 地址时按元数据文档处理（#1582），读不到或不合要求也是同一个错误页。
 */
async function authRequest(params, ctx) {
  const { env, url } = ctx;
  const clientId = params.get("client_id") || "";
  const redirectUri = params.get("redirect_uri") || "";
  const client = clientId.startsWith("https:") ? await cimdClient(clientId, redirectUri, ctx)
    : await env.DB.prepare("SELECT client_id, client_name, redirect_uris FROM mcp_oauth_clients WHERE client_id = ?").bind(clientId).first();
  if (client?.limited) return { limited: true };
  if (!client || !JSON.parse(client.redirect_uris).includes(redirectUri)) return { fatal: "客户端或回调地址无效，请回到应用重新连接。" };
  const state = params.get("state");
  const fail = (error, description) => {
    const back = new URL(redirectUri);
    back.searchParams.set("error", error);
    back.searchParams.set("error_description", description);
    if (state !== null) back.searchParams.set("state", state);
    return { redirect: back.href };
  };
  if (params.get("response_type") !== "code") return fail("unsupported_response_type", "只支持 response_type=code");
  const challenge_ = params.get("code_challenge") || "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge_) || params.get("code_challenge_method") !== "S256") return fail("invalid_request", "需要 PKCE：code_challenge（S256）");
  const resource = params.get("resource");
  if (resource !== null && resource !== resourceOf(url)) return fail("invalid_target", "resource 不是本服务的 /mcp");
  // scope 不认识的部分忽略，授予的永远只有 mcp（RFC 6749 §3.3 允许少给；令牌响应的 scope 写明实际授予的）。
  // 拒绝会让带 offline_access、openid 的客户端直接授权失败。
  return { client, redirectUri, state, codeChallenge: challenge_, fail };
}

async function authorize(request, env, url, now, session, fetchDoc) {
  const post = request.method === "POST";
  if (!post && request.method !== "GET") return oauthError(405, "invalid_request", "GET or POST only", { Allow: "GET, POST" });
  let params = url.searchParams;
  let form;
  if (post) {
    if (!csrfOk(request)) return page(403, "请求来源不合法", "<h1>请求来源不合法</h1><p>请回到应用重新连接。</p>");
    form = new URLSearchParams(await request.text());
    params = form;
  }
  const req = await authRequest(params, { env, url, now, request, fetchDoc });
  if (req.limited) return page(429, "请求过于频繁", "<h1>请求过于频繁</h1><p>请稍后再回到应用重新连接。</p>");
  if (req.fatal) return page(400, "无法连接", `<h1>无法连接</h1><p>${esc(req.fatal)}</p>`);
  if (req.redirect) return Response.redirect(req.redirect, 302);
  const viewer = await session();
  if (!viewer?.userId) {
    // 没登录：去网站登录，登录后回到这个授权请求（登录页对 /oauth/authorize 用整页跳转）。
    const next = `/oauth/authorize?${new URLSearchParams(post ? Object.fromEntries(form) : url.searchParams)}`;
    return page(401, "请先登录", `<h1>连接夹夹</h1><p><strong>${esc(req.client.client_name)}</strong> 想读取你在夹夹的内容。请先登录。</p>` +
      `<div class="actions"><a class="btn ok" href="/login?${esc(new URLSearchParams({ next }))}">登录</a></div>`);
  }
  if (!post) {
    const target = new URL(req.redirectUri);
    const fields = ["client_id", "redirect_uri", "code_challenge", "code_challenge_method", "response_type", "scope", "resource", "state"]
      .filter((key) => params.get(key) !== null).map((key) => `<input type="hidden" name="${key}" value="${esc(params.get(key))}">`).join("");
    return page(200, "授权连接", `<h1>授权连接</h1><p><strong>${esc(req.client.client_name)}</strong> 想连接你的夹夹账号。</p>` +
      `<div class="box"><p>${esc(MCP_CONSENT_COPY.read)}</p><p>${esc(MCP_CONSENT_COPY.ask)}</p><p>${esc(MCP_CONSENT_COPY.quota)}</p>` +
      `<p>授权完成后会回到：<code>${esc(target.origin)}</code></p>${cimdLines(req.client, target)}</div>` +
      `<form method="post" action="/oauth/authorize">${fields}<div class="actions"><button class="ok" name="decision" value="allow">允许</button><button name="decision" value="deny">拒绝</button></div></form>` +
      `<p>${esc(MCP_CONSENT_COPY.revoke)}</p>`);
  }
  if (form.get("decision") !== "allow") return handoff(req.fail("access_denied", "用户拒绝了授权").redirect, "已拒绝");
  // 同一个账号再次授权同一个客户端：沿用同一条授权，列表里只有一行。
  const t = nowSeconds(now);
  await env.DB.prepare("INSERT INTO mcp_oauth_grants(id, user_id, client_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, client_id) DO NOTHING")
    .bind(`jjg_${random(12)}`, viewer.userId, req.client.client_id, t).run();
  const grant = await env.DB.prepare("SELECT id FROM mcp_oauth_grants WHERE user_id = ? AND client_id = ?").bind(viewer.userId, req.client.client_id).first();
  const code = random(32);
  await env.DB.prepare("INSERT INTO mcp_oauth_codes(code_hash, grant_id, redirect_uri, code_challenge, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(await hashToken(code), grant.id, req.redirectUri, req.codeChallenge, t + CODE_TTL).run();
  const back = new URL(req.redirectUri);
  back.searchParams.set("code", code);
  if (req.state !== null) back.searchParams.set("state", req.state);
  return handoff(back.href, "已授权");
}

// ---- 令牌 ----

async function issue(env, grantId, now) {
  const t = nowSeconds(now);
  const access = TOKEN_PREFIX + random(32);
  const refresh = TOKEN_PREFIX + random(32);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mcp_oauth_tokens(token_hash, kind, grant_id, expires_at) VALUES (?, 'access', ?, ?)").bind(await hashToken(access), grantId, t + ACCESS_TTL),
    env.DB.prepare("INSERT INTO mcp_oauth_tokens(token_hash, kind, grant_id, expires_at) VALUES (?, 'refresh', ?, ?)").bind(await hashToken(refresh), grantId, t + REFRESH_TTL),
  ]);
  return json(200, { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL, refresh_token: refresh, scope: SCOPE }, noStore);
}

async function pkceOk(verifier, challenge_) {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))) === challenge_;
}

async function token(request, env, now) {
  if (request.method !== "POST") return oauthError(405, "invalid_request", "POST only", { Allow: "POST" });
  if (!/^application\/x-www-form-urlencoded/i.test(request.headers.get("content-type") || "")) return oauthError(400, "invalid_request", "需要 application/x-www-form-urlencoded");
  const text = await request.text();
  if (text.length > 8 * 1024) return oauthError(400, "invalid_request", "请求过大");
  const form = new URLSearchParams(text);
  const type = form.get("grant_type");
  const t = nowSeconds(now);
  if (type === "authorization_code") {
    // 授权码一次性：DELETE … RETURNING 同时取出和作废，并发的第二次拿不到。
    const row = await env.DB.prepare("DELETE FROM mcp_oauth_codes WHERE code_hash = ? RETURNING grant_id, redirect_uri, code_challenge, expires_at")
      .bind(await hashToken(form.get("code") || "")).first();
    if (!row || row.expires_at < t) return oauthError(400, "invalid_grant", "授权码无效或已过期");
    const grant = await env.DB.prepare("SELECT client_id FROM mcp_oauth_grants WHERE id = ?").bind(row.grant_id).first();
    if (!grant || grant.client_id !== form.get("client_id") || row.redirect_uri !== form.get("redirect_uri") || !(await pkceOk(form.get("code_verifier") || "", row.code_challenge))) {
      return oauthError(400, "invalid_grant", "client_id、redirect_uri 或 code_verifier 对不上");
    }
    return issue(env, row.grant_id, now);
  }
  if (type === "refresh_token") {
    const hash = await hashToken(form.get("refresh_token") || "");
    // 先核对客户端再作废：别的客户端拿着（偷来的）刷新令牌来换，不能把合法客户端的令牌弄掉。
    const seen = await env.DB.prepare("SELECT t.expires_at AS expires_at, g.client_id AS client_id FROM mcp_oauth_tokens t JOIN mcp_oauth_grants g ON g.id = t.grant_id WHERE t.token_hash = ? AND t.kind = 'refresh'")
      .bind(hash).first();
    if (!seen || seen.expires_at < t) return oauthError(400, "invalid_grant", "刷新令牌无效或已过期");
    if (form.get("client_id") && seen.client_id !== form.get("client_id")) return oauthError(400, "invalid_grant", "刷新令牌不属于这个客户端");
    const row = await env.DB.prepare("DELETE FROM mcp_oauth_tokens WHERE token_hash = ? AND kind = 'refresh' RETURNING grant_id").bind(hash).first();
    if (!row) return oauthError(400, "invalid_grant", "刷新令牌无效或已过期");
    // 轮换：旧的刷新令牌已经在上面作废，同一个令牌再用一次拿不到新令牌。
    return issue(env, row.grant_id, now);
  }
  return oauthError(400, "unsupported_grant_type", "只支持 authorization_code 和 refresh_token");
}

async function revoke(request, env) {
  if (request.method !== "POST") return oauthError(405, "invalid_request", "POST only", { Allow: "POST" });
  const form = new URLSearchParams(await request.text());
  const hash = await hashToken(form.get("token") || "");
  // 持有令牌的一方让它失效：整条授权一起撤掉，不留下仍然有效的兄弟令牌（RFC 7009 对此不作要求，这里取更严的）。
  await env.DB.prepare("DELETE FROM mcp_oauth_grants WHERE id IN (SELECT grant_id FROM mcp_oauth_tokens WHERE token_hash = ?)").bind(hash).run();
  return new Response(null, { status: 200, headers: noStore });
}

/**
 * 路由：/.well-known/oauth-*、/oauth/*。MCP 没开或 Host 不在名单里和 /mcp 一样是 404。
 * session() 返回网站登录会话的 Viewer（accounts.js 的 sessionViewer），只有授权页用。
 * fetchDoc 是读元数据文档用的 fetch（#1582），测试里换成假的。
 */
export async function handleOAuth(request, env, { session, now = Date.now, fetchDoc = (u, init) => fetch(u, init) } = {}) {
  const url = new URL(request.url);
  const allowed = hosts(env);
  if (!allowed.length) return json(503, { error: "gateway not configured" });
  if (!allowed.includes(url.hostname.toLowerCase()) || env.MCP_ENABLED !== "1") return json(404, { error: "not found" });
  const { pathname } = url;
  // max-age=300 要留在响应上。index.js 的 HTML 默认头会盖掉它，withHeaders 对这三条路径原样保留（#1528）。
  if (pathname === "/.well-known/oauth-protected-resource" || pathname === "/.well-known/oauth-protected-resource/mcp") {
    return json(200, protectedResourceMetadata(url), { "cache-control": "public, max-age=300" });
  }
  if (pathname === "/.well-known/oauth-authorization-server") return json(200, authorizationServerMetadata(url), { "cache-control": "public, max-age=300" });
  if (!env.DB) return oauthError(503, "temporarily_unavailable", "暂时不可用");
  try {
    if (pathname === "/oauth/register") return await register(request, env, now);
    if (pathname === "/oauth/token") return await token(request, env, now);
    if (pathname === "/oauth/revoke") return await revoke(request, env);
    if (pathname === "/oauth/authorize") return await authorize(request, env, url, now, session, fetchDoc);
  } catch (error) {
    if (missingTable(error)) return oauthError(503, "temporarily_unavailable", "暂时不可用");
    throw error;
  }
  return json(404, { error: "not found" });
}

/**
 * #1303：解绑 QQ 时删掉这个账号的所有 OAuth 授权，授权码和令牌随外键一起删除，下一次 /mcp 调用立刻 401。
 * 和 mcp-keys.js 的 revokeKeysOnUnbind 一起放进解绑的同一批写入、在改绑定之前执行，只在确实还绑着时生效。
 */
export const revokeGrantsOnUnbind = (sql, userId) => sql.prepare(
  "DELETE FROM mcp_oauth_grants WHERE user_id = ? AND EXISTS (SELECT 1 FROM qq_bindings WHERE user_id = ? AND status = 'bound')",
).bind(userId, userId);

/** 0071 还没应用到这个库：表不存在。按「暂时不可用」答 503，而不是 500。 */
export const missingTable = (error) => /no such table/i.test(String(error?.message ?? error));

// ---- 令牌解析成账号、网页上的授权列表 ----

/** Bearer 令牌 → { userId, grantId, clientId, clientName } 或 undefined（不存在、过期或已被吊销）。
 *  clientName 是注册或元数据文档里的 client_name，只给用量归类（#1659）；客户端行缺失时是 null，登录仍成功。 */
export async function resolveAccessToken(env, bearer, now = Date.now) {
  if (!bearer.startsWith(TOKEN_PREFIX) || bearer.length > 128) return undefined;
  const row = await env.DB.prepare(
    `SELECT g.id AS grantId, g.user_id AS userId, g.client_id AS clientId, c.client_name AS clientName
     FROM mcp_oauth_tokens t JOIN mcp_oauth_grants g ON g.id = t.grant_id
     LEFT JOIN mcp_oauth_clients c ON c.client_id = g.client_id
     WHERE t.token_hash = ? AND t.kind = 'access' AND t.expires_at > ?`,
  ).bind(await hashToken(bearer), nowSeconds(now)).first();
  return row ?? undefined;
}

/** 回调地址的主机（去重，最多 3 个），用来区分同名的客户端。只给主机，不给路径和查询。 */
function redirectHosts(json) {
  try {
    return [...new Set(JSON.parse(json).map((u) => new URL(u).host))].slice(0, 3).join("、");
  } catch {
    return "";
  }
}

/** 这个账号已授权的客户端，新的在前。不含令牌；回调地址只给主机。 */
export async function listGrants(env, userId) {
  const { results } = await env.DB.prepare(
    `SELECT g.id, c.client_name AS name, c.redirect_uris AS redirectUris, g.created_at AS createdAt
     FROM mcp_oauth_grants g JOIN mcp_oauth_clients c ON c.client_id = g.client_id
     WHERE g.user_id = ? ORDER BY g.created_at DESC, g.id LIMIT 100`,
  ).bind(userId).all();
  return results.map((r) => ({ id: r.id, name: r.name, host: redirectHosts(r.redirectUris), createdAt: new Date(r.createdAt * 1000).toISOString() }));
}

/** 吊销一条授权。只能吊销自己的：user_id 对不上就当不存在。 */
export async function revokeGrant(env, userId, grantId) {
  const row = await env.DB.prepare("DELETE FROM mcp_oauth_grants WHERE id = ? AND user_id = ? RETURNING id").bind(grantId, userId).first();
  return !!row;
}

/** 定时清理：过期的授权码和令牌，以及注册后一直没人授权的客户端（账号删除时的授权与令牌由 0098 外键级联删除）。每次最多各 500 行。 */
export async function purgeOAuth(env, now = Date.now()) {
  const t = nowSeconds(() => now);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM mcp_oauth_codes WHERE rowid IN (SELECT rowid FROM mcp_oauth_codes WHERE expires_at < ? LIMIT 500)").bind(t),
    env.DB.prepare("DELETE FROM mcp_oauth_tokens WHERE rowid IN (SELECT rowid FROM mcp_oauth_tokens WHERE expires_at < ? LIMIT 500)").bind(t),
    env.DB.prepare(
      `DELETE FROM mcp_oauth_clients WHERE client_id IN (
         SELECT client_id FROM mcp_oauth_clients c WHERE created_at < ? AND NOT EXISTS (SELECT 1 FROM mcp_oauth_grants g WHERE g.client_id = c.client_id) LIMIT 500)`,
    ).bind(t - 86_400),
  ]);
}
