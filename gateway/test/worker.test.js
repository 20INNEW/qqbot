import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import worker, { HEADER_RULES, accessEmail } from "../worker/index.js";
import { sniffContentType } from "../worker/support-blobs.js";

const HOST = "qq.example";
const env = (over = {}) => ({ ALLOWED_HOSTS: HOST, ASSETS: assets(), ...over });
function assets(files = { "/index.html": "<!doctype html>", "/robots.txt": "User-agent: *\nDisallow: /\n", "/assets/app-abcdef12.js": "x" }) {
  const seen = [];
  return { seen, fetch: async (req) => { seen.push(new URL(req.url).pathname); const body = files[new URL(req.url).pathname]; return body === undefined ? new Response("missing", { status: 404 }) : new Response(body, { status: 200 }); } };
}
function capture(status = 200, headers = {}, body = "ok") {
  const cap = {};
  cap.fetch = async (url, init) => { cap.url = url; cap.init = init; return new Response(body, { status, headers }); };
  return cap;
}
const req = (path, init = {}, host = HOST) => new Request(`https://${host}${path}`, init);

test("API fails closed on missing or disallowed host; unknown /api/* paths return 404 JSON", async () => {
  const missingHost = await worker.fetch(req("/api/public/meta"), env({ ALLOWED_HOSTS: "" }));
  assert.equal(missingHost.status, 503);
  assert.equal(await missingHost.text(), "gateway not configured");

  const emptyHost = await worker.fetch(req("/api/public/meta"), env({ ALLOWED_HOSTS: " , " }));
  assert.equal(emptyHost.status, 503);

  for (const r of [
    req("/api/public/meta", {}, "qqbot-dashboard.someone.workers.dev"),
    req("/api/public/meta", { headers: { "x-forwarded-host": HOST } }, "preview.example"),
  ]) {
    const wrong = await worker.fetch(r, env());
    assert.equal(wrong.status, 404);
    assert.equal(wrong.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(await wrong.text(), "not found");
  }

  for (const path of ["/api/public/nonexistent", "/api/public/qa", "/api/public/recent", "/api/unknown"]) {
    for (const method of ["GET", "HEAD"]) {
      const res = await worker.fetch(req(path, { method }), env());
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
      assert.deepEqual(await res.json(), { error: "not found" });
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("x-robots-tag"), "noindex");
    }
  }
});

test("static: /about/architecture serves its prerendered shell (#1062)", async () => {
  const files = {
    "/index.html": "<html><head></head><body><div id=\"root\"></div></body></html>",
    "/architecture.html": "<html><head><title>技术架构 · 夹夹</title></head><body><div id=\"root\"><article id=\"architecture-ssr\"></article></div></body></html>",
  };
  const site = env({ ASSETS: assets(files) });
  const res = await worker.fetch(req("/about/architecture"), site);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /architecture-ssr/);
  assert.equal((await worker.fetch(req("/architecture.html"), site)).status, 404);
});

test("static: /updates serves its prerendered shell, decorated like index.html; a build without it falls back (#1002)", async () => {
  const files = { "/index.html": "<html><head></head><body><div id=\"root\"></div></body></html>", "/updates.html": "<html><head><title>更新公告 · 夹夹</title></head><body><div id=\"root\"><article id=\"updates-ssr\"></article></div></body></html>" };
  const site = env({ ASSETS: assets(files), UMAMI_DEBUG: "1" });
  const res = await worker.fetch(req("/updates"), site);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /updates-ssr/);
  assert.match(html, /qqbot-umami-debug/, "the same shell decoration as index.html");
  assert.equal((await worker.fetch(req("/updates", { method: "HEAD" }), site)).status, 200);
  assert.equal((await worker.fetch(req("/updates.html"), site)).status, 404, "only /updates, no second address");
  const withMail = env({ ASSETS: assets({ ...files, "/release-latest.json": "{}" }) });
  assert.equal((await worker.fetch(req("/release-latest.json"), withMail)).status, 404, "#1035: the release mail's file is not a public address");
  const old = await worker.fetch(req("/updates"), env({ ASSETS: assets({ "/index.html": "<!doctype html>" }) }));
  assert.equal(old.status, 200);
  assert.equal(await old.text(), "<!doctype html>");
  const staging = await worker.fetch(req("/updates"), env({ ASSETS: assets(files), ROBOTS_NOINDEX: "1" }));
  assert.equal(staging.headers.get("x-robots-tag"), "noindex, nofollow");
});

test("static: SPA routes serve the shell, hashed assets, robots and site icons are served, everything else is 404", async () => {
  const e = env();
  const site = { ...e, ASSETS: assets({ "/favicon.ico": "i", "/favicon.svg": "<svg/>", "/apple-touch-icon.png": "p", "/og.png": "p", "/mail-mascot.png": "p" }) };
  for (const path of ["/", "/index.html", "/admin", "/admin/", "/discussions", "/trends", "/reports", "/interviews", "/about", "/about/architecture", "/picks", "/topics", "/entries", "/search", "/login", "/account", "/account/bind", "/home", "/home/profile", "/updates"]) {
    const res = await worker.fetch(req(path), e);
    assert.equal(res.status, 200, path);
    assert.equal(await res.text(), "<!doctype html>", path);
  }
  assert.equal((await worker.fetch(req("/assets/app-abcdef12.js"), e)).status, 200);
  assert.equal((await worker.fetch(req("/robots.txt"), e)).status, 200);
  for (const path of ["/favicon.ico", "/favicon.svg", "/apple-touch-icon.png", "/og.png", "/mail-mascot.png"]) {
    const res = await worker.fetch(req(path), site);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("cache-control"), "public, max-age=0, must-revalidate", path);
  }
  for (const path of ["/topics/agent-engineering", "/topics/agent-engineering/memory"]) {
    const res = await worker.fetch(req(path), e);
    assert.equal(res.status, 200, path);
    assert.equal(await res.text(), "<!doctype html>", path);
  }
  for (const path of ["/README.md", "/og.jpg", "/favicon.png", "/assets/og.png", "/mail-mascot.jpg", "/assets/app.js", "/assets/missing-abcdef12.js", "/admin/raw", "/.env", "/index.htm", "/discussions/x", "/entries/x", "/topic", "/topics/Bad", "/topics/a/b/c", "/topics/Agent", "/k/not_valid", "/k/a/b"]) {
    const res = await worker.fetch(req(path), e);
    assert.equal(res.status, 404, path);
    assert.match(res.headers.get("content-type"), /^text\/plain/, path);
  }
  assert.equal((await worker.fetch(req("/", { method: "POST", body: "x" }), e)).status, 405);
});

// #1437: the Worker's page routes are exact and case-sensitive, like the frontend's isAdminPath. `/Admin` is not the
// admin shell: it is a 404 here (not a soft 200), so the public site and the Worker agree.
test("static: /Admin and other look-alikes are not the admin shell", async () => {
  const e = env();
  for (const path of ["/admin", "/admin/"]) assert.equal((await worker.fetch(req(path), e)).status, 200, path);
  for (const path of ["/Admin", "/ADMIN", "/Admin/", "/administrator", "/admin2", "/admin/data"]) {
    const res = await worker.fetch(req(path), e);
    assert.equal(res.status, 404, path);
    assert.match(res.headers.get("content-type"), /^text\/plain/, path);
  }
});

test("static pages do not depend on the API host allowlist", async () => {
  const res = await worker.fetch(req("/", {}, "qqbot-dashboard.someone.workers.dev"), env());
  assert.equal(res.status, 200);
});


// #1528: handleOAuth sets public, max-age=300 on the discovery documents. The HTML catch-all in
// HEADER_RULES used to replace that with max-age=0, must-revalidate, which is what staging returned.
test("oauth discovery keeps the handler cache header (#1528)", async () => {
  const e = env({ MCP_ENABLED: "1" });
  const csp = "default-src 'none'; script-src 'self'";
  for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    const res = await worker.fetch(req(path), e);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("cache-control"), "public, max-age=300", path);
    assert.match(res.headers.get("content-security-policy") ?? "", new RegExp(csp.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), path);
    assert.equal(res.headers.get("x-frame-options"), "DENY", path);
  }
  const body = await (await worker.fetch(req("/.well-known/oauth-authorization-server"), e)).json();
  assert.equal(body.issuer, `https://${HOST}`);
  const off = await worker.fetch(req("/.well-known/oauth-authorization-server"), env({ MCP_ENABLED: "0" }));
  assert.equal(off.status, 404);
  assert.equal(off.headers.get("cache-control"), "no-store", "a 404 while MCP is off is not cached as a missing server");
  const token = await worker.fetch(req("/oauth/token", { method: "POST", body: "grant_type=password" }), e);
  assert.equal(token.headers.get("cache-control"), "no-store");
  const html = await worker.fetch(req("/"), e);
  assert.equal(html.headers.get("cache-control"), "public, max-age=0, must-revalidate");
});

test("response headers: security headers everywhere; revalidate HTML, immutable hashed assets, no-store API", async () => {
  const cap = capture(404, { "cache-control": "public, max-age=99", "content-type": "application/json" }, "{}");
  const e = env();
  const html = await worker.fetch(req("/reports?view=reports&id=daily-2026-09-08"), e, undefined, { dispatch: cap.fetch });
  const asset = await worker.fetch(req("/assets/app-abcdef12.js"), e);
  const missing = await worker.fetch(req("/nope"), e);
  const api = await worker.fetch(req("/api/public/reports?id=x"), e, undefined, { dispatch: cap.fetch });
  assert.equal(html.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(missing.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.equal(api.status, 404);
  assert.equal(api.headers.get("cache-control"), "no-store");
  assert.equal(api.headers.get("content-type"), "application/json", "API 4xx keeps its own body type, never HTML");
  const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
  for (const res of [html, asset, missing, api]) {
    assert.equal(res.headers.get("content-security-policy"), csp);
    assert.match(res.headers.get("content-security-policy"), /font-src 'self' data:/);
    assert.doesNotMatch(res.headers.get("content-security-policy"), /cloudflareinsights/, "umami is the only analytics source (#793)");
    assert.doesNotMatch(res.headers.get("content-security-policy"), /\*/);
    assert.doesNotMatch(res.headers.get("content-security-policy"), /(?:^|\s)(?:https?|wss?|blob):(?!\/\/)/);
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
  }
});

test("wrangler config keeps secrets and domains out of the repository", () => {
  const raw = fs.readFileSync(new URL("../wrangler.example.jsonc", import.meta.url), "utf8");
  const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ""));
  assert.equal(config.keep_vars, true);
  assert.equal(config.assets.run_worker_first, true);
  assert.equal(config.assets.directory, "./public");
  for (const key of ["vars", "routes", "route"]) assert.equal(key in config, false, key);
  assert.doesNotMatch(raw, /GATEWAY_KEY\s*[:=]|joyehuang|jiajia/);
  // staging (#282, #1742): noindex, and only feature/canary route groups in EDGE_ROUTES.
  const staging = config.env.staging;
  assert.equal(staging.name, "qqbot-dashboard-staging");
  assert.notEqual(staging.name, config.name);
  assert.deepEqual(staging.vars, {
    ROBOTS_NOINDEX: "1",
    ENVIRONMENT: "staging",
    EDGE_ROUTES: [
      "public-discussions",
      "public-weekly",
      "admin-weekly-picks",
      "admin-weekly-publish",
    ].join(","),
    MEMBER_PROFILES: "on",
    MCP_ENABLED: "1",
    COPILOTKIT_AT_EDGE: "1",
  });
  assert.equal(Object.keys(staging.vars).some((key) => key.startsWith("ROUTE_")), false);
  // #1391: the CopilotKit runtime is on by default in staging only; production turns it on in the console.
  assert.equal(config.vars?.COPILOTKIT_AT_EDGE, undefined);
  // #1035: the subscription mail's cron in both; its switch stays in the console (keep_vars), so a rollback survives.
  assert.deepEqual(config.triggers, { crons: ["*/10 * * * *"] });
  assert.deepEqual(staging.triggers, { crons: ["*/10 * * * *"] });
  assert.doesNotMatch(raw, /"SUBSCRIPTION_MAIL/);
  for (const key of ["routes", "route", "assets", "keep_vars"]) assert.equal(key in staging, false, key);
  // #324: one D1 database and one limiter namespace each; staging never shares production's.
  const [prodDb] = config.d1_databases, [stagingDb] = staging.d1_databases;
  assert.deepEqual([prodDb.binding, stagingDb.binding], ["DB", "DB"]);
  assert.notEqual(prodDb.database_id, stagingDb.database_id);
  assert.equal(prodDb.migrations_dir, "migrations");
  assert.notEqual(config.ratelimits[0].namespace_id, staging.ratelimits[0].namespace_id);
  assert.deepEqual(config.ratelimits.map(item => item.name), ["AUTH_LIMIT", "SEARCH_LIMIT", "MCP_LIMIT"]);
  assert.deepEqual(staging.ratelimits.map(item => item.name), ["AUTH_LIMIT", "SEARCH_LIMIT", "MCP_LIMIT"]);
  // #1186: anonymous MCP calls per client per minute; each environment counts in its own namespace.
  assert.deepEqual(config.ratelimits[2].simple, { limit: 60, period: 60 });
  assert.deepEqual(staging.ratelimits[2].simple, { limit: 60, period: 60 });
  assert.equal(new Set([...config.ratelimits, ...staging.ratelimits].map(item => item.namespace_id)).size, 6);
  assert.equal(config.ratelimits[1].simple.limit, 30);
  assert.equal(staging.ratelimits[1].simple.limit, 30);
  assert.equal(config.ratelimits[1].simple.period, 60);
  assert.notEqual(config.ratelimits[1].namespace_id, staging.ratelimits[1].namespace_id);
  assert.notEqual(config.ratelimits[0].namespace_id, config.ratelimits[1].namespace_id);
  assert.notEqual(staging.ratelimits[0].namespace_id, staging.ratelimits[1].namespace_id);
  // #537 / #541 / #735: production binds the support bucket, the web turn log, and the session bucket the
  // workspace group reads (#856; the production group Worker writes the same qqbot-sessions), and the
  // group-file archive (#915, #331). This file does not create a bucket.
  assert.deepEqual(config.r2_buckets, [
    { binding: "SUPPORT_BUCKET", bucket_name: "qqbot-feedback" },
    { binding: "AGENT_LOG_BUCKET", bucket_name: "qqbot-agent-logs" },
    { binding: "SESSION_BUCKET", bucket_name: "qqbot-sessions" },
    { binding: "GROUP_FILE_BUCKET", bucket_name: "qqbot-group-files" },
  ]);
  // Production never points at a staging bucket, and no bucket is shared between the two.
  for (const bucket of config.r2_buckets) assert.doesNotMatch(bucket.bucket_name, /staging/, bucket.binding);
  const stagingBuckets = new Set(staging.r2_buckets.map((bucket) => bucket.bucket_name));
  for (const bucket of config.r2_buckets) assert.equal(stagingBuckets.has(bucket.bucket_name), false, bucket.bucket_name);
  assert.deepEqual(staging.r2_buckets, [
    { binding: "SUPPORT_BUCKET", bucket_name: "qqbot-feedback-staging" },
    { binding: "SESSION_BUCKET", bucket_name: "qqbot-sessions-staging" },
    { binding: "GROUP_FILE_BUCKET", bucket_name: "qqbot-group-files-staging" },
    { binding: "AGENT_LOG_BUCKET", bucket_name: "qqbot-agent-logs-staging" },
  ]);
  assert.doesNotMatch(raw, /r2\.dev/);
  assert.doesNotMatch(JSON.stringify(config), /GATEWAY_KEY|UPSTREAM_ORIGIN|PUBLIC_READ_ORIGIN|TUNNEL_OFFLINE|ACCOUNTS_AT_EDGE|ACCOUNT_SECRET|ACCOUNTS_SQL_KEY|MAIL_TOKEN|GROUP_FILES_SQL_KEY|GROUP_FILES_R2_KEY|WEB_AGENT_AT_EDGE|WEB_AGENT_SQL_KEY|AI_GATEWAY_TOKEN/);
});

test("public search is limited once per request before dispatch (#684)", async () => {
  let calls = 0;
  const dispatch = async () => {
    calls += 1;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  let n = 0;
  let key = "";
  const limit = { limit: async ({ key: next }) => { n += 1; key = next; return { success: n <= 30 }; } };
  const headers = { "cf-connecting-ip": "198.51.100.9" };
  const limited = env({ SEARCH_LIMIT: limit });
  for (let i = 0; i < 10; i++) {
    const res = await worker.fetch(req(`/api/public/search?q=w${i}`, { headers }), limited, undefined, { dispatch });
    assert.equal(res.status, 200, String(i));
  }
  assert.equal(calls, 10);
  assert.equal(key, "198.51.100.9");
  for (let i = 10; i < 30; i++) assert.equal((await worker.fetch(req(`/api/public/search?q=w${i}`, { headers }), limited, undefined, { dispatch })).status, 200);
  const denied = await worker.fetch(req("/api/public/search?q=too-many", { headers }), limited, undefined, { dispatch });
  assert.equal(denied.status, 429);
  assert.equal(calls, 30);
  assert.equal((await denied.json()).error, "请求过于频繁，请稍后重试");
  assert.equal(n, 31, "the denied search is the thirty-first count");
  assert.equal((await worker.fetch(req("/api/public/meta", { headers }), limited, undefined, { dispatch })).status, 200);
  assert.equal(n, 31, "a non-search public route does not consume the search limit");
  assert.equal(calls, 31);
  const open = await worker.fetch(req("/api/public/search?q=open", { headers }), env(), undefined, { dispatch });
  assert.equal(open.status, 200, "missing SEARCH_LIMIT still dispatches");
  assert.equal(calls, 32);
  assert.equal(n, 31, "a request without the binding does not touch this counter");
});

test("gateway wrangler keeps workers.dev and preview URLs off (#602)", () => {
  const raw = fs.readFileSync(new URL("../wrangler.example.jsonc", import.meta.url), "utf8");
  const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ""));
  // Top level is the production deploy. Named envs inherit these two fields.
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  for (const envConfig of Object.values(config.env ?? {})) {
    assert.equal(envConfig.workers_dev ?? config.workers_dev, false);
    assert.equal(envConfig.preview_urls ?? config.preview_urls, false);
  }
});

test("run-now buttons (#851): each deploy binds its own group Worker, and the switch stays in the dashboard", () => {
  const parse = (raw) => JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ""));
  const config = parse(fs.readFileSync(new URL("../wrangler.example.jsonc", import.meta.url), "utf8"));
  const group = parse(fs.readFileSync(new URL("../../group-agent/wrangler.example.jsonc", import.meta.url), "utf8"));
  assert.deepEqual(config.services, [{ binding: "GROUP_JOBS", service: group.env.production.name }]);
  assert.deepEqual(config.env.staging.services, [{ binding: "GROUP_JOBS", service: group.name }]);
  assert.equal(config.env.staging.vars.ENVIRONMENT, "staging");
  assert.notEqual(config.vars?.ENVIRONMENT, "staging");
  // keep_vars keeps the console rollback value ("0"); a value written here would undo it at the next deploy.
  for (const vars of [config.vars, config.env.staging.vars]) assert.equal("ADMIN_JOBS_AT_EDGE" in (vars ?? {}), false);
});

test("staging noindex: every response is marked and robots.txt blocks everything; production marks only the API", async () => {
  const prod = env(), staging = env({ ROBOTS_NOINDEX: "1" });
  const dispatch = capture(200, { "content-type": "application/json" }, "{}").fetch;
  for (const path of ["/", "/reports", "/assets/app-abcdef12.js", "/nope", "/api/public/meta"]) {
    assert.equal((await worker.fetch(req(path), staging, undefined, { dispatch })).headers.get("x-robots-tag"), "noindex, nofollow", path);
    assert.equal((await worker.fetch(req(path), prod, undefined, { dispatch })).headers.get("x-robots-tag"), path.startsWith("/api/") ? "noindex" : null, path);
  }
  const robots = await worker.fetch(req("/robots.txt"), staging);
  assert.equal(robots.status, 200);
  assert.equal(await robots.text(), "User-agent: *\nDisallow: /\n", "not even the card crawler");
  assert.match(robots.headers.get("content-security-policy"), /default-src 'none'/, "security headers still apply");
  assert.equal((await worker.fetch(req("/robots.txt", { method: "POST" }), staging)).status, 405);
  for (const value of ["0", "true", ""]) assert.equal((await worker.fetch(req("/"), env({ ROBOTS_NOINDEX: value }))).headers.get("x-robots-tag"), null, value);
});

test("staging behind Access: the shell asks the UI to send cookies with public requests; production is untouched (#360)", async () => {
  const shell = "<!doctype html><html><head><title>x</title></head><body></body></html>";
  const files = { "/index.html": shell, "/assets/app-abcdef12.js": "</head>" };
  const gated = env({ ACCESS_TEAM_DOMAIN: "team-example.cloudflareaccess.com", ACCESS_AUD: "aud-example-123", ASSETS: assets(files) });
  const mark = '<meta name="qqbot-public-credentials" content="same-origin">';
  for (const path of ["/", "/home", "/admin"]) {
    const res = await worker.fetch(req(path), gated);
    assert.equal(res.status, 200, path);
    assert.equal(await res.text(), shell.replace("</head>", `${mark}</head>`), path);
    assert.match(res.headers.get("content-security-policy"), /default-src 'none'/, path);
  }
  assert.equal(await (await worker.fetch(req("/assets/app-abcdef12.js"), gated)).text(), "</head>", "only the shell is marked");
  for (const over of [{}, { ACCESS_TEAM_DOMAIN: "team-example.cloudflareaccess.com" }, { ACCESS_AUD: "aud-example-123" }]) {
    assert.equal(await (await worker.fetch(req("/"), env({ ...over, ASSETS: assets(files) }))).text(), shell, JSON.stringify(over));
  }
});

// ── staging: Cloudflare Access as the admin login (#345) ──
const TEAM = "team-example.cloudflareaccess.com", AUD = "aud-example-123";
const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const other = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1", alg: "RS256" };
async function jwt(claims = {}, { kid = "k1", key = pair.privateKey, alg = "RS256" } = {}) {
  const h = enc({ alg, kid, typ: "JWT" }), p = enc({ aud: [AUD], iss: `https://${TEAM}`, exp: Math.floor(Date.now() / 1000) + 600, email: "admin@example.org", ...claims });
  const sig = Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${h}.${p}`))).toString("base64url");
  return `${h}.${p}.${sig}`;
}
const certs = async (url) => { assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`); return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "content-type": "application/json" } }); };
const accessEnv = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
const withToken = async (token) => req("/api/me", { headers: { "cf-access-jwt-assertion": token } });

test("Access JWT: only a valid token for this app yields the email", async () => {
  assert.equal(await accessEmail(await withToken(await jwt()), accessEnv, certs), "admin@example.org");
  const bad = [
    await jwt({}, { key: other.privateKey }),
    await jwt({ aud: ["someone-else"] }),
    await jwt({ iss: "https://evil.cloudflareaccess.com" }),
    await jwt({ exp: Math.floor(Date.now() / 1000) - 10 }),
    await jwt({}, { kid: "unknown" }),
    await jwt({ email: "not-an-email" }),
    (await jwt()).replace(/\.[^.]+$/, ".AAAA"),
    "garbage",
  ];
  for (const t of bad) assert.equal(await accessEmail(await withToken(t), accessEnv, certs), null, t.slice(0, 40));
  const alg = await jwt();
  const [, p, s] = alg.split(".");
  assert.equal(await accessEmail(await withToken(`${enc({ alg: "none", kid: "k1" })}.${p}.${s}`), accessEnv, certs), null, "alg none");
  // Production: no variables, so even a valid token does nothing and no key is fetched.
  assert.equal(await accessEmail(await withToken(await jwt()), {}, async () => { throw new Error("must not fetch"); }), null);
  assert.equal(await accessEmail(await withToken(await jwt()), { ACCESS_TEAM_DOMAIN: "evil.example.com", ACCESS_AUD: AUD }, certs), null, "team must be a cloudflareaccess.com host");
});

const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test("support attachment type comes from the bytes (#537)", () => {
  assert.equal(sniffContentType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(sniffContentType(pngBytes), "image/png");
  assert.equal(sniffContentType(Uint8Array.from(Buffer.from("GIF89ahello"))), "image/gif");
  assert.equal(sniffContentType(Uint8Array.from(Buffer.from("GIF87ahello"))), "image/gif");
  const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]);
  assert.equal(sniffContentType(Uint8Array.from(webp)), "image/webp");
  assert.equal(sniffContentType(Uint8Array.from(Buffer.from("%PDF-1.4\n"))), "application/pdf");
  assert.equal(sniffContentType(Uint8Array.from(Buffer.from("hello"))), undefined);
});

test("#326: copilotkit stays behind COPILOTKIT_AT_EDGE", async () => {
  const copilotOff = await worker.fetch(req("/api/agent/ag-ui/copilotkit", { method: "POST", body: "{}" }), env());
  assert.equal(copilotOff.status, 404);
  assert.deepEqual(await copilotOff.json(), { error: "not found" });
});

test("#324: unknown and removed /api/internal/ paths are 404 and never dispatched", async () => {
  let dispatched = 0;
  const dispatch = async () => { dispatched += 1; return new Response("{}"); };
  for (const path of ["/api/internal", "/api/internal/", "/api/internal/accounts-sql/", "/api/internal/accounts-sql/x", "/api/internal/entries-sql/", "/api/internal/forms-sql/", "/api/internal/forms-sql/x", "/api/internal/conversation-sql/", "/api/internal/conversation-sql/x", "/api/internal/group-files-sql/", "/api/internal/group-files-r2/", "/api/internal/sessions-r2/", "/api/internal/web-agent-sql/", "/api/internal/web-agent-sql/x", "/api/internal/workspace-index", "/api/internal/agent-bridge/send", "/api/internal/other"]) {
    const res = await worker.fetch(req(path, { method: "POST", body: "{}" }), env(), undefined, { dispatch });
    assert.equal(res.status, 404, path);
  }
  assert.equal(dispatched, 0);
});

const QA = "0123456789abcdef01234567";
const QA_CODE = QA.slice(0, 8);
const CANONICAL = `/qa/${QA_CODE}-%E9%97%AE%E9%A2%98`;

test("Q&A permalink: wrong slug 301s to canonical; failed lookups stay safe", async () => {
  const dispatch = async (request) => {
    const u = new URL(request.url);
    if (u.pathname === "/api/public/conversations" && u.searchParams.get("id") === QA_CODE) {
      return Response.json({ items: [{
        kind: "qa", id: QA, t: "2026-10-01T08:00:00.000Z", code: QA_CODE, path: CANONICAL,
        question: { speaker: "群友1", text: "问题" }, answer: { speaker: "bot", text: "答" },
      }] });
    }
    return new Response(null, { status: 503 });
  };
  const redir = await worker.fetch(req(`/qa/${QA_CODE}-wrong`), env(), undefined, { dispatch });
  assert.equal(redir.status, 301);
  assert.equal(redir.headers.get("location"), CANONICAL);

  const open = await worker.fetch(req(`/?view=qa&id=${QA}`), env(), undefined, { dispatch });
  assert.equal(open.status, 200);
  assert.equal(await open.text(), "<!doctype html>");

  const entries = await worker.fetch(req(`/entries?id=${QA}`), env(), undefined, { dispatch });
  assert.equal(entries.status, 503, "a failed entry lookup is not a Q&A redirect");
  assert.equal(entries.headers.get("location"), null);
  assert.equal(await entries.text(), "答案暂时不可用");
  assert.equal(entries.headers.get("cache-control"), "no-store");

  const down = await worker.fetch(req(`/qa/${QA_CODE}-wrong`), env(), undefined, { dispatch: async () => { throw new Error("down"); } });
  assert.equal(down.status, 200);
  assert.equal(await down.text(), "<!doctype html>");
});

test("#515: production pages are open to every crawler, AI crawlers included; API JSON is never indexed", async () => {
  const dispatch = capture(200, { "content-type": "application/json" }, "{}").fetch;
  for (const ua of ["Mozilla/5.0 (compatible; Googlebot/2.1)", "Mozilla/5.0 (compatible; GPTBot/1.2)", "ClaudeBot/1.0", "PerplexityBot/1.0", "Baiduspider"]) {
    const page = await worker.fetch(req("/discussions", { headers: { "user-agent": ua } }), env(), undefined, { dispatch });
    assert.equal(page.status, 200, ua);
    assert.equal(page.headers.get("x-robots-tag"), null, ua);
    const api = await worker.fetch(req("/api/public/meta", { headers: { "user-agent": ua } }), env(), undefined, { dispatch });
    assert.equal(api.headers.get("x-robots-tag"), "noindex", ua);
  }
  const robots = await (await worker.fetch(req("/robots.txt"), env())).text();
  assert.match(robots, /^User-agent: \*\nAllow: \/api\/public\/\nDisallow: \/api\/\n/);
  assert.doesNotMatch(robots, /^Disallow: \/$/m);
  const staging = await (await worker.fetch(req("/robots.txt"), env({ ROBOTS_NOINDEX: "1" }))).text();
  assert.equal(staging, "User-agent: *\nDisallow: /\n", "staging stays closed");
});
