// #1296：登录以后多出来的两个工具，定义都来自 vendor/jiajia-mcp（v0.1.0-rc.3 起契约里有 ask）。两个都只认 mcp-account.js 的已登录账号。
//   - ask：以账号的身份走网页夹夹同一条链路（/api/agent/chat），额度、对话记录和网页完全共用；
//   - my_questions：读网页「我的问答」同一个接口（/api/workspace/questions），按账号身份取，请求里没有任何可改的用户 id。
import toolsFile from "../vendor/jiajia-mcp/tools.json" with { type: "json" };
import { PAGE_SIZE_MINE, ToolError, addTool, checkCursor, encodeCursor, isObject, readCursor, readOk, urlOf } from "./mcp-tools.js";
import { publicDay, reportZone, secondsUntilNextDay } from "./public-day.js";

const CONTENT_NOTICE = toolsFile.tools[0].outputSchema.oneOf[0].properties.contentNotice.description;
const SSE_MAX = 512 * 1024;
const WEB_PAGE = 20;
const WEB_PAGES_MAX = 100;

const ASK_TOOL = toolsFile.tools.find((tool) => tool.name === "ask");
const MY_QUESTIONS_TOOL = toolsFile.tools.find((tool) => tool.name === "my_questions");
const QUESTION_MAX = ASK_TOOL.inputSchema.properties.question.maxLength;

// ---- ask ----

/** 夹夹回答里的站内来源链接：[标题](同源地址)。外站链接不列入 sources。 */
export function sourcesOf(origin, text) {
  const out = [];
  const seen = new Set();
  for (const [, title, href] of String(text).matchAll(/\[([^\]\n]{1,200})\]\((https?:\/\/[^)\s]+)\)/g)) {
    let url;
    try { url = new URL(href); } catch { continue; }
    if (url.origin !== origin) continue;
    const link = urlOf(origin, `${url.pathname}${url.search}`);
    if (seen.has(link)) continue;
    seen.add(link);
    out.push({ title, url: link });
  }
  return out;
}

/**
 * 读 /api/agent/chat 的响应：SSE 的 done / error 事件，或拒绝时的 JSON。返回 { ok: true, text, remaining } 或 { ok: false, status }。
 * status：quota、busy、invalid、unavailable、failed、timeout。
 */
export async function readAnswer(res) {
  const type = res.headers.get("content-type") || "";
  if (!type.includes("text/event-stream")) {
    const body = await res.json().catch(() => undefined);
    const code = typeof body?.code === "string" ? body.code : undefined;
    if (code === "quota" || code === "busy" || code === "invalid") return { ok: false, status: code };
    if (res.status === 429) return { ok: false, status: "busy" };
    if (res.status === 504) return { ok: false, status: "timeout" };
    return { ok: false, status: res.status === 503 ? "unavailable" : "failed" };
  }
  const reader = res.body?.getReader();
  if (!reader) return { ok: false, status: "failed" };
  const decoder = new TextDecoder();
  let raw = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    raw += decoder.decode(value, { stream: true });
    if (raw.length > SSE_MAX) { await reader.cancel(); return { ok: false, status: "failed" }; }
  }
  let result = { ok: false, status: "failed" };
  for (const block of raw.split("\n\n")) {
    const name = /^event: (.+)$/m.exec(block)?.[1];
    const data = /^data: (.+)$/m.exec(block)?.[1];
    if (!name || !data) continue;
    let payload;
    try { payload = JSON.parse(data); } catch { continue; }
    if (name === "done" && typeof payload.text === "string") result = { ok: true, text: payload.text, remaining: Number.isSafeInteger(payload.remaining) ? payload.remaining : 0 };
    else if (name === "error") result = { ok: false, status: typeof payload.code === "string" ? payload.code : "failed" };
  }
  return result;
}

async function ask(ctx, args) {
  if (!ctx.account || typeof ctx.ask !== "function") throw new ToolError("unavailable", "ask 暂时不可用，请稍后再试");
  const answered = await ctx.ask(args.question);
  if (answered.ok) {
    return { answer: { text: answered.text, sources: sourcesOf(ctx.origin, answered.text), remaining: answered.remaining } };
  }
  if (answered.status === "quota") {
    // 网页的每日额度按报告时区的日历日重置。
    const wait = secondsUntilNextDay(Date.now(), reportZone(ctx.env));
    throw new ToolError("rate_limited", `今天的提问次数已用完（和网页共用同一份额度），至少等 ${wait} 秒再问，不要换个问法立刻重试`, { retryAfterSeconds: wait });
  }
  if (answered.status === "busy") throw new ToolError("rate_limited", "上一个问题还在回答中，至少等 10 秒再问", { retryAfterSeconds: 10 });
  if (answered.status === "invalid") throw new ToolError("invalid_params", `question 为空或超过 ${QUESTION_MAX} 字`);
  throw new ToolError("unavailable", answered.status === "timeout" ? "夹夹这次没有答完，请稍后重试" : "夹夹暂时没有回答，请稍后重试");
}

// ---- my_questions ----

async function myQuestions(ctx, args) {
  const since = args.since;
  const zone = reportZone(ctx.env);
  const query = since ? { since } : {};
  let offset = 0;
  if (args.cursor) offset = checkCursor(readCursor(args.cursor, "my_questions"), query).o;
  // 网页接口按时间倒序、每页 20 条，没有日期参数：从第一页读起，到比 since 早的记录就停；游标记的是筛过之后的位置。
  const want = offset + PAGE_SIZE_MINE + 1;
  const found = [];
  for (let page = 1; page <= WEB_PAGES_MAX && found.length < want; page += 1) {
    const body = await readOk(ctx.read, `/api/workspace/questions?page=${page}`, { missing: "unavailable" });
    const items = Array.isArray(body.items) ? body.items : [];
    let older = false;
    for (const item of items) {
      if (since && publicDay(item.t, zone) < since) { older = true; break; }
      found.push(item);
    }
    if (older || items.length < WEB_PAGE) break;
  }
  const items = found.slice(offset, offset + PAGE_SIZE_MINE).map((item) => {
    // 只有已经公开、当前仍可见的才给地址；只有本人看得到的记录没有地址。
    const publicUrl = item.status === "entry" || item.status === "public" ? publicLink(ctx.origin, item.url) : undefined;
    return {
      id: String(item.id), source: item.source, askedAt: String(item.t), question: String(item.question ?? ""), answer: String(item.answer ?? ""),
      ...(publicUrl ? { publicUrl } : {}),
    };
  });
  const next = offset + items.length;
  return { items, nextCursor: items.length && found.length > next ? encodeCursor({ t: "my_questions", g: "mine", q: query, o: next }) : null };
}

function publicLink(origin, href) {
  try {
    const url = new URL(href);
    return url.origin === origin ? urlOf(origin, `${url.pathname}${url.search}`) : undefined;
  } catch {
    return undefined;
  }
}

addTool(ASK_TOOL, ask);
addTool(MY_QUESTIONS_TOOL, myQuestions);
