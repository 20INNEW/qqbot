// #1186、#1296：8 个公开内容工具（账号层的 ask、my_questions 在 mcp-account-tools.js 里用 addTool 登记）。参数按 vendor/jiajia-mcp 的 inputSchema 校验，内容只经 public-read.js 以访客身份读网站自己的
// 公开接口，再转成契约的 outputSchema（https://github.com/Joye-Co/jiajia-mcp/blob/main/docs/mcp.md「对象」「工具」「错误」）。字段怎么来的见每个 *Of 函数。
// 进到工具以后的错都放进结果（isError + code），不回 HTTP 状态码。
import toolsFile from "../vendor/jiajia-mcp/tools.json" with { type: "json" };
import { reportPath as canonicalReportPath, reportPublicId } from "../lib/report-permalink.js";
import { boundedText, cleanResult } from "./mcp-safety.js";
import { publicDay, reportZone } from "./public-day.js";
import { PublicReadError } from "./public-read.js";
import { interviewSectionHasPublished, noPublishedInterviews, rememberInterviewCatalog, zeroResultsMessage } from "../lib/interview-catalog.js";

const SCHEMA = Object.fromEntries(toolsFile.tools.map((tool) => [tool.name, tool.inputSchema]));
// 固定文案在 schema 里是 contentNotice 的说明，不在这里另写一份。
const CONTENT_NOTICE = toolsFile.tools[0].outputSchema.oneOf[0].properties.contentNotice.description;
const LICENSE = "CC BY-NC 4.0";
const QUERY_MAX = 120;
const DATE_KEYS = new Set(["since", "until", "date"]);
const DAY_MS = 86_400_000;
// 每组每页条数（契约上限 10）。网站搜索的问答一节固定 5 条、面经列表固定 15 条一页，这两组按 5 条翻页才能和网站的页对齐。
export const PAGE_SIZE_MINE = 10;
const PAGE = { answer: 10, discussion: 5, interview: 5, report: 10, mine: PAGE_SIZE_MINE };
const SNIPPET = 240;
const TITLE = 80;
// get_answer 补读来源讨论和相关答案的上限，防止一条答案触发过多读取。
const LINKED_MAX = 10;

// 每个错误码对调用方 agent 的说明：它据此决定下一步。
const MESSAGES = {
  invalid_params: "参数不对，请按工具说明修改参数",
  not_found: "内容不存在、已撤回或当前不可见。不要再引用这条，也不要重试",
  unavailable: "暂时读不到数据，请稍后重试",
};

export class ToolError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}

export const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const cut = (text, size) => {
  const chars = [...String(text ?? "")];
  return chars.length > size ? `${chars.slice(0, size).join("")}…` : chars.join("");
};

function realDate(day) {
  const time = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day;
}
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** 按 inputSchema 校验；只用到 schema 里出现的关键字。返回清理后的参数，不合法时抛 invalid_params。 */
export function checkArgs(name, args) {
  const schema = SCHEMA[name];
  if (!isObject(args)) throw new ToolError("invalid_params", "参数必须是对象");
  const properties = schema.properties ?? {};
  for (const key of Object.keys(args)) if (!Object.hasOwn(properties, key)) throw new ToolError("invalid_params", `不认识的参数：${key}`);
  for (const key of schema.required ?? []) if (!Object.hasOwn(args, key)) throw new ToolError("invalid_params", `缺少参数：${key}`);
  const out = {};
  for (const [key, value] of Object.entries(args)) {
    const rule = properties[key];
    if (rule.enum) {
      if (!rule.enum.includes(value)) throw new ToolError("invalid_params", `${key} 只能是 ${rule.enum.join(" / ")}`);
    } else if (rule.type === "string") {
      if (typeof value !== "string" || value.length < (rule.minLength ?? 0)) throw new ToolError("invalid_params", `${key} 必须是非空字符串`);
      if (rule.maxLength && [...value].length > rule.maxLength) throw new ToolError("invalid_params", `${key} 不能超过 ${rule.maxLength} 字`);
      if (rule.pattern && !new RegExp(rule.pattern).test(value)) throw new ToolError("invalid_params", `${key} 格式不对`);
      if (DATE_KEYS.has(key) && !realDate(value)) throw new ToolError("invalid_params", `${key} 不是真实存在的日期`);
    }
    out[key] = value;
  }
  // query 超过 120 字先截断再查，不报参数错误。
  if (typeof out.query === "string") out.query = [...out.query.trim()].slice(0, QUERY_MAX).join("");
  return out;
}

// ---- 游标：不透明字符串，绑定工具、分组和首次查询条件 ----

export const encodeCursor = (state) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(state))))
  .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

export function readCursor(cursor, tool) {
  let state;
  try {
    const bytes = Uint8Array.from(atob(cursor.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
    state = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ToolError("invalid_params", "cursor 无效，请原样传回上一页的 nextCursor");
  }
  if (!isObject(state) || state.t !== tool || !Object.hasOwn(PAGE, state.g) || !Number.isSafeInteger(state.o) || state.o < 0 || !isObject(state.q)) {
    throw new ToolError("invalid_params", "cursor 无效，请原样传回上一页的 nextCursor");
  }
  return state;
}

export function checkCursor(state, query) {
  if (JSON.stringify(state.q) !== JSON.stringify(query)) throw new ToolError("invalid_params", "cursor 和这次的查询条件不匹配，请保留原查询条件");
  return state;
}

// ---- 读取：状态码映射到契约的错误码 ----

export async function readOk(read, path, { missing = "not_found" } = {}) {
  let res;
  try {
    res = await read(path);
  } catch (error) {
    if (error instanceof PublicReadError) throw new ToolError("unavailable", MESSAGES.unavailable);
    throw error;
  }
  if (res.status === 200 && isObject(res.body)) return res.body;
  if (res.status === 404 || res.status === 400) {
    if (missing) throw new ToolError(missing, MESSAGES[missing]);
  }
  if (res.status === 429) throw new ToolError("rate_limited", "请求过于频繁，至少等 60 秒再试", { retryAfterSeconds: 60 });
  throw new ToolError("unavailable", MESSAGES.unavailable);
}

const listItems = (body) => (Array.isArray(body?.items) ? body.items : []);

// ---- 对象：网站接口的字段 → 契约字段 ----

export function urlOf(origin, path) {
  const url = new URL(path, origin);
  if (url.origin !== origin) throw new ToolError("unavailable", "内容地址无效");
  url.searchParams.set("utm_source", "mcp");
  return url.href;
}

const answerSummaryOf = (origin, entry) => ({
  id: entry.id, type: "answer", url: urlOf(origin, entry.path), updatedAt: entry.updatedAt, license: LICENSE,
  title: cut(entry.title, TITLE), snippet: cut(entry.conclusion, SNIPPET),
});

const discussionPath = (item) => (item.kind === "qa" && item.path ? item.path : `/discussions?id=${encodeURIComponent(item.id)}`);

function discussionTitle(item, first) {
  const base = String(first ?? "");
  const sub = item?.kind === "qa" && typeof item.listSubtitle === "string" ? item.listSubtitle.trim() : "";
  if (!sub) return cut(base, TITLE);
  const extra = ` · ${sub}`;
  const room = Math.max(1, TITLE - [...extra].length);
  const head = [...base].length <= room ? base : `${[...base].slice(0, Math.max(1, room - 1)).join("")}…`;
  const joined = `${head}${extra}`;
  return [...joined].length <= TITLE ? joined : cut(joined, TITLE);
}

function discussionSummaryOf(origin, item) {
  const qa = item.kind === "qa";
  const first = qa ? item.question?.text : item.message?.text;
  return {
    id: item.code ?? item.id, type: "discussion", url: urlOf(origin, discussionPath(item)), updatedAt: item.t, license: LICENSE,
    title: discussionTitle(item, first), snippet: cut(qa ? item.answer?.text : item.message?.text, SNIPPET),
  };
}

const interviewPath = (item) => `/interviews?id=${encodeURIComponent(item.id)}`;
const interviewSummaryOf = (origin, item) => ({
  id: item.id, type: "interview", url: urlOf(origin, interviewPath(item)), updatedAt: item.publishedAt, license: LICENSE,
  title: cut(item.title || `${item.company} ${item.role}`, TITLE), snippet: cut((item.questions ?? []).join("；"), SNIPPET),
});

const reportTitle = (item) => `${item.date} ${item.kind === "weekly" ? "周报" : "日报"}`;
const reportPath = (item) => canonicalReportPath(reportPublicId(item)) || `/reports?id=${encodeURIComponent(item.id)}`;
const reportSummaryOf = (origin, item) => ({
  id: item.id, type: "report", url: urlOf(origin, reportPath(item)), updatedAt: item.date, license: LICENSE,
  title: reportTitle(item), snippet: cut(item.content, SNIPPET),
});

const topicOf = (origin, topic, answerCount) => ({
  id: topic.id, name: topic.name, summary: topic.intro ?? "", answerCount, url: urlOf(origin, `/topics/${topic.slug ?? topic.id}`),
});

const SUMMARY_OF = { answer: answerSummaryOf, discussion: discussionSummaryOf, interview: interviewSummaryOf, report: reportSummaryOf };

// ---- 分组列表：每组一个网站列表接口，按偏移量续页 ----

function groupPath(group, query, offset) {
  const size = PAGE[group];
  const params = new URLSearchParams();
  if (query.query) params.set("q", query.query);
  if (query.since) params.set("from", query.since);
  if (query.until) params.set("to", query.until);
  if (query.topic && group !== "interview" && group !== "report") params.set("topic", query.topic);
  if (group === "interview") {
    // 面经列表固定 15 条一页，没有 pageSize 参数。
    params.set("page", String(Math.floor(offset / 15) + 1));
    return `/api/public/interviews?${params}`;
  }
  params.set("page", String(offset / size + 1));
  params.set("pageSize", String(size));
  if (group === "answer") return `/api/public/entries?${params}`;
  if (group === "discussion") {
    // search 和网站搜索一样只搜问答；list_updates 列出问答和独立讨论。
    if (!query.query) params.set("view", "all");
    return `/api/public/conversations?${params}`;
  }
  return `/api/public/reports?${params}`;
}

function pageOf(origin, tool, group, query, offset, body) {
  const all = listItems(body);
  const size = PAGE[group];
  const items = (group === "interview" ? all.slice(offset % 15, offset % 15 + size) : all.slice(0, size)).map((item) => SUMMARY_OF[group](origin, item));
  const total = Number.isFinite(body?.total) ? body.total : offset + items.length;
  const next = offset + items.length;
  return { items, nextCursor: items.length && next < total ? encodeCursor({ t: tool, g: group, q: query, o: next }) : null };
}

// 话题只属于答案和讨论：带 topic 时面经和报告这一组为空，不去读。
const emptyGroup = () => ({ items: [], nextCursor: null });
const topicLess = (group, query) => query.topic && (group === "interview" || group === "report");

async function readGroup(ctx, tool, group, query, offset) {
  if (topicLess(group, query)) return emptyGroup();
  return pageOf(ctx.origin, tool, group, query, offset, await readOk(ctx.read, groupPath(group, query, offset), { missing: "invalid_params" }));
}

// ---- 工具 ----

const SEARCH_GROUPS = ["answer", "discussion", "interview"];

async function search(ctx, args) {
  const query = { query: args.query, ...(args.topic ? { topic: args.topic } : {}) };
  if (!query.query) throw new ToolError("invalid_params", "query 必须是非空字符串");
  if (args.cursor) {
    const state = checkCursor(readCursor(args.cursor, "search"), query);
    return { groups: { [state.g]: await readGroup(ctx, "search", state.g, query, state.o) } };
  }
  const kinds = !args.kind || args.kind === "all" ? SEARCH_GROUPS : [args.kind];
  const groups = {};
  // 合并搜索由 /api/public/search 自己记 search_zero。指定分组或话题不走那条请求，零结果要在这里记，否则进不了缺口池（#1658）。
  let viaSiteSearch = false;
  // 本轮已经读到的面经组。能看出已有面经时，零结果不再打 /api/public/interviews?page=1（#1705）。
  let interviewBody;
  if (kinds.length > 1 && !query.topic) {
    viaSiteSearch = true;
    // 不带话题时复用网站搜索：一次请求拿到三节的第一页。
    const params = new URLSearchParams({ q: query.query, pageSize: String(PAGE.answer) });
    const body = await readOk(ctx.read, `/api/public/search?${params}`, { missing: "invalid_params" });
    const sections = { answer: body.entries, discussion: body.qa, interview: body.interviews };
    interviewBody = sections.interview;
    for (const group of kinds) {
      if (!isObject(sections[group]) || sections[group].error) throw new ToolError("unavailable", MESSAGES.unavailable);
      groups[group] = pageOf(ctx.origin, "search", group, query, 0, sections[group]);
    }
  } else {
    for (const group of kinds) {
      if (group === "interview" && !topicLess(group, query)) {
        interviewBody = await readOk(ctx.read, groupPath(group, query, 0), { missing: "invalid_params" });
        groups[group] = pageOf(ctx.origin, "search", group, query, 0, interviewBody);
      } else {
        groups[group] = await readGroup(ctx, "search", group, query, 0);
      }
    }
  }
  const result = { groups };
  if (Object.values(groups).every((group) => group.items.length === 0)) {
    const join = ctx.meta.join;
    // #1697：零结果的下一步是换词或 list_topics。公开面经为 0 时说明先用 search，不把下一步指到 get_interview。
    if (interviewSectionHasPublished(interviewBody)) rememberInterviewCatalog(false);
    const emptyCatalog = await noPublishedInterviews(ctx.read);
    result.zeroResults = {
      message: zeroResultsMessage(emptyCatalog),
      suggestions: ["换成更短的中文关键词，2～4 个词", "去掉限定词或话题再搜", "用 list_topics 按话题浏览"],
      ...(isObject(join) && join.text ? { joinGroup: [join.text, join.url].filter(Boolean).join(" ") } : {}),
    };
    if (!viaSiteSearch && ctx.env?.DB) {
      // Same split as public-search-route.js: plain-node gateway tests do not take this branch.
      try {
        const [{ d1Sql }, { recordGapSignal }, { gapIgnoreFromEnv }] = await Promise.all([
          import("../../src/db/sql.js"), import("../../src/knowledge-gap/signals.js"), import("../../src/knowledge-gap/ignore.js"),
        ]);
        await recordGapSignal(d1Sql(ctx.env.DB), {
          channel: "search_zero", text: query.query, day: new Date().toISOString().slice(0, 10), ignore: gapIgnoreFromEnv(ctx.env),
        });
      } catch { /* the search result still returns */ }
    }
  }
  return result;
}

function updateRange(ctx, args) {
  const today = publicDay(Date.now(), reportZone(ctx.env));
  let since = args.since;
  let until = args.until;
  if (!since && !until) { until = today; since = addDays(today, -6); }
  else if (!until) until = today;
  else if (!since) since = addDays(until, -6);
  if (since > until) throw new ToolError("invalid_params", "since 不能晚于 until");
  return { since, until };
}

async function listUpdates(ctx, args) {
  const kinds = !args.kind || args.kind === "all" ? ["answer", "discussion", "report"] : [args.kind];
  if (args.cursor) {
    // 续页沿用首次查询算出的日期范围，跨天也不变；调用方显式传的日期必须和它一致。
    const state = readCursor(args.cursor, "list_updates");
    const range = { since: state.q.since, until: state.q.until };
    if ((args.since && args.since !== range.since) || (args.until && args.until !== range.until)) {
      throw new ToolError("invalid_params", "cursor 和这次的查询条件不匹配，请保留原查询条件");
    }
    const query = { ...range, ...(args.topic ? { topic: args.topic } : {}) };
    checkCursor(state, query);
    return { range, groups: { [state.g]: await readGroup(ctx, "list_updates", state.g, query, state.o) } };
  }
  const range = updateRange(ctx, args);
  const query = { ...range, ...(args.topic ? { topic: args.topic } : {}) };
  const groups = {};
  for (const group of kinds) groups[group] = await readGroup(ctx, "list_updates", group, query, 0);
  return { range, groups };
}

async function readEntry(ctx, id) {
  const [entry] = listItems(await readOk(ctx.read, `/api/public/entries?${new URLSearchParams({ id })}`));
  if (!entry) throw new ToolError("not_found", MESSAGES.not_found);
  return entry;
}

async function getAnswer(ctx, args) {
  const entry = await readEntry(ctx, args.id);
  const perspectives = [
    ...(entry.discussion?.sides ?? []).map((side) => ({ label: side.label, text: (side.reasons ?? []).join("；") })),
    ...(entry.discussion?.consensus ? [{ label: "共识", text: entry.discussion.consensus }] : []),
  ];
  // 来源讨论和相关答案各读一次：来源可能是问答也可能是独立讨论，只看编号分不出规范地址。读不到（未公开、已撤回）就不列。
  const sources = [];
  for (const id of (entry.sourceIds ?? []).slice(0, LINKED_MAX)) {
    const res = await ctx.read(`/api/public/conversations?${new URLSearchParams({ id })}`).catch(() => undefined);
    const [item] = res?.status === 200 ? listItems(res.body) : [];
    if (item) sources.push(urlOf(ctx.origin, discussionPath(item)));
  }
  const related = [];
  for (const id of (entry.relatedIds ?? []).slice(0, LINKED_MAX)) {
    const res = await ctx.read(`/api/public/entries?${new URLSearchParams({ id })}`).catch(() => undefined);
    const [item] = res?.status === 200 ? listItems(res.body) : [];
    if (item) related.push(answerSummaryOf(ctx.origin, item));
  }
  return {
    answer: {
      ...answerSummaryOf(ctx.origin, entry),
      title: entry.title,
      contributors: (entry.contributors ?? []).map((person) => person.name).filter(Boolean),
      conclusion: entry.conclusion,
      points: entry.points ?? [],
      ...(perspectives.length ? { perspectives } : {}),
      asOf: entry.asOf,
      mayExpire: !!entry.mayExpire,
      sources,
      related,
    },
  };
}

const message = (m) => ({ role: m.role === "bot" ? "bot" : "user", name: m.speaker, time: m.t, text: m.text });

async function getDiscussion(ctx, args) {
  const [item] = listItems(await readOk(ctx.read, `/api/public/conversations?${new URLSearchParams({ id: args.id })}`));
  if (!item) throw new ToolError("not_found", MESSAGES.not_found);
  const messages = (item.kind === "qa" ? [...(item.context ?? []), item.question, item.answer] : [item.message])
    .filter(Boolean).sort((a, b) => String(a.t).localeCompare(String(b.t))).map(message);
  const contributors = [...new Set(messages.filter((m) => m.role === "user").map((m) => m.name).filter(Boolean))];
  const { title: _title, snippet: _snippet, ...head } = discussionSummaryOf(ctx.origin, item);
  return { discussion: { ...head, contributors, messages } };
}

async function getInterview(ctx, args) {
  const [item] = listItems(await readOk(ctx.read, `/api/public/interviews?${new URLSearchParams({ id: args.id })}`));
  if (!item) throw new ToolError("not_found", MESSAGES.not_found);
  const { title: _title, snippet: _snippet, ...head } = interviewSummaryOf(ctx.origin, item);
  return {
    interview: {
      ...head,
      // 面经是匿名投稿，没有发言人。
      contributors: [],
      company: item.company ?? "",
      position: item.role ?? "",
      rounds: [{ name: item.round ?? "", questions: item.questions ?? [] }],
      reverseQuestions: item.reverseQuestions ?? [],
      experience: (item.experience ?? []).join("\n"),
    },
  };
}

async function getReport(ctx, args) {
  // id 与 kind、date 互斥；只传 date 不行。这条不写进 inputSchema，在这里检查。
  if (args.id !== undefined && (args.kind !== undefined || args.date !== undefined)) throw new ToolError("invalid_params", "id 不能和 kind、date 同时传");
  if (args.id === undefined && args.kind === undefined) throw new ToolError("invalid_params", "传 id，或者传 kind（可以再加 date）");
  const params = args.id !== undefined
    ? new URLSearchParams({ id: args.id })
    : new URLSearchParams({ kind: args.kind, pageSize: "1", ...(args.date ? { from: args.date, to: args.date } : {}) });
  // 指定的报告不存在时是 not_found，不改给最新一份。
  let [item] = listItems(await readOk(ctx.read, `/api/public/reports?${params}`));
  if (!item) throw new ToolError("not_found", MESSAGES.not_found);
  // 列表只带正文开头（#1339）；按 kind 找到的这一份再按 id 读全文。
  if (args.id === undefined) {
    [item] = listItems(await readOk(ctx.read, `/api/public/reports?${new URLSearchParams({ id: item.id })}`));
    if (!item) throw new ToolError("not_found", MESSAGES.not_found);
  }
  const { snippet: _snippet, ...head } = reportSummaryOf(ctx.origin, item);
  return { report: { ...head, contributors: [], kind: item.kind, date: item.date, body: item.content ?? "" } };
}

async function listTopics(ctx) {
  const body = await readOk(ctx.read, "/api/public/topics", { missing: "unavailable" });
  return { topics: listItems(body).map((topic) => topicOf(ctx.origin, topic, topic.entryCount ?? 0)) };
}

async function getTopic(ctx, args) {
  const [topic] = listItems(await readOk(ctx.read, `/api/public/topics?${new URLSearchParams({ id: args.id })}`));
  if (!topic) throw new ToolError("not_found", MESSAGES.not_found);
  const steps = (topic.steps ?? []).map((step) => ({ title: step.name, answers: (step.entries ?? []).map((e) => answerSummaryOf(ctx.origin, e)) }));
  const others = (topic.unstepped ?? []).map((e) => answerSummaryOf(ctx.origin, e));
  const answerCount = steps.reduce((n, step) => n + step.answers.length, others.length);
  return { topic: { ...topicOf(ctx.origin, topic, answerCount), steps, others } };
}

const TOOLS = {
  search, list_updates: listUpdates, get_answer: getAnswer, get_discussion: getDiscussion,
  get_interview: getInterview, get_report: getReport, list_topics: listTopics, get_topic: getTopic,
};

/** 登记账号层的工具（mcp-account-tools.js）：参数规则和实现。 */
export function addTool(definition, run) {
  SCHEMA[definition.name] = definition.inputSchema;
  TOOLS[definition.name] = run;
}

export function errorResult(code, message, extra = {}) {
  const error = { code, message, ...extra };
  return { content: [{ type: "text", text: message }], structuredContent: { error }, isError: true };
}

/**
 * 用量口径：error 是工具错误；zero 是正常执行但没有内容；content 是成功返回了
 * 至少一条内容，周活只看它。错误不算零结果。
 */
export function outcomeOf(result) {
  if (!result || result.isError) return "error";
  const data = result.structuredContent ?? {};
  const lists = [];
  if (data.groups) for (const group of Object.values(data.groups)) lists.push(group.items);
  if (data.topics) lists.push(data.topics);
  if (data.topic) lists.push(data.topic.others, ...data.topic.steps.map((step) => step.answers));
  if (!lists.length) return "content";
  return lists.some((items) => Array.isArray(items) && items.length > 0) ? "content" : "zero";
}

/**
 * #1513、#1547：网站公开页把正文里的昵称换成「群友 X」，MCP 读的公开接口里条目标题、结论、要点、观点、专题名、小节名
 * 还带着原昵称。这里和公开页用同一张昵称表、同一个替换函数（再加 strictMaps 的几个例外）再过一遍，一律给化名。
 * 没有例外：网页对已验证群友显示发言人原昵称，MCP 对群友也不给（jiajia-mcp 契约：任何账号都不出原昵称，群友也一样；
 * test/mcp-account.ts）。
 * 表读不到就报「暂时不可用」，不能原样放行。没有数据库（离线样例）时没有昵称表，不处理。
 */
async function nicknamePass(env) {
  // 动态引入：d1-batch、projection-cache、public-projection-route 都连着 src 里的 .ts，gateway 的 node --test 直接跑 .js，静态引入会让 mcp.js 在测试里加载失败；wrangler 打包照常带上。
  const { sqlOf } = await import("./d1-batch.js");
  const sql = sqlOf(env);
  if (!sql) return null;
  const { projectionRevision } = await import("./projection-cache.js");
  const { nicknames } = await import("./public-projection-route.js");
  const { pseudonymizeText, strictMaps } = await import("../../src/dashboard/nicknames.js");
  const { spacedNicks } = await import("../../src/weekly-picks/draft.js");
  const maps = strictMaps(await nicknames(sql, await projectionRevision(sql)));
  // 只换昵称；号码和邮箱由随后的 cleanText 打码（presentPublicText 会把它们直接删掉，样例里就看不出打码了）。
  const present = spacedNicks((text) => pseudonymizeText(text, maps), maps.toDisplay.map(([nick]) => nick));
  // spacedNicks 先做 NFKC（全角、省略号都会变），没换掉任何昵称时把原文还回去，不改写无关正文。
  return (text) => {
    const out = present(text);
    return out === text.normalize("NFKC") ? text : out;
  };
}

/**
 * callTool(name, args, { env, url, read, account, ask }) → tools/call 的 result。account 是 mcp-account.js 的已登录账号，
 * ask 是 mcp-account-tools.js 的 ask 工具要用的提问函数（由 mcp.js 注入）。
 * 每次先读一次 meta：条目、话题和面经接口在站点关闭时仍会应答，只能从 meta 看出开关（site_closed）。
 */
export async function callTool(name, args, { env, url, read, account, ask }) {
  const run = TOOLS[name];
  if (!run || !read) return errorResult("unavailable", "这个工具暂时不可用，请稍后再试");
  try {
    const checked = checkArgs(name, args);
    const meta = await readOk(read, "/api/public/meta", { missing: "unavailable" });
    if (meta.enabled === false) throw new ToolError("site_closed", "网站公开内容暂时关闭，请稍后再试，不要换工具绕过");
    // 安全处理在最后统一做：每个正文字符串都清理一遍，文本 content 用随机边界包住（mcp-safety.js）。
    const raw = { contentNotice: CONTENT_NOTICE, ...(await run({ env, origin: url.origin, read, meta, account, ask }, checked)) };
    const data = cleanResult(raw, "", await nicknamePass(env));
    return { content: [{ type: "text", text: boundedText(CONTENT_NOTICE, data) }], structuredContent: data, isError: false };
  } catch (error) {
    if (error instanceof ToolError) return errorResult(error.code, error.message, error.extra);
    console.error({ event: "mcp_tool_failed", tool: name, reason: String(error?.name || "Error") });
    return errorResult("unavailable", MESSAGES.unavailable);
  }
}
