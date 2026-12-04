// #1186, #1296: /mcp protocol layer. Checks the HTTP and JSON-RPC rules in the contract
// (https://github.com/Joye-Co/jiajia-mcp/blob/main/docs/mcp.md「端点和协议」「错误」), that every request needs a signed-in account, and that tools/prompts come from vendor/jiajia-mcp
// (plus the account tools). The account itself is stubbed here; test/mcp-account.ts runs the real keys. Synthetic hosts only.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { decodeHeaderValue, handleMcp, supportedVersions } from "../worker/mcp.js";
import TOOLS from "../vendor/jiajia-mcp/tools.json" with { type: "json" };
import PROMPTS from "../vendor/jiajia-mcp/prompts.json" with { type: "json" };
import COMPAT from "../vendor/jiajia-mcp/compat.json" with { type: "json" };
import INSTRUCTIONS from "../vendor/jiajia-mcp/instructions.json" with { type: "json" };

const MODERN = "2026-07-28";
const LEGACY = "2025-11-25";
// #1534：兼容清单里联调确认过的版本（jiajia-mcp v0.1.0-rc.4，#1533），新的在前。
const VERIFIED = ["2026-07-28", "2025-11-25", "2025-06-18"];
const ENV = { ALLOWED_HOSTS: "mcp.example", MCP_ENABLED: "1", MCP_TRIAL_VERSIONS: `${MODERN},${LEGACY}` };
const URL_ = "https://mcp.example/mcp";
const BASE = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const ACCOUNT = { userId: "u1", tier: "account", via: "key", credentialId: "k1", viewer: { tier: "email", userId: "u1" } };
const signedIn = async () => ({ account: ACCOUNT });

function post(body, headers = {}, { env = ENV, url = URL_, method = "POST", ...deps } = {}) {
  const init = { method, headers: { ...BASE, ...headers } };
  if (method === "POST") init.body = typeof body === "string" ? body : JSON.stringify(body);
  return handleMcp(new Request(url, init), env, { waitUntil() {} }, { authenticate: signedIn, ...deps });
}

const meta = (version = MODERN) => ({
  "io.modelcontextprotocol/protocolVersion": version,
  "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
});

function modern(method, params = {}, extra = {}) {
  const headers = { "mcp-protocol-version": MODERN, "mcp-method": method };
  if (params.name !== undefined) headers["mcp-name"] = params.name;
  return post({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta() } }, { ...headers, ...extra });
}

const legacy = (method, params = {}, headers = { "mcp-protocol-version": LEGACY }) =>
  post({ jsonrpc: "2.0", id: 7, method, params }, headers);

test("switch, host and origin are checked before anything else", async () => {
  assert.equal((await post({}, {}, { env: { MCP_ENABLED: "1" } })).status, 503);
  assert.equal((await post({}, {}, { url: "https://other.example/mcp" })).status, 404);
  assert.equal((await post({}, {}, { env: { ...ENV, MCP_ENABLED: "0" } })).status, 404);
  assert.equal((await post({}, {}, { env: { ...ENV, MCP_ENABLED: undefined } })).status, 404);
  assert.equal((await post({}, { origin: "https://evil.example" })).status, 403);
  assert.equal((await post({}, { origin: "http://mcp.example" })).status, 403);
  assert.equal((await modern("ping", {}, { origin: "https://mcp.example" })).status, 200);
});

test("GET and DELETE are 405", async () => {
  for (const method of ["GET", "DELETE"]) {
    const res = await post(undefined, {}, { method });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "POST");
  }
});

test("no anonymous layer: every request needs an account, and the 401 says where to get a key", async () => {
  const seen = [];
  for (const failure of ["login_required", "invalid_credential"]) {
    const authenticate = async (request) => { seen.push(request.headers.get("authorization")); return { failure }; };
    // Even a ping, an initialize and a body that is not JSON are refused before anything is parsed.
    for (const [body, headers] of [
      [{ jsonrpc: "2.0", id: 1, method: "ping", params: { _meta: meta() } }, { "mcp-protocol-version": MODERN, "mcp-method": "ping" }],
      [{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: LEGACY } }, {}],
      ["{not json", {}],
    ]) {
      const res = await post(body, headers, { authenticate });
      assert.equal(res.status, 401, failure);
      // #1297: the challenge is what an OAuth client discovers the authorization server from; a bad credential adds error="invalid_token".
      assert.equal(res.headers.get("www-authenticate"), (failure === "invalid_credential" ? 'Bearer error="invalid_token", ' : "Bearer ")
        + 'resource_metadata="https://mcp.example/.well-known/oauth-protected-resource/mcp", scope="mcp"');
      const { error } = await res.json();
      assert.equal(error.code, -32001);
      assert.match(error.message, /mcp\.example/);
      assert.match(error.message, /Authorization: Bearer|key/);
      assert.equal(error.data.keyUrl, "https://mcp.example/login?next=%2Faccount");
    }
  }
  assert.deepEqual([...new Set(seen)], [null], "the stub saw the request as sent");
  const withSite = await post({}, {}, { authenticate: async () => ({ failure: "login_required" }), env: { ...ENV, PUBLIC_SITE_URL: "https://site.example/" } });
  assert.equal((await withSite.json()).error.data.keyUrl, "https://site.example/login?next=%2Faccount");
  assert.equal((await post({}, {}, { authenticate: async () => ({ failure: "unavailable" }) })).status, 503);
});

test("the account is checked after the switch, host, origin and method, before the body", async () => {
  const authenticate = async () => { throw new Error("must not run"); };
  assert.equal((await post({}, {}, { env: { MCP_ENABLED: "1" }, authenticate })).status, 503);
  assert.equal((await post({}, {}, { url: "https://other.example/mcp", authenticate })).status, 404);
  assert.equal((await post({}, { origin: "https://evil.example" }, { authenticate })).status, 403);
  assert.equal((await post(undefined, {}, { method: "GET", authenticate })).status, 405);
});

test("parse errors, batches and malformed requests are JSON-RPC errors", async () => {
  const parse = await post("{not json", { "mcp-protocol-version": MODERN });
  assert.equal(parse.status, 400);
  assert.equal((await parse.json()).error.code, -32700);
  const batch = await post([{ jsonrpc: "2.0", id: 1, method: "ping" }]);
  assert.equal((await batch.json()).error.code, -32600);
  const bad = await post({ jsonrpc: "1.0", id: 1, method: "ping" });
  assert.equal((await bad.json()).error.code, -32600);
  assert.equal((await post("x".repeat(17 * 1024))).status, 413);
});

test("modern requests: headers must match the body (-32020) before the version is checked (-32022)", async () => {
  const mismatch = async (extra) => {
    const res = await modern("tools/call", { name: "search", arguments: { query: "缓存" } }, extra);
    assert.equal(res.status, 400);
    return (await res.json()).error.code;
  };
  assert.equal(await mismatch({ "mcp-method": "tools/list" }), -32020);
  assert.equal(await mismatch({ "mcp-name": "get_answer" }), -32020);
  assert.equal(await mismatch({ "mcp-protocol-version": LEGACY }), -32020);
  const encoded = await modern("tools/call", { name: "search", arguments: { query: "缓存" } }, { "mcp-name": `=?base64?${btoa("search")}?=` });
  assert.equal(encoded.status, 200, "an encoded Mcp-Name that decodes to the body value is a match");

  const res = await post(
    { jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: meta("2099-01-01") } },
    { "mcp-protocol-version": "2099-01-01", "mcp-method": "tools/list" },
  );
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error.code, -32022);
  assert.deepEqual(body.error.data, { supported: VERIFIED, requested: "2099-01-01" });
});

test("only the compatibility list plus MCP_TRIAL_VERSIONS is supported; the list holds the verified versions (#1534)", async () => {
  assert.deepEqual(COMPAT.protocolVersions, VERIFIED);
  assert.deepEqual(supportedVersions({}), VERIFIED);
  assert.deepEqual(supportedVersions({ MCP_TRIAL_VERSIONS: "2099-01-01" }), ["2099-01-01", ...VERIFIED], "a trial version is added on top");
  // 像生产一样不设 MCP_TRIAL_VERSIONS：清单里每个旧一代版本都能完成 initialize，新一代能直接调用。
  const prod = { ...ENV, MCP_TRIAL_VERSIONS: "" };
  for (const version of VERIFIED.filter((v) => v < MODERN)) {
    const res = await handleMcp(new Request(URL_, {
      method: "POST",
      headers: BASE,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "t", version: "1" } } }),
    }), prod, {}, { authenticate: signedIn });
    const initBody = await res.json();
    assert.equal(initBody.result.protocolVersion, version, `initialize ${version}`);
    assert.equal(initBody.result.instructions, INSTRUCTIONS.instructions, `instructions ${version}`);
    const list = await handleMcp(new Request(URL_, {
      method: "POST",
      headers: { ...BASE, "mcp-protocol-version": version },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    }), prod, {}, { authenticate: signedIn });
    assert.equal((await list.json()).result.tools.length, TOOLS.tools.length, `tools/list ${version}`);
  }
  const modernProd = await handleMcp(new Request(URL_, {
    method: "POST",
    headers: { ...BASE, "mcp-protocol-version": MODERN, "mcp-method": "tools/list" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta() } }),
  }), prod, {}, { authenticate: signedIn });
  assert.equal((await modernProd.json()).result.tools.length, TOOLS.tools.length);
  // 不在清单里的版本照样拒绝。
  const unknown = await handleMcp(new Request(URL_, {
    method: "POST",
    headers: { ...BASE, "mcp-protocol-version": "2024-11-05" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
  }), prod, {}, { authenticate: signedIn });
  assert.equal((await unknown.json()).error.code, -32022);
});

test("server/discover answers versions, capabilities and server info; no session id is ever sent", async () => {
  const res = await modern("server/discover", {}, { "mcp-session-id": "client-made-up" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("mcp-session-id"), null);
  assert.match(res.headers.get("cache-control"), /no-store/);
  const { result } = await res.json();
  assert.equal(result.resultType, "complete");
  assert.deepEqual(result.supportedVersions, VERIFIED);
  assert.deepEqual(result.capabilities, {
    tools: { listChanged: false },
    prompts: { listChanged: false },
    resources: { listChanged: false },
    extensions: { "io.modelcontextprotocol/skills": {} },
  });
  assert.equal(result._meta["io.modelcontextprotocol/serverInfo"].name, "jiajia");
  assert.equal(result.instructions, INSTRUCTIONS.instructions);
});

test("#1617: legacy initialize and modern server/discover return the same vendored instructions", async () => {
  const text = INSTRUCTIONS.instructions;
  assert.equal([...text].length <= INSTRUCTIONS.maxChars, true);
  const discover = (await (await modern("server/discover")).json()).result.instructions;
  assert.equal(discover, text);
  const prod = { ...ENV, MCP_TRIAL_VERSIONS: "" };
  for (const version of VERIFIED.filter((v) => v < MODERN)) {
    const res = await handleMcp(new Request(URL_, {
      method: "POST",
      headers: BASE,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "t", version: "1" } } }),
    }), prod, {}, { authenticate: signedIn });
    const body = await res.json();
    assert.equal(body.result.protocolVersion, version);
    assert.equal(body.result.instructions, text);
    assert.equal(body.result._meta, undefined, "legacy initialize does not use the modern envelope");
  }
  const modernInit = await modern("initialize");
  assert.equal(modernInit.status, 404, "2026-07-28 has no initialize handshake");
  assert.equal((await modernInit.json()).error.code, -32601);
});

test("tools/list is exactly the vendored definitions, ask and my_questions included", async () => {
  const { result } = await (await modern("tools/list")).json();
  assert.deepEqual(result.tools.map((tool) => tool.name), ["search", "get_answer", "get_discussion", "get_interview", "get_report", "list_updates", "list_topics", "get_topic", "my_questions", "ask"]);
  assert.deepEqual(result.tools, TOOLS.tools);
  const accountTier = { ...ACCOUNT, tier: "member" };
  const asMember = (await (await post({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta() } }, { "mcp-protocol-version": MODERN, "mcp-method": "tools/list" }, { authenticate: async () => ({ account: accountTier }) })).json()).result;
  assert.deepEqual(asMember.tools, result.tools, "no tier changes which tools are listed");
  const prompts = (await (await modern("prompts/list")).json()).result.prompts;
  assert.deepEqual(prompts, PROMPTS.prompts);
});

test("prompts/get returns a template only and checks its arguments", async () => {
  const digest = (await (await modern("prompts/get", { name: "daily_digest" })).json()).result;
  assert.equal(digest.messages.length, 1);
  assert.match(digest.messages[0].content.text, /list_updates/);
  const dive = (await (await modern("prompts/get", { name: "deep_dive", arguments: { question: "缓存怎么做" } })).json()).result;
  assert.match(dive.messages[0].content.text, /"缓存怎么做"/);
  for (const params of [{ name: "deep_dive", arguments: {} }, { name: "deep_dive", arguments: { question: "  " } }, { name: "daily_digest", arguments: { since: "2026-10-01" } }, { name: "nope" }]) {
    assert.equal((await (await modern("prompts/get", params)).json()).error.code, -32602, JSON.stringify(params));
  }
});

test("tools/call: unknown tools are protocol errors; the rest go to the tool layer with the account", async () => {
  const gates = [];
  const admitCall = async () => { gates.push("admit"); return { client: "c".repeat(64), day: "2026-10-29" }; };
  const recorded = [];
  const record = async (_env, row) => { recorded.push(row); };
  const waits = [];
  const send = (params, deps) => handleMcp(new Request(URL_, {
    method: "POST",
    headers: { ...BASE, "mcp-protocol-version": MODERN, "mcp-method": "tools/call", "mcp-name": params.name },
    body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { ...params, _meta: meta() } }),
  }), ENV, { waitUntil: (p) => waits.push(p) }, { authenticate: signedIn, admitCall, record, ...deps });

  // Not accepted: no quota counted, nothing recorded.
  assert.equal((await (await send({ name: "nope", arguments: {} })).json()).error.code, -32602);
  assert.deepEqual(gates, []);

  const calls = [];
  const callTool = async (name, args, ctx) => {
    calls.push([name, args, ctx.account.userId]);
    return { content: [{ type: "text", text: "ok" }], structuredContent: { groups: { answer: { items: [{}], nextCursor: null } } }, isError: false };
  };
  const res = await send({ name: "search", arguments: { query: "缓存" } }, { callTool });
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [["search", { query: "缓存" }, "u1"]]);
  assert.equal((await res.json()).result.isError, false);
  await Promise.all(waits);
  assert.deepEqual(gates, ["admit"]);
  assert.deepEqual(recorded, [{ day: "2026-10-29", client: "c".repeat(64), clientKind: "unknown", tier: "account", tool: "search", outcome: "content" }]);

  // Over the quota: a structured rate_limited result, and the tool never runs.
  const limited = (await (await send({ name: "search", arguments: { query: "缓存" } }, {
    callTool, admitCall: async () => ({ result: { content: [{ type: "text", text: "等" }], structuredContent: { error: { code: "rate_limited", message: "等", retryAfterSeconds: 60 } }, isError: true } }),
  })).json()).result;
  assert.equal(limited.structuredContent.error.code, "rate_limited");
  assert.equal(calls.length, 1);

  // A usage write that fails is logged, not returned.
  const failing = await send({ name: "search", arguments: { query: "缓存" } }, { callTool, record: async () => { throw new Error("d1 down"); } });
  assert.equal((await failing.json()).result.isError, false);
  await Promise.all(waits);
});

test("#1659: a legacy tools/call with no clientInfo records Cursor from User-Agent and ChatGPT from the OAuth client name", async () => {
  const recorded = [];
  const record = async (_env, row) => { recorded.push(row.clientKind); };
  const admitCall = async () => ({ client: "c".repeat(64), day: "2026-11-05" });
  const callTool = async () => ({ content: [{ type: "text", text: "ok" }], structuredContent: {}, isError: false });
  const waits = [];
  const send = (headers, authenticate = signedIn) => handleMcp(new Request(URL_, {
    method: "POST",
    headers: { ...BASE, "mcp-protocol-version": LEGACY, ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: { query: "缓存" } } }),
  }), ENV, { waitUntil: (p) => waits.push(p) }, { authenticate, admitCall, record, callTool });

  await send({ "user-agent": "Cursor/1.0.0" });
  await send({ "user-agent": "node" }, async () => ({ account: ACCOUNT, clientLabel: "ChatGPT" }));
  await Promise.all(waits);
  assert.deepEqual(recorded, ["cursor", "chatgpt"]);
});

test("without MCP_CLIENT_HASH_KEY or D1, tools/call is unavailable rather than keyed on the raw account id", async () => {
  const result = (await (await modern("tools/call", { name: "search", arguments: { query: "缓存" } })).json()).result;
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.error.code, "unavailable");
});

test("listing, discovery, prompts, skills and ping never touch the quota", async () => {
  let gates = 0;
  const deps = { authenticate: signedIn, admitCall: async () => { gates += 1; return { client: "c", day: "d" }; } };
  for (const method of ["tools/list", "prompts/list", "server/discover", "ping", "skills/list", "skills/get", "resources/list", "resources/read", "resources/templates/list"]) {
    await handleMcp(new Request(URL_, {
      method: "POST",
      headers: { ...BASE, "mcp-protocol-version": MODERN, "mcp-method": method },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { _meta: meta() } }),
    }), ENV, {}, deps);
  }
  assert.equal(gates, 0);
});

test("unknown methods: 404 with -32601 for modern requests, 200 with -32601 for legacy ones", async () => {
  const modernRes = await modern("resources/subscribe");
  assert.equal(modernRes.status, 404);
  assert.equal((await modernRes.json()).error.code, -32601);
  const legacyRes = await legacy("resources/subscribe");
  assert.equal(legacyRes.status, 200);
  assert.equal((await legacyRes.json()).error.code, -32601);
});

test("legacy: initialize negotiates, then requests carry MCP-Protocol-Version and notifications get 202", async () => {
  const init = await legacy("initialize", { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: "old", version: "1" } }, {});
  const { result } = await init.json();
  assert.equal(result.protocolVersion, LEGACY);
  assert.equal(result.serverInfo.name, "jiajia");
  assert.equal(init.headers.get("mcp-session-id"), null);
  const older = (await (await legacy("initialize", { protocolVersion: "2024-01-01" }, {})).json()).result;
  assert.equal(older.protocolVersion, LEGACY);

  const noted = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, { "mcp-protocol-version": LEGACY });
  assert.equal(noted.status, 202);
  assert.equal(await noted.text(), "");
  assert.equal((await legacy("tools/list", {}, {})).status, 200);
  assert.equal((await (await legacy("tools/list", {}, { "mcp-protocol-version": "2024-01-01" })).json()).error.code, -32022);
  assert.equal((await (await legacy("tools/list")).json()).result.tools.length, 10);
});

test("legacy: a missing MCP-Protocol-Version header is treated as 2025-03-26, not rejected (#1533)", async () => {
  const noted = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(noted.status, 202);
  const cancelled = await post({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } });
  assert.equal(cancelled.status, 202);
  const unknown = await post({ jsonrpc: "2.0", method: "notifications/other" });
  assert.equal(unknown.status, 400);
  const list = await legacy("tools/list", {}, {});
  assert.equal(list.status, 200);
  assert.equal((await list.json()).result.tools.length, 10);
  assert.equal((await (await legacy("tools/list", {}, { "mcp-protocol-version": "2024-01-01" })).json()).error.code, -32022);
});

test("legacy: an explicit MCP-Protocol-Version 2025-03-26 is checked against the list like any other version", async () => {
  // 只有缺头才假定 2025-03-26；显式给出、又不在支持清单里，就是不支持的版本（规范：400）。
  const h = { "mcp-protocol-version": "2025-03-26" };
  const list = await legacy("tools/list", {}, h);
  assert.equal(list.status, 400);
  assert.equal((await list.json()).error.code, -32022);
  assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" }, h)).status, 400);
});

test("legacy: an empty or whitespace-only MCP-Protocol-Version header is invalid (400), not missing", async () => {
  for (const value of ["", "   "]) {
    const list = await legacy("tools/list", {}, { "mcp-protocol-version": value });
    assert.equal(list.status, 400);
    assert.equal((await list.json()).error.code, -32022);
    const noted = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, { "mcp-protocol-version": value });
    assert.equal(noted.status, 400);
  }
});

test("initialize with a version outside the list answers with the newest supported legacy version", async () => {
  // 清单里有旧一代版本以后，「一个旧版本都没有」的分支（-32602 并列出支持的版本）只在清单只剩新一代时才会走到。
  const res = await handleMcp(new Request(URL_, {
    method: "POST",
    headers: BASE,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }),
  }), { ...ENV, MCP_TRIAL_VERSIONS: "" }, {}, { authenticate: signedIn });
  assert.equal((await res.json()).result.protocolVersion, "2025-11-25");
});

test("Mcp-Name base64 sentinel values are decoded before comparing", () => {
  assert.equal(decodeHeaderValue("search"), "search");
  assert.equal(decodeHeaderValue("=?base64?5rex5YWl?="), "深入");
  assert.equal(decodeHeaderValue("=?base64?%%%?="), undefined);
  assert.equal(decodeHeaderValue(null), null);
});

test("the worker routes /mcp here and marks it no-store and noindex; without a key it is 401", async () => {
  const res = await worker.fetch(new Request(URL_, { method: "PUT", body: "{}" }), ENV, { waitUntil() {} });
  assert.equal(res.status, 405);
  assert.match(res.headers.get("cache-control"), /no-store/);
  assert.equal(res.headers.get("x-robots-tag"), "noindex");
  const off = await worker.fetch(new Request(URL_, { method: "POST", headers: BASE, body: "{}" }), { ALLOWED_HOSTS: "mcp.example" }, { waitUntil() {} });
  assert.equal(off.status, 404);
  const anonymous = await worker.fetch(new Request(URL_, { method: "POST", headers: BASE, body: "{}" }), ENV, { waitUntil() {} });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.headers.get("x-robots-tag"), "noindex");
});

test("#1547: mcp-tools.js does not statically import src .ts modules (gateway tests run plain node)", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../worker/mcp-tools.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^import .*(\.\.\/\.\.\/src\/|public-projection-route|d1-batch|projection-cache)/m);
});
