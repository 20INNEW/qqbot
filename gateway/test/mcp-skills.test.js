// #1660: MCP Skills extension (io.modelcontextprotocol/skills). Offline contract: initialize and
// server/discover declare the extension, skills/list and skills/get return the same jiajia skill
// (including digest) as /.well-known/agent-skills, and resources/read serves those bytes.
// Spec checked 2026-11-06: https://modelcontextprotocol.io/extensions/skills/overview
// against base revision 2026-07-28. directoryRead stays off (empty extension object).
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { handleMcp } from "../worker/mcp.js";
import { SKILL_FILE_PATH, SKILL_FRONTMATTER, SKILL_INDEX_PATH, SKILL_MD, SKILL_SHA256, skillIndex } from "../lib/agent-skills.js";

const MODERN = "2026-07-28";
const LEGACY = "2025-11-25";
const EXTENSION = "io.modelcontextprotocol/skills";
const ENV = { ALLOWED_HOSTS: "mcp.example", MCP_ENABLED: "1", MCP_TRIAL_VERSIONS: `${MODERN},${LEGACY}` };
const URL_ = "https://mcp.example/mcp";
const BASE = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const ACCOUNT = { userId: "u1", tier: "account", via: "key", credentialId: "k1", viewer: { tier: "email", userId: "u1" } };
const signedIn = async () => ({ account: ACCOUNT });
const SKILL_URI = `skill://${SKILL_FRONTMATTER.name}/SKILL.md`;
const DIGEST = `sha256:${SKILL_SHA256}`;
const SIZE = new TextEncoder().encode(SKILL_MD).byteLength;

function post(body, headers = {}, { env = ENV, method = "POST" } = {}) {
  const init = { method, headers: { ...BASE, ...headers } };
  if (method === "POST") init.body = JSON.stringify(body);
  return handleMcp(new Request(URL_, init), env, { waitUntil() {} }, { authenticate: signedIn });
}

const meta = () => ({
  "io.modelcontextprotocol/protocolVersion": MODERN,
  "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
});

function modern(method, params = {}) {
  return post(
    { jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta() } },
    { "mcp-protocol-version": MODERN, "mcp-method": method },
  );
}

const legacy = (method, params = {}, headers = { "mcp-protocol-version": LEGACY }) =>
  post({ jsonrpc: "2.0", id: 7, method, params }, headers);

test("#1660: discovery and initialize declare the Skills extension without directoryRead", async () => {
  const discover = (await (await modern("server/discover")).json()).result;
  const init = (await (await legacy("initialize", {
    protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: "old", version: "1" },
  }, {})).json()).result;
  for (const capabilities of [discover.capabilities, init.capabilities]) {
    assert.deepEqual(capabilities.resources, { listChanged: false });
    assert.deepEqual(capabilities.extensions[EXTENSION], {});
    assert.equal(capabilities.extensions[EXTENSION].directoryRead, undefined);
  }
  assert.equal(discover.resultType, "complete");
  assert.equal(init.protocolVersion, LEGACY);
  assert.equal(init._meta, undefined);
});

test("#1660: skills/list and skills/get match the well-known jiajia digest and bytes", async () => {
  const index = skillIndex();
  assert.equal(index.skills.length, 1);
  assert.equal(index.skills[0].digest, DIGEST);
  assert.equal(index.skills[0].name, SKILL_FRONTMATTER.name);

  const wellKnown = await worker.fetch(new Request(`https://mcp.example${SKILL_INDEX_PATH}`), ENV, { waitUntil() {} });
  assert.equal(wellKnown.status, 200);
  const published = (await wellKnown.json()).skills[0];
  assert.equal(published.digest, DIGEST);
  const file = await worker.fetch(new Request(`https://mcp.example${SKILL_FILE_PATH}`), ENV, { waitUntil() {} });
  assert.equal(await file.text(), SKILL_MD);
  const page = await worker.fetch(new Request("https://mcp.example/mcp.md"), ENV, { waitUntil() {} });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /客户端若支持 Skills 扩展，连上后可以直接 list/);

  const listed = (await (await modern("skills/list")).json()).result;
  assert.equal(listed.resultType, "complete");
  assert.equal(listed.ttlMs, 300_000);
  assert.equal(listed.cacheScope, "public");
  assert.equal(listed.nextCursor, undefined);
  assert.equal(listed.skills.length, 1);
  const skill = listed.skills[0];
  assert.equal(skill.uri, SKILL_URI);
  assert.deepEqual(skill.frontmatter, { name: SKILL_FRONTMATTER.name, description: SKILL_FRONTMATTER.description });
  assert.deepEqual(skill.resources, [{ uri: SKILL_URI, digest: DIGEST, size: SIZE }]);
  assert.equal(skill.resources[0].digest, published.digest);

  const got = (await (await modern("skills/get", { uri: SKILL_URI })).json()).result;
  assert.equal(got.resultType, "complete");
  assert.equal(got.ttlMs, 300_000);
  assert.equal(got.cacheScope, "public");
  assert.deepEqual(got.skill, skill);

  const legacyList = (await (await legacy("skills/list")).json()).result;
  assert.equal(legacyList.resultType, undefined);
  assert.equal(legacyList.ttlMs, 300_000);
  assert.deepEqual(legacyList.skills, listed.skills);

  const read = (await (await modern("resources/read", { uri: SKILL_URI })).json()).result;
  assert.equal(read.resultType, "complete");
  assert.equal(read.ttlMs, 300_000);
  assert.equal(read.cacheScope, "public");
  assert.deepEqual(read.contents, [{ uri: SKILL_URI, mimeType: "text/markdown", text: SKILL_MD }]);
  assert.equal(new TextEncoder().encode(read.contents[0].text).byteLength, SIZE);

  const resources = (await (await modern("resources/list")).json()).result;
  assert.deepEqual(resources.resources, [{
    uri: SKILL_URI,
    name: SKILL_FRONTMATTER.name,
    description: SKILL_FRONTMATTER.description,
    mimeType: "text/markdown",
  }]);
  const templates = (await (await modern("resources/templates/list")).json()).result;
  assert.deepEqual(templates.resourceTemplates, []);
});

test("#1660: unknown skill, bad cursor and directory read stay on standard errors and do not spend quota", async () => {
  let gates = 0;
  const send = (method, params = {}, version = MODERN) => {
    const modernReq = version === MODERN;
    return handleMcp(new Request(URL_, {
      method: "POST",
      headers: {
        ...BASE,
        ...(modernReq ? { "mcp-protocol-version": MODERN, "mcp-method": method } : { "mcp-protocol-version": LEGACY }),
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 3, method,
        params: modernReq ? { ...params, _meta: meta() } : params,
      }),
    }), ENV, { waitUntil() {} }, { authenticate: signedIn, admitCall: async () => { gates += 1; return { client: "c", day: "d" }; } });
  };
  for (const method of ["skills/list", "skills/get", "resources/list", "resources/read", "resources/templates/list"]) {
    const res = await send(method, method.endsWith("get") || method.endsWith("read") ? { uri: SKILL_URI } : {});
    assert.equal(res.status, 200, method);
  }
  assert.equal(gates, 0);

  const missing = await (await modern("skills/get", { uri: "skill://other/SKILL.md" })).json();
  assert.equal(missing.error.code, -32602);
  const missingFile = await (await modern("resources/read", { uri: "skill://jiajia/nope.md" })).json();
  assert.equal(missingFile.error.code, -32602);
  const cursor = await (await modern("skills/list", { cursor: "nope" })).json();
  assert.equal(cursor.error.code, -32602);
  const directory = await modern("resources/directory/read", { uri: "skill://jiajia" });
  assert.equal(directory.status, 404);
  assert.equal((await directory.json()).error.code, -32601);
  const legacyDirectory = await legacy("resources/directory/read", { uri: "skill://jiajia" });
  assert.equal(legacyDirectory.status, 200);
  assert.equal((await legacyDirectory.json()).error.code, -32601);
});
