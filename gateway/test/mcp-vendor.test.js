// #1186: the vendored jiajia-mcp schema must stay byte-for-byte what source.json records. Changing a copy here
// would quietly fork the contract; field changes go to jiajia-mcp, a new tag, and a fresh copy (vendor/README.md).
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import SOURCE from "../vendor/jiajia-mcp/source.json" with { type: "json" };

// One literal path per file, so the CI dependency scanner (scripts/ci/gateway-paths.mjs) can see every read.
const FILES = {
  "tools.json": readFileSync(new URL("../vendor/jiajia-mcp/tools.json", import.meta.url)),
  "prompts.json": readFileSync(new URL("../vendor/jiajia-mcp/prompts.json", import.meta.url)),
  "compat.json": readFileSync(new URL("../vendor/jiajia-mcp/compat.json", import.meta.url)),
  "safety-cases.json": readFileSync(new URL("../vendor/jiajia-mcp/safety-cases.json", import.meta.url)),
  "instructions.json": readFileSync(new URL("../vendor/jiajia-mcp/instructions.json", import.meta.url)),
};
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("every vendored file matches the sha256 recorded for its jiajia-mcp tag", () => {
  assert.match(SOURCE.tag, /^v\d+\.\d+\.\d+(?:-[\w.]+)?$/);
  assert.match(SOURCE.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(Object.keys(SOURCE.sha256).sort(), Object.keys(FILES).sort());
  const notInTag = new Set(SOURCE.notInTag ?? []);
  for (const name of notInTag) assert.ok(SOURCE.sha256[name], `${name} is listed in notInTag but has no sha256`);
  for (const [name, bytes] of Object.entries(FILES)) {
    const where = notInTag.has(name) ? "source.json (not in the recorded tag yet)" : `${SOURCE.repository} ${SOURCE.tag}`;
    assert.equal(sha256(bytes), SOURCE.sha256[name], `${name} differs from ${where}; change it there, not here`);
  }
});

test("instructions.json is hash-locked and not claimed to be inside v0.1.0-rc.4 (#1617)", () => {
  assert.deepEqual(SOURCE.notInTag, ["instructions.json"]);
  const body = JSON.parse(FILES["instructions.json"].toString("utf8"));
  assert.equal(typeof body.instructions, "string");
  assert.equal(body.maxChars, 800);
});

test("the vendor directory holds only the recorded files", () => {
  const present = readdirSync(new URL("../vendor/jiajia-mcp/", import.meta.url)).sort();
  assert.deepEqual(present, [...Object.keys(FILES), "README.md", "source.json"].sort());
});

test("an edited copy is caught", () => {
  const edited = Buffer.from(FILES["tools.json"].toString("utf8").replace('"search"', '"search2"'));
  assert.notEqual(sha256(edited), SOURCE.sha256["tools.json"]);
});

test("instructions.json stays within maxChars, contains no secrets, aligns with tools.json, and is served by worker/mcp.js (#1617)", () => {
  const body = JSON.parse(FILES["instructions.json"].toString("utf8"));
  const text = body.instructions;
  assert.equal([...text].length, text.length);
  assert.ok([...text].length <= body.maxChars, `${[...text].length} exceeds ${body.maxChars}`);
  assert.equal(/key/i.test(text), false);
  assert.doesNotMatch(text, /jj_|jjo_|QQ\s*\d|\d{5,}|https?:\/\/|localhost|\.internal|workers\.dev|192\.168|10\.\d|@/);

  const toolsDoc = JSON.parse(FILES["tools.json"].toString("utf8"));
  const search = toolsDoc.tools.find((t) => t.name === "search");
  const ask = toolsDoc.tools.find((t) => t.name === "ask");
  const query = search?.inputSchema?.properties?.query?.description ?? "";
  const cache = "不要长期缓存内容，需要时重新读取";
  for (const phrase of ["中文关键词，2～4 个词", "零结果就换词，或改用 list_topics"]) {
    assert.ok(query.includes(phrase), `search.query no longer says ${phrase}`);
    assert.ok(text.includes(phrase), phrase);
  }
  assert.match(ask?.description ?? "", /每日提问次数/);
  assert.match(ask?.description ?? "", /rate_limited/);
  assert.match(ask?.description ?? "", /retryAfterSeconds/);
  for (const phrase of ["CC BY-NC 4.0", "署名夹夹", "url", "网页每日提问次数", "rate_limited", "retryAfterSeconds", "ask", cache]) {
    assert.ok(text.includes(phrase), phrase);
  }
  assert.ok((search?.description ?? "").includes(cache), "search description dropped the cache rule");
  assert.doesNotMatch(text, /不要长期缓存[。，]/);
  assert.equal(JSON.stringify(toolsDoc).includes("CC BY-NC 4.0"), true);

  const server = readFileSync(new URL("../worker/mcp.js", import.meta.url), "utf8");
  assert.match(server, /vendor\/jiajia-mcp\/instructions\.json/);
  assert.equal(server.includes("夹夹的内容：从 QQ 群讨论里提炼"), false);
});
