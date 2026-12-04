// #1705：判断公开面经是不是 0 时，超时或失败仍回落到原文，确认是空目录才改文案。
// 列表慢时，同一次判断不要每次都再等满 CATALOG_MS。
import test from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../worker/mcp.js";
import {
  CATALOG_CACHE_MS, CATALOG_MS, NO_PUBLISHED_INTERVIEW_HINT,
  clearInterviewCatalogCache, emptyInterviewCatalog, expireInterviewCatalogCache,
  interviewSectionHasPublished, loadSaysNoInterviews, noPublishedInterviews,
  rememberInterviewCatalog, toolsWithInterviewNote, zeroResultsMessage,
} from "../lib/interview-catalog.js";
import TOOLS from "../vendor/jiajia-mcp/tools.json" with { type: "json" };

const EMPTY = { total: 0, items: [] };
const NONEMPTY = { total: 1, items: [{ id: "iv" }] };
const HINT = `${NO_PUBLISHED_INTERVIEW_HINT}。`;
const BASE_ZERO = "当前可访问内容中未找到匹配结果";
const ENV = { ALLOWED_HOSTS: "mcp.example", MCP_ENABLED: "1" };
const MODERN = "2026-07-28";
const ACCOUNT = { userId: "u1", tier: "account", via: "key", credentialId: "k1", viewer: { tier: "email", userId: "u1" } };

function catalog(body, status = 200) {
  return async () => ({ status, body });
}

async function listDescription(read) {
  const res = await handleMcp(new Request("https://mcp.example/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": MODERN, "mcp-method": "tools/list",
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/list",
      params: { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {} } },
    }),
  }), ENV, { waitUntil() {} }, { authenticate: async () => ({ account: ACCOUNT }), read });
  const tool = (await res.json()).result.tools.find((item) => item.name === "get_interview");
  return tool.description;
}

const vendored = TOOLS.tools.find((tool) => tool.name === "get_interview").description;

test("empty-catalog copy still depends on a confirmed read (#1705)", async () => {
  assert.equal(CATALOG_MS, 1_200);
  assert.equal(CATALOG_CACHE_MS, 15_000);
  assert.ok(CATALOG_CACHE_MS < 5 * 60 * 1000);

  clearInterviewCatalogCache();
  assert.equal(await listDescription(catalog(EMPTY)), `${vendored}${HINT}`);
  assert.equal(zeroResultsMessage(true), `${BASE_ZERO}。${HINT}`);

  clearInterviewCatalogCache();
  assert.equal(await listDescription(catalog(NONEMPTY)), vendored);
  assert.equal(zeroResultsMessage(false), BASE_ZERO);

  clearInterviewCatalogCache();
  assert.equal(await listDescription(catalog({ error: "down" }, 503)), vendored);
  clearInterviewCatalogCache();
  assert.equal(await noPublishedInterviews(catalog({ total: 0 }, 200)), false);
  assert.equal(emptyInterviewCatalog({ total: 0 }), false);

  clearInterviewCatalogCache();
  assert.equal(await noPublishedInterviews(async () => { throw new Error("down"); }), false);
  clearInterviewCatalogCache();
  assert.equal(await listDescription(async () => { throw new Error("still down"); }), vendored);
});

test("a slow or failed catalog read is not repeated for the whole cache window (#1705)", async () => {
  clearInterviewCatalogCache();
  const started = performance.now();
  assert.equal(await noPublishedInterviews(() => new Promise(() => {})), false);
  const waited = performance.now() - started;
  assert.ok(waited >= CATALOG_MS - 50 && waited < CATALOG_MS + 800, `timed out in ${waited}ms`);

  let calls = 0;
  const again = performance.now();
  assert.equal(await noPublishedInterviews(async () => { calls += 1; throw new Error("should be cached"); }), false);
  assert.equal(calls, 0);
  assert.ok(performance.now() - again < 100, "the next check waited on the slow list again");

  expireInterviewCatalogCache();
  assert.equal(await noPublishedInterviews(catalog(EMPTY)), true);
  calls = 0;
  assert.equal(await loadSaysNoInterviews(async () => { calls += 1; throw new Error("shared cache"); }), true);
  assert.equal(calls, 0);

  expireInterviewCatalogCache();
  assert.equal(await loadSaysNoInterviews(async () => { throw new Error("down"); }), false);
  calls = 0;
  assert.equal(await noPublishedInterviews(async () => { calls += 1; return { status: 200, body: EMPTY }; }), false);
  assert.equal(calls, 0);

  clearInterviewCatalogCache();
  const hung = loadSaysNoInterviews(() => new Promise(() => {}));
  assert.equal(await hung, false);
  calls = 0;
  assert.equal(await noPublishedInterviews(async () => { calls += 1; return { status: 200, body: EMPTY }; }), false);
  assert.equal(calls, 0);
});

test("a catalog read that finishes after a newer one does not overwrite it (#1705)", async () => {
  clearInterviewCatalogCache();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const slow = noPublishedInterviews(async () => {
    await gate;
    return { status: 200, body: EMPTY };
  });
  assert.equal(await slow, false);
  expireInterviewCatalogCache();
  assert.equal(await noPublishedInterviews(catalog(NONEMPTY)), false);
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  let calls = 0;
  assert.equal(await noPublishedInterviews(async () => {
    calls += 1;
    return { status: 200, body: EMPTY };
  }), false);
  assert.equal(calls, 0);
});

test("a filtered empty interview group is not an empty catalog (#1705)", () => {
  assert.equal(interviewSectionHasPublished(undefined), false);
  assert.equal(interviewSectionHasPublished({ items: [], total: 0, companies: [], roles: [], rounds: [] }), false);
  assert.equal(interviewSectionHasPublished({ items: [], total: 0 }), false);
  assert.equal(interviewSectionHasPublished({ error: "内容暂不可用" }), false);
  assert.equal(interviewSectionHasPublished({ items: [{ id: "iv" }], total: 0, companies: [], roles: [], rounds: [] }), true);
  assert.equal(interviewSectionHasPublished({ items: [], total: 2, companies: [], roles: [], rounds: [] }), true);
  assert.equal(interviewSectionHasPublished({ items: [], total: 0, companies: ["某公司"], roles: [], rounds: [] }), true);
  assert.equal(interviewSectionHasPublished({ items: [], total: 0, companies: [], roles: ["工程师"], rounds: [] }), true);
  assert.equal(interviewSectionHasPublished({ items: [], total: 0, companies: [], roles: [], rounds: ["一面"] }), true);

  clearInterviewCatalogCache();
  rememberInterviewCatalog(true);
  rememberInterviewCatalog(false);
  let calls = 0;
  return noPublishedInterviews(async () => { calls += 1; return { status: 200, body: EMPTY }; }).then((empty) => {
    assert.equal(empty, false);
    assert.equal(calls, 0);
    assert.equal(toolsWithInterviewNote(TOOLS.tools, false), TOOLS.tools);
  });
});
