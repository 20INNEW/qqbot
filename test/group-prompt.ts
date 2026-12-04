// The cloud group Worker's system prompt is the bot's group prompt (src/group-chat-prompt.ts): persona, the admin's
// corrections, the group's entertainment switch, the admin policy for verified admins, the group-manager note, and
// the model identity block. The Mac-mini parts reach the Worker through D1 group_prompt_state.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { nodeSql, type SqlDb } from "../src/db/sql.js";
import { createHash } from "node:crypto";
import { Type } from "typebox";
import { PERSONA, PERSONA_BLOCKS, cloudPersona, cloudSectionIds } from "../src/persona.js";
import { ADMIN_CHAT_POLICY, CORRECTIONS_HEADING, GROUP_ENTERTAINMENT_ALLOWED, GROUP_ENTERTAINMENT_RESTRICTED, PENDING_RULES_HEADING, buildChatPersona } from "../src/chat-persona.js";
import { GROUP_MANAGER_NOTE, groupChatPrompt } from "../src/group-chat-prompt.js";
import { GROUP_SYSTEM_PROMPT, runGroupTurn, type HostTool } from "../src/group-agent/loop.js";
import { turnToolNames, type GroupRole } from "../src/group-agent/tools.js";
import { DOCUMENT_TOOL_NAMES } from "../src/group-agent/documents.js";
import { MemoryGroupSessionStore } from "../src/group-agent/session-store.js";
import { groupSystemPrompt, withModelIdentity, type PromptState } from "../src/group-agent/prompt.js";
import { modelAwarenessPrompt, modelAwarenessText } from "../src/model-awareness-text.js";
import { GroupAgent } from "../src/group-agent/object.js";
import { D1GroupSessionStore } from "../src/group-agent/session-store.js";

/** Every string inside the model context: the agent sends the system prompt as its first message. */
const strings = (value: unknown): string[] => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];

const GROUP = 20002, ADMIN = 10001, MANAGER = 30003, MEMBER = 40004;
const policy = { admins: [ADMIN], groups: [GROUP], groupAdmins: { [String(GROUP)]: [MANAGER] } };
const REFUSAL = { groups: [GROUP], autoPenalty: false };
const CORRECTIONS = "1. （2026-10-01）夹夹不是 Joye 本人。";

function db(): SqlDb {
  const raw = new DatabaseSync(":memory:");
  raw.exec(fs.readFileSync("gateway/migrations/0007_conversation_state.sql", "utf8"));
  raw.exec(fs.readFileSync("gateway/migrations/0028_group_prompt_state.sql", "utf8"));
  raw.exec(fs.readFileSync("gateway/migrations/0031_group_settings.sql", "utf8"));
  raw.exec("CREATE TABLE IF NOT EXISTS kv_state (namespace TEXT NOT NULL CHECK(length(namespace) BETWEEN 1 AND 64), key TEXT NOT NULL CHECK(length(key) BETWEEN 1 AND 128), value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (namespace, key)) STRICT;");
  return nodeSql(raw);
}

test("group prompt: the same pieces, in the same order, as the bot's buildPersona", () => {
  const member = groupChatPrompt({ corrections: CORRECTIONS, entertainment: false, policy, groupId: GROUP, userId: MEMBER });
  assert.equal(member, buildChatPersona(PERSONA, CORRECTIONS, { admin: false, senderId: MEMBER }, policy.admins, { enabled: false }));
  assert.ok(member.startsWith(PERSONA));
  assert.match(member, /管理员修正记录/);
  assert.ok(member.includes(GROUP_ENTERTAINMENT_RESTRICTED));
  assert.ok(!member.includes(ADMIN_CHAT_POLICY));
  // #1178: the SOA contest is over and its tool retired; no SOA text is carried every turn.
  assert.ok(!/SOA|soa_registration/i.test(member));

  const admin = groupChatPrompt({ corrections: CORRECTIONS, entertainment: true, policy, groupId: GROUP, userId: ADMIN });
  assert.ok(admin.includes(ADMIN_CHAT_POLICY), "a verified admin gets the admin policy");
  assert.ok(admin.includes(GROUP_ENTERTAINMENT_ALLOWED));
  assert.ok(!admin.includes(GROUP_MANAGER_NOTE), "an admin is not a group manager");

  const manager = groupChatPrompt({ corrections: "", entertainment: false, policy, groupId: GROUP, userId: MANAGER });
  assert.ok(manager.endsWith(GROUP_MANAGER_NOTE));
  assert.ok(!manager.includes(ADMIN_CHAT_POLICY));
});

test("group prompt: without copied state the Worker is restrictive, and the default still has the persona", () => {
  const prompt = groupSystemPrompt(undefined, String(GROUP), String(ADMIN));
  assert.ok(!prompt.includes(ADMIN_CHAT_POLICY), "no admin list, nobody is an admin");
  assert.ok(prompt.includes(GROUP_ENTERTAINMENT_RESTRICTED));
  assert.ok(GROUP_SYSTEM_PROMPT.startsWith(PERSONA));
  assert.match(GROUP_SYSTEM_PROMPT, /绝对不用 Markdown 语法/);
});

test("model identity: the block the bot appends, with the curated public name", () => {
  assert.equal(withModelIdentity("S", { provider: "deepseek-official", id: "deepseek-flash" }), "S" + modelAwarenessPrompt(modelAwarenessText("DeepSeek V4.1 Flash", false)));
  assert.match(withModelIdentity("S", { provider: "cmd-code", id: "deepseek/deepseek-v4.1-flash" }), /无法确认当前对话本轮模型的公开名称/, "#988: Command Code has no public name any more");
  assert.match(withModelIdentity("S", { provider: "x", id: "y" }), /无法确认当前对话本轮模型的公开名称/);
});

test("group object: each turn's model sees the asker's prompt from the copied state", async () => {
  const faux = createFauxCore({ models: [{ id: "scripted", contextWindow: 128_000 }] });
  faux.setResponses([fauxAssistantMessage(fauxText("好的"))]);
  const seen: string[] = [];
  const state: PromptState = { corrections: CORRECTIONS, policy, entertainment: { [String(GROUP)]: false } };
  const pending: Promise<unknown>[] = [];
  const agent = new GroupAgent({ waitUntil: p => { pending.push(p); } }, {}, {
    store: new D1GroupSessionStore(db()),
    streamFn: (model, context, options) => { seen.push(strings(context).join("\n")); return faux.streamSimple(model, context, options); },
    secrets: { get: () => "synthetic-key" },
    deliver: async () => "sent",
    promptState: async () => state,
  });
  const res = await agent.fetch(new Request("https://group-agent/turn", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ groupId: String(GROUP), turnId: "51", question: "你是谁", userId: String(ADMIN), at: "2026-10-19T00:00:00.000Z" }),
  }));
  assert.equal(res.status, 202);
  await Promise.all(pending);
  assert.equal(seen.length, 1);
  // No bindings here: the only tools built are joye_github and the reset; the persona notes those and current_model.
  const tools = ["joye_github", "reset_conversation_context", "current_model"];
  assert.ok(seen[0].includes(groupChatPrompt({ corrections: CORRECTIONS, entertainment: false, policy, groupId: GROUP, userId: ADMIN, tools })));
  assert.match(seen[0], /受信运行时模型身份/);
});

// #1155: the persona in sections. The bot's text moves only on purpose: brain.ts buildPersona uses PERSONA as is, so
// a PR that changes the text updates this length and hash and says why. #1165 merged the admin's corrections into it;
// #1178 removed the soa section and the soa_registration note (the tool is retired).
// #1788: web_fetch no longer tells the model to read the /blog index for the latest post.
// #100/#380: OSS sanitization keeps the public 夹夹 persona while removing personal QQ, domain, and maintainer literals.
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const PERSONA_SHA_2026_12_04 = "644cf3f366a105140e0e2fc13bad182e1650f4dec75b2d2bab6722a071128dc1";

test("#1155 persona: the bot's text is locked; the group prompt without tools is the bot's composition", () => {
  assert.equal(PERSONA.length, 6427);
  assert.equal(sha(PERSONA), PERSONA_SHA_2026_12_04);
  // Without a tool list the group prompt is the bot's composition, so the bot path is unchanged too.
  assert.equal(groupChatPrompt({ corrections: CORRECTIONS, entertainment: false, policy, groupId: GROUP, userId: MEMBER }), buildChatPersona(PERSONA, CORRECTIONS, { admin: false, senderId: MEMBER }, policy.admins, { enabled: false }));
  assert.equal(GROUP_SYSTEM_PROMPT, groupSystemPrompt(undefined, "0", undefined));
  const ids = PERSONA_BLOCKS.flatMap(block => block.sections.map(s => s.id));
  assert.equal(new Set(ids).size, ids.length, "section ids are unique");
  for (const id of ["identity", "file-reading", "usage-help", "identity-rules.owner", "tools.see_image", "privacy", "rules.0", "rules.10"]) assert.ok(ids.includes(id), id);
  for (const id of ["soa", "tools.soa_registration"]) assert.ok(!ids.includes(id), `${id} is retired (#1178)`);
});

const toolNotes = PERSONA_BLOCKS.find(block => block.id === "tools")!.sections;
/** What an ordinary turn offers with every binding present: the role's list plus current_model. */
const offeredFor = (role: GroupRole) => [...turnToolNames(role), "current_model"];

test("#1155 cloud persona: each role reads only the notes of the tools it is offered", () => {
  for (const role of ["member", "manager", "admin"] as const) {
    const offered = offeredFor(role);
    const prompt = cloudPersona(offered);
    for (const note of toolNotes) {
      const shown = note.cloud !== null && note.tools!.some(name => offered.includes(name));
      assert.equal(prompt.includes((note.cloud ?? note.text).slice(0, 40)), shown, `${role} ${note.id}`);
    }
    assert.ok(!prompt.includes("forward_to_agent"), `${role}: the local-only handoff is never offered in the cloud`);
    assert.ok(!prompt.includes("私聊仍为 owner 专用") && !prompt.includes("管理员私信会注入") && !prompt.includes("私信省略目标"), `${role}: no private-chat sentences (#852)`);
    assert.ok(!prompt.includes("最近10分钟的图"), `${role}: see_image says what the cloud tool does`);
    assert.match(prompt, /7 天内在本群更早发的图/);
    assert.match(prompt, /使用帮助：\n遇到询问机器人使用说明/, `${role}: members can still ask what managers can do`);
    assert.match(prompt, /本轮可以调用的工具里/);
  }
  const member = cloudPersona(offeredFor("member"));
  for (const name of ["save_correction", "token_stats", "manage_reply_restriction", "send_group_message", "set_public_knowledge", "save_to_corpus"]) assert.ok(!member.includes(`- ${name}：`), `member: no ${name} note`);
  assert.ok(!member.includes("8. 当运行时已核验的全局管理员"), "member: no rule about a tool it does not have");
  const manager = cloudPersona(offeredFor("manager"));
  assert.ok(manager.includes("- save_to_corpus：") && manager.includes("- send_group_message：") && !manager.includes("- save_correction："));
  const admin = cloudPersona(offeredFor("admin"));
  assert.ok(admin.includes("- save_correction：") && admin.includes("- token_stats：仅全局管理员（owner）可用，查询云上群累计") && admin.includes("8a. save_correction"));
  assert.ok(member.length < manager.length && manager.length < admin.length && admin.length < PERSONA.length, `${member.length} < ${manager.length} < ${admin.length} < ${PERSONA.length}`);
});

test("#1155 cloud persona: the same tools give the same bytes, whatever their order; a missing binding drops its note", () => {
  const offered = offeredFor("manager");
  assert.equal(cloudPersona(offered), cloudPersona([...offered].reverse()));
  const turn = (tools: readonly string[]) => groupSystemPrompt({ corrections: CORRECTIONS, policy, entertainment: {} }, String(GROUP), String(MANAGER), tools);
  assert.equal(turn(offered), turn([...offered]));
  assert.ok(turn(offered).endsWith(GROUP_MANAGER_NOTE));
  const noWeb = cloudSectionIds(offered.filter(name => name !== "web_search" && name !== "web_fetch"));
  assert.ok(!noWeb.includes("tools.web_search") && noWeb.includes("rules.1b"), "1b still names corpus_search");
  assert.ok(!cloudSectionIds(["current_model"]).includes("rules.1b"));
  // #1178: no role is offered soa_registration, and no turn's prompt carries SOA rules.
  for (const role of ["member", "manager", "admin"] as const) {
    assert.ok(!offeredFor(role).includes("soa_registration"), role);
    assert.ok(!/SOA|soa_registration/i.test(groupSystemPrompt({ corrections: CORRECTIONS, policy, entertainment: {} }, String(GROUP), String(role === "admin" ? ADMIN : role === "manager" ? MANAGER : MEMBER), offeredFor(role))), role);
  }
});

// #1165: the admin's corrections merged into the persona.
test("#1165 persona: one rule per theme from the corrections; facts and takes stay in the corpus", () => {
  const rule = (id: string) => PERSONA_BLOCKS.flatMap(block => block.sections).find(s => s.id === id)!.text;
  // Style: conclusion first, depth only where the question needs it, and still no length cap.
  assert.match(rule("rules.4"), /先给结论，不铺垫、不重复/);
  assert.match(rule("rules.4"), /实现机制、关键区别和具体例子/);
  assert.ok(!PERSONA.includes("回复不设字数或句数上限"));
  // Topic scope: one rule the entertainment switch and verified admins override; refusals carry their reason.
  assert.match(rule("rules.7a"), /当前群娱乐开关打开时，以后面「当前群娱乐开关」那段为准；已核验管理员不受此限/);
  const allowed = groupChatPrompt({ corrections: "", entertainment: true, policy, groupId: GROUP, userId: MEMBER });
  assert.ok(allowed.indexOf(GROUP_ENTERTAINMENT_ALLOWED) > allowed.indexOf("7a. 话题范围"), "the switch section comes after the rule it overrides");
  assert.match(rule("rules.7b"), /说明拒绝的具体原因，一两句说清即可/);
  assert.match(rule("rules.1b"), /Product Hunt/);
  // Rule 0 leaves quoting to the bridge: no 「正在回复谁」 header.
  assert.ok(!PERSONA.includes("正在回复"));
  // Facts are retrieved, not carried every turn: only the pointer to them is in the persona.
  for (const fact of ["browser use", "grok bot", "Hello-Agents", "Devin Desktop", "trycua", "openbot", "agentpermissionisolation", "alwaysonagents", "soareview", "飞书"]) assert.ok(!PERSONA.includes(fact), fact);
  assert.match(rule("tools.corpus_search"), /about-usage 使用说明、about-bot 技术介绍/);
  assert.match(rule("tools.corpus_search"), /先查「about-usage 使用说明」并加上问题词/);
  // #1788 replaced「问最新博客看博客列表的日期」: the list page is not the source of "latest".
  assert.match(rule("tools.web_fetch"), /先用 corpus_search/);
  assert.match(rule("tools.web_fetch"), /sitemap\.xml/);
  assert.match(rule("tools.web_fetch"), /lastmod/);
  assert.match(rule("tools.web_fetch"), /不要只看 \/blog 列表页/);
  assert.doesNotMatch(rule("tools.web_fetch"), /文章列表，按日期说/);
  for (const role of ["member", "manager", "admin"] as const) {
    const ids = cloudSectionIds(offeredFor(role));
    for (const id of ["rules.4", "rules.7a", "rules.7b", "tools.corpus_search"]) assert.ok(ids.includes(id), `${role} ${id}`);
  }
  // The topic rule has no tool, so a document turn keeps it too.
  assert.ok(cloudSectionIds(DOCUMENT_TOOL_NAMES).includes("rules.7a"));
});

test("#1156 cloud prompt: the corrections are the pending rules, titled as not yet in the persona; the bot keeps its title", () => {
  const cloud = groupSystemPrompt({ corrections: CORRECTIONS, policy, entertainment: {} }, String(GROUP), String(ADMIN), offeredFor("admin"));
  assert.ok(cloud.includes(`${PENDING_RULES_HEADING}\n${CORRECTIONS}`));
  assert.ok(!cloud.includes(CORRECTIONS_HEADING));
  assert.match(cloud, /事实 kind=fact，行为规则 kind=rule/);
  const bot = groupChatPrompt({ corrections: CORRECTIONS, entertainment: false, policy, groupId: GROUP, userId: ADMIN });
  assert.ok(bot.includes(`${CORRECTIONS_HEADING}\n${CORRECTIONS}`) && !bot.includes(PENDING_RULES_HEADING));
});

test("#1155 document turn: identity and hard rules, the model-identity note, no other tool notes", () => {
  const prompt = groupSystemPrompt(undefined, String(GROUP), String(MEMBER), DOCUMENT_TOOL_NAMES);
  assert.ok(prompt.startsWith("你是「夹夹」"));
  assert.match(prompt, /文件读取能力/);
  assert.match(prompt, /绝对不用 Markdown 语法/);
  assert.match(prompt, /隐私红线/);
  assert.match(prompt, /- current_model：/);
  assert.deepEqual(cloudSectionIds(DOCUMENT_TOOL_NAMES).filter(id => id.startsWith("tools.")), ["tools.current_model"]);
  for (const text of ["corpus_search 检索“about-usage", "- web_search", "soa_registration", "today_brief"]) assert.ok(!prompt.includes(text), text);
});

const stub = (name: string): HostTool => ({ name, description: name, parameters: Type.Object({}), effect: "read", async execute() { return { content: [{ type: "text", text: "ok" }] }; } });

test("#1155 loop: the system prompt gets the role's tools that were built, plus current_model", async () => {
  const faux = createFauxCore({ models: [{ id: "scripted", contextWindow: 128_000 }] });
  faux.setResponses([fauxAssistantMessage(fauxText("好")), fauxAssistantMessage(fauxText("好"))]);
  const asked: (readonly string[])[] = [];
  const run = (role: GroupRole, turnId: string) => runGroupTurn({ groupId: String(GROUP), turnId, question: "在吗", userId: String(MEMBER), role }, {
    store: new MemoryGroupSessionStore(), secrets: { get: () => "synthetic-key" },
    // save_correction is built but only an admin may call it; see_image is in every role's list but not built here.
    tools: [stub("web_search"), stub("save_correction"), stub("not_in_any_list")],
    systemPromptFor: async (_input, tools) => { asked.push(tools); return "S"; },
    streamFn: (model, context, options) => faux.streamSimple(model, context, options),
  });
  await run("member", "1");
  await run("admin", "2");
  assert.deepEqual(asked, [["web_search", "current_model"], ["web_search", "save_correction", "current_model"]]);
});
