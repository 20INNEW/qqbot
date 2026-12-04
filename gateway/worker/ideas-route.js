// 群友点子墙（#1283）。公开：GET /api/public/ideas，只读 idea_wall（0080）里 status = 'published' 的行。
// 后台：/api/admin/ideas，GET 列表（所有状态，带原文）；POST { action: "create", text, nick? } 录入一条（永远是 pending）；
// POST { action: "publish" | "withdraw", id } 改状态。点子的来源就是管理员在后台录入，不从群聊里自动挑。
// 不读也不写别的表：不进知识库，不碰 MCP；表里没有 QQ 号、群号。
import { adminGate } from "./admin-auth.js";
import { json, readJson, sqlOf } from "./d1-batch.js";
import { PUBLIC_STATUS, cleanIdea, ideaAdminRow, ideaView } from "../lib/idea-wall.js";

const PAGE_SIZE = 200;
// 翻页游标：上一页最后一条的 "<submitted_at>~<id>"，下一页从它之后（更早）开始。
const CURSOR = /^(\d{4}-\d{2}-\d{2}T[0-9:.]{8,12}Z)~([1-9]\d{0,15})$/;
const ACTIONS = new Set(["create", "publish", "withdraw"]);
const finish = (response, request) => request.method === "HEAD" ? new Response(null, { status: response.status, headers: response.headers }) : response;
const missingTable = (error) => /no such table/i.test(String(error?.message || ""));
const stamp = () => new Date().toISOString();

export async function handlePublicIdeas(request, env) {
  const sql = sqlOf(env);
  if (!sql) return json(503, { error: "点子墙暂不可用" });
  const page = pageOf(request);
  if (!page) return finish(json(400, { error: "参数无效" }), request);
  try {
    const rows = await sql.prepare(`SELECT id, text, nick, status, submitted_at FROM idea_wall WHERE status = ?${page.where} ORDER BY submitted_at DESC, id DESC LIMIT ?`).bind(PUBLIC_STATUS, ...page.binds, PAGE_SIZE + 1).all();
    const more = rows.length > PAGE_SIZE;
    const shown = more ? rows.slice(0, PAGE_SIZE) : rows;
    const items = shown.map(ideaView).filter(Boolean);
    return finish(json(200, { items, total: items.length, ...(more ? { next: cursorOf(shown[shown.length - 1]) } : {}) }), request);
  } catch (error) {
    // 0080 没应用时表不存在：当作还没有内容。
    if (missingTable(error)) return finish(json(200, { items: [], total: 0 }), request);
    console.error({ event: "public_ideas_failed", reason: String(error?.name || "Error") });
    return finish(json(503, { error: "点子墙暂不可用" }), request);
  }
}

/** 只认 ?before=<游标>；别的参数、重复的参数、坏游标都是 undefined（400）。 */
function pageOf(request) {
  const params = [...new URL(request.url).searchParams];
  if (!params.length) return { where: "", binds: [] };
  if (params.length !== 1 || params[0][0] !== "before") return undefined;
  const match = CURSOR.exec(params[0][1]);
  return match ? { where: " AND (submitted_at < ? OR (submitted_at = ? AND id < ?))", binds: [match[1], match[1], Number(match[2])] } : undefined;
}
const cursorOf = (row) => `${row.submitted_at}~${row.id}`;

const SELECT = "SELECT id, text, nick, status, submitted_at, reviewed_at FROM idea_wall";

export async function handleAdminIdeas(request, env) {
  const gate = await adminGate(request, env);
  if (gate instanceof Response) return gate;
  const sql = sqlOf(env);
  if (!sql) return json(503, { error: "点子墙暂不可用" });
  try {
    if (request.method === "POST") return await write(request, sql);
    if (request.method !== "GET") return json(405, { error: "method not allowed" });
    const page = pageOf(request);
    if (!page) return json(400, { error: "参数无效" });
    const rows = await sql.prepare(`${SELECT}${page.where.replace(" AND", " WHERE")} ORDER BY submitted_at DESC, id DESC LIMIT ?`).bind(...page.binds, PAGE_SIZE + 1).all();
    const more = rows.length > PAGE_SIZE;
    const shown = more ? rows.slice(0, PAGE_SIZE) : rows;
    return json(200, { items: shown.map(ideaAdminRow), total: shown.length, ...(more ? { next: cursorOf(shown[shown.length - 1]) } : {}) });
  } catch (error) {
    console.error({ event: "admin_ideas_failed", reason: String(error?.name || "Error") });
    return json(503, missingTable(error) ? { error: "点子墙还没建表", code: "IDEAS_MISSING" } : { error: "点子墙暂不可用", code: "IDEAS_FAILED" });
  }
}

async function write(request, sql) {
  const body = await readJson(request, 4096);
  if (!body || typeof body !== "object" || !ACTIONS.has(body.action)) return json(400, { error: "参数无效" });
  if (body.action === "create") {
    const cleaned = cleanIdea(body);
    if (cleaned.error) return json(422, { error: cleaned.error });
    // RETURNING：返回的就是这次插入的那一行，并发录入时不会拿到别人的。
    const row = await sql.prepare("INSERT INTO idea_wall (text, nick, status, submitted_at) VALUES (?, ?, 'pending', ?) RETURNING id, text, nick, status, submitted_at, reviewed_at").bind(cleaned.text, cleaned.nick, stamp()).first();
    if (!row) return json(503, { error: "点子墙暂不可用", code: "IDEAS_FAILED" });
    console.log({ event: "idea_wall", action: "create" });
    return json(201, { items: [ideaAdminRow(row)] });
  }
  if (!Number.isSafeInteger(body.id) || body.id < 1) return json(400, { error: "参数无效" });
  const row = await sql.prepare(`${SELECT} WHERE id = ?`).bind(body.id).first();
  if (!row) return json(404, { error: "找不到这条点子" });
  if (body.action === "publish") {
    if (row.status === PUBLIC_STATUS) return json(409, { error: "这条点子已经展示" });
    // 公开页会再扫一遍；现在就过不了的，不让发布，免得发布了却看不到。
    if (!ideaView({ ...row, status: PUBLIC_STATUS })) return json(422, { error: "这条点子没通过检查，不能展示" });
    await sql.prepare("UPDATE idea_wall SET status = 'published', reviewed_at = ? WHERE id = ? AND status != 'published'").bind(stamp(), row.id).run();
  } else {
    if (row.status !== PUBLIC_STATUS) return json(409, { error: "这条点子现在没有展示，不用撤回" });
    await sql.prepare("UPDATE idea_wall SET status = 'withdrawn', reviewed_at = ? WHERE id = ? AND status = 'published'").bind(stamp(), row.id).run();
  }
  console.log({ event: "idea_wall", action: body.action });
  const fresh = await sql.prepare(`${SELECT} WHERE id = ?`).bind(row.id).first();
  return json(200, { items: [ideaAdminRow(fresh)] });
}
