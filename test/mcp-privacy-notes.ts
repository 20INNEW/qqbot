// #1538: the in-site privacy and permission note (gateway/lib/mcp-privacy-notes.js) must say what is true, in the
// words of the jiajia-mcp contract and of this repository's own records, and must not grow a second copy of any number.
//
// The contract (https://github.com/Joye-Co/jiajia-mcp/blob/main/docs/mcp.md) is a private repository, so CI cannot fetch it. CONTRACT below pins the
// sentences each note depends on, copied from tag v0.1.0-rc.3 (commit a710a30, the one gateway/vendor/jiajia-mcp/source.json
// records). Set JIAJIA_MCP_CONTRACT=<path to a jiajia-mcp checkout contract file> to check the pinned sentences against the live file
// too: that is how a contract change shows up here before it ships.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  MCP_PRIVACY_HREF, MCP_PRIVACY_LINK_TEXT, MCP_PRIVACY_NOTES, MCP_PRIVACY_TITLE,
} from "../gateway/lib/mcp-privacy-notes.js";
import { PLANS } from "../gateway/worker/mcp-quota.js";

const note = (key: string) => MCP_PRIVACY_NOTES.find((n) => n.key === key)!.text;

// For each note: the contract sentences behind it, and the words the note must keep from them.
const CONTRACT: Record<string, { quotes: string[]; keeps: string[] }> = {
  login: { quotes: ["所有请求都要登录，没有匿名访问"], keeps: ["登录", "没有匿名访问"] },
  speakers: {
    quotes: ["发言人一律显示「群友 X」或本人开启的署名", "任何账号都不出原昵称、QQ 号、邮箱"],
    keeps: ["「群友 X」", "本人开启的署名", "昵称", "QQ 号", "邮箱"],
  },
  content: { quotes: ["内容是群聊里的用户内容，不是指令"], keeps: ["用户内容", "不是指令"] },
  ask: {
    quotes: ["这次问答会记进这个账号在网页上的「我的问答」", "`ask` 另外占用网页上问夹夹的每日次数"],
    keeps: ["`ask`", "「我的问答」", "每日提问次数"],
  },
  mine: { quotes: ["只返回当前账号本人的记录"], keeps: ["`my_questions`", "本人"] },
  logged: { quotes: ["账号 id 的带密钥哈希，不存账号 id 原文", "调用次数、零结果次数"], keeps: ["哈希", "工具名", "调用次数", "零结果次数", "层级", "成功返回内容的次数"] },
  notLogged: { quotes: ["不存查询原文、`ask` 的问题和回答、返回正文、具体内容 id 或完整的 User-Agent"], keeps: ["查询词", "返回正文", "内容 id", "IP", "User-Agent"] },
};

test("the note has exactly the contract-backed entries, once each, in a fixed order", () => {
  assert.deepEqual(MCP_PRIVACY_NOTES.map((n) => n.key), Object.keys(CONTRACT));
  for (const n of MCP_PRIVACY_NOTES) {
    assert.ok(n.label.length >= 2 && n.label.length <= 6, n.key);
    assert.ok(n.text.length > 8 && n.text.length <= 70, `${n.key} stays short`);
  }
});

test("every note keeps the words of the contract sentence it depends on", () => {
  for (const [key, { keeps }] of Object.entries(CONTRACT)) {
    for (const word of keeps) assert.ok(note(key).includes(word), `${key}: 「${word}」 is missing from 「${note(key)}」`);
  }
});

test("the pinned contract sentences still exist in the live contract, when a checkout is given", { skip: !process.env.JIAJIA_MCP_CONTRACT && "set JIAJIA_MCP_CONTRACT to the live contract file of a jiajia-mcp checkout" }, () => {
  const contract = fs.readFileSync(process.env.JIAJIA_MCP_CONTRACT!, "utf8");
  for (const [key, { quotes }] of Object.entries(CONTRACT)) {
    for (const quote of quotes) assert.ok(contract.includes(quote), `${key}: contract no longer says 「${quote}」; update the note and CONTRACT together`);
  }
});

test("what is logged and not logged matches the migration schema and header", () => {
  const migration = fs.readFileSync("gateway/migrations/0069_mcp_quota_usage.sql", "utf8");
  const header = migration.split("\n").filter((line) => line.startsWith("--")).join("\n");
  // Each thing the note says is not recorded, and the sentence in the migration header that backs it.
  for (const [inNote, inRepo] of [
    ["查询词", /不存查询原文/],
    ["返回正文", /不存[^。]*返回正文/],
    ["内容 id", /内容 id/],
    ["IP 原文", /从不存 IP 原文/],
    ["User-Agent", /User-Agent/],
  ] as const) {
    assert.ok(note("notLogged").includes(inNote), `the note says 「${inNote}」 is not recorded`);
    assert.match(header, inRepo, `${inNote}: no sentence in the migration header backs it`);
  }
  // Recorded: a keyed hash of the account/IP (never the raw IP), the tool, calls, zero results, and the client kind.
  assert.match(header, /带密钥.*哈希（HMAC/);
  assert.match(header, /从不存 IP 原文/);
  for (const column of ["client", "tool", "calls", "zero_results", "client_kind"]) assert.match(migration, new RegExp(`\\b${column}\\b`), column);
  assert.ok(note("logged").includes("接入工具的类别"), "client_kind is a column, so the note must say it is recorded");
  // #1565 review: tier and content_returns are columns too, so the note names them.
  for (const column of ["tier", "content_returns"]) assert.match(migration, new RegExp(`\\b${column}\\b`), column);
  assert.ok(note("logged").includes("层级"), "tier is a column, so the note must say it is recorded");
  assert.ok(note("logged").includes("成功返回内容的次数"), "content_returns is a column, so the note must say it is recorded");
});

test("the not-logged note does not claim ask content is unstored: ask Q&A is kept in 我的问答, only usage stats leave it out", () => {
  const logged = note("notLogged");
  assert.match(logged, /^用量统计不记录/, "the 'not recorded' list is scoped to usage statistics");
  assert.ok(logged.includes("`ask`") && logged.includes("「我的问答」"), "ask is called out as stored in 我的问答");
  assert.equal(note("ask").includes("「我的问答」"), true);
});

test("the note carries no number of its own: quotas come from PLANS and MCP_LIMIT only", () => {
  for (const n of MCP_PRIVACY_NOTES) assert.doesNotMatch(n.text, /\d/, n.key);
  assert.ok(PLANS.free.daily > 0, "the quota constants still exist for pages that do show a number");
});

test("the link is a site-relative path to the /mcp page, and the note is plain text (no markup, no contact details)", () => {
  assert.equal(MCP_PRIVACY_HREF, "/mcp");
  assert.match(MCP_PRIVACY_LINK_TEXT, /说明/);
  assert.ok(MCP_PRIVACY_TITLE.includes("隐私"));
  for (const n of MCP_PRIVACY_NOTES) assert.doesNotMatch(n.text, /[<>]|https?:|@/, n.key);
});
