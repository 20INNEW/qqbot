// #1542：接入工具类别映射。只看 clientInfo.name；没见过的名字、缺失、形状不对都是 unknown，不抛错。
import test from "node:test";
import assert from "node:assert/strict";
import { CLIENT_KINDS, CLIENT_KIND_LIST, clientKindOf } from "../worker/mcp-quota.js";

const meta = (name) => ({ "io.modelcontextprotocol/clientInfo": { name, version: "1" } });

test("联调实测的每个 clientInfo.name 归到对应类别（#1533）", () => {
  const cases = [
    ["claude-code", "claude-code"],
    ["Cursor", "cursor"],
    ["codex-mcp-client", "codex"],
    ["gemini-cli-mcp-client", "other"],
  ];
  for (const [name, kind] of cases) assert.equal(clientKindOf(meta(name)), kind, name);
  // 映射表和上面的用例一一对应，新增映射必须同时加用例。
  assert.deepEqual([...CLIENT_KINDS.keys()].sort(), cases.map(([n]) => n.toLowerCase()).sort());
});

test("大小写不敏感，两端空白忽略", () => {
  assert.equal(clientKindOf(meta("CURSOR")), "cursor");
  assert.equal(clientKindOf(meta("  Claude-Code ")), "claude-code");
  assert.equal(clientKindOf(meta("Codex-MCP-Client")), "codex");
});

test("缺失或无法识别记 unknown，不抛错", () => {
  for (const m of [undefined, null, {}, { "io.modelcontextprotocol/clientInfo": null }, { "io.modelcontextprotocol/clientInfo": {} },
    meta(undefined), meta(""), meta("   "), meta(42), meta("some-new-client"), meta("cursor-extra"), meta("node"), meta("__proto__"), meta("constructor")]) {
    assert.equal(clientKindOf(m), "unknown");
  }
});

test("映射值都在类别清单里；清单含 unknown", () => {
  for (const kind of CLIENT_KINDS.values()) assert.ok(CLIENT_KIND_LIST.includes(kind), kind);
  assert.ok(CLIENT_KIND_LIST.includes("unknown"));
});

test("不存原文：返回值只会是清单里的类别", () => {
  for (const name of ["claude-code", "x".repeat(500), "a@b.c"]) assert.ok(CLIENT_KIND_LIST.includes(clientKindOf(meta(name))));
});

// #1659：旧协议的 tools/call 没有 clientInfo。只在名字缺失时，用 User-Agent 的产品名或 OAuth 的 client_name 归类。
const hints = (extra) => extra;

test("#1659：没有 clientInfo 时，Cursor / Codex 的 User-Agent 和 Claude、ChatGPT 的 OAuth 名称归到类别", () => {
  assert.equal(clientKindOf(undefined, hints({ userAgent: "Cursor/1.0.0" })), "cursor");
  assert.equal(clientKindOf({}, hints({ userAgent: "Mozilla/5.0 Cursor/2.1.0 Chrome/120.0.0.0" })), "cursor");
  assert.equal(clientKindOf(meta("   "), hints({ userAgent: "codex-mcp-client/0.166.0" })), "codex");
  assert.equal(clientKindOf(undefined, hints({ userAgent: "claude-code/2.1.316 (cli)" })), "claude-code");
  assert.equal(clientKindOf(undefined, hints({ oauthClientName: "ChatGPT" })), "chatgpt");
  assert.equal(clientKindOf(undefined, hints({ oauthClientName: " Claude " })), "claude-web");
  assert.equal(clientKindOf(undefined, hints({ oauthClientName: "Cursor", userAgent: "node" })), "cursor");
});

test("#1659：Claude Code 的 clientInfo 优先；认不出的名字不用 UA 覆盖；node 仍是 unknown", () => {
  assert.equal(clientKindOf(meta("claude-code"), hints({ userAgent: "Cursor/1.0.0", oauthClientName: "ChatGPT" })), "claude-code");
  assert.equal(clientKindOf(meta("some-new-client"), hints({ userAgent: "Cursor/1.0.0" })), "unknown");
  assert.equal(clientKindOf(undefined, hints({ userAgent: "node" })), "unknown");
  assert.equal(clientKindOf(undefined, hints({ userAgent: "node/22.14.0", oauthClientName: "未命名客户端" })), "unknown");
  for (const ua of ["Cursor/1.0.0", "codex-mcp-client/0.166.0", "x".repeat(800)]) {
    assert.ok(CLIENT_KIND_LIST.includes(clientKindOf(undefined, hints({ userAgent: ua }))));
  }
});
