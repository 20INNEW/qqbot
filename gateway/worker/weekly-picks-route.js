// GET /api/public/weekly-picks（#1208）：已公开的每周精选。不带参数是周列表，?week=<周一日期> 是一周。
// 只读 #1210 的 weekly_picks（0060）里 status = 'published'（管理员在后台发布）的行，pending 和 withdrawn 都不公开，每个字段在这里再扫一遍（gateway/lib/weekly-picks.js）。表还没建（迁移 0060（#1210）没应用）时是空列表 / 404：没有发布的行就什么都不公开。
import { presentPublicText, replaceable } from "../../src/dashboard/nicknames.js";
import { projectionRevision } from "./projection-cache.js";
import { json, sqlOf } from "./d1-batch.js";
import { nicknames, publicEnabled } from "./public-projection-route.js";
import { PUBLIC_STATUS, collapseSpacedNicknames, isWeekDay, weeklyListItem, weeklyView } from "../lib/weekly-picks.js";

const LIST_MAX = 200;
const COLUMNS = "week, status, draft, generated_at";
// 公开的条件只有一个：status = 'published'。pending（待审）和 withdrawn（已撤回）都当不存在；重新生成已发布的周会被生成端拒绝（409），所以不会换掉已发布的内容。
const PUBLISHED = "FROM weekly_picks WHERE status = ?";

/**
 * 草稿正文由模型写，可能带着群友的昵称。和公开问答同一套假名表：已知昵称换成「群友 N」，换不掉的账号形状再去掉。
 * 公开接口和后台预览都用这一个函数，预览才和公开页一样。
 */
export async function weeklyPresenter(sql) {
  const maps = await nicknames(sql, await projectionRevision(sql, "meta"));
  const nicks = maps.toDisplay.map(([nick]) => nick).filter(replaceable);
  return (text) => presentPublicText(collapseSpacedNicknames(text, nicks), maps, false);
}

const finish = (response, request) => request.method === "HEAD" ? new Response(null, { status: response.status, headers: response.headers }) : response;

export async function handlePublicWeekly(request, env) {
  const sql = sqlOf(env);
  if (!sql) return json(503, { error: "每周精选暂不可用" });
  const url = new URL(request.url);
  const keys = [...url.searchParams.keys()];
  if (keys.some((key) => key !== "week") || url.searchParams.getAll("week").length > 1) return finish(json(400, { error: "参数无效" }), request);
  const week = url.searchParams.get("week");
  if (week !== null && !isWeekDay(week)) return finish(json(400, { error: "参数无效" }), request);
  try {
    if (!(await publicEnabled(env).catch(() => true))) return finish(json(404, { error: "公开内容尚未开放" }), request);
    const present = await weeklyPresenter(sql);
    if (week !== null) {
      const row = await sql.prepare(`SELECT ${COLUMNS} ${PUBLISHED} AND week = ?`).bind(PUBLIC_STATUS, week).first();
      const view = weeklyView(row, present);
      return finish(view ? json(200, { items: [view] }) : json(404, { error: "内容暂不可用" }), request);
    }
    const rows = await sql.prepare(`SELECT ${COLUMNS} ${PUBLISHED} ORDER BY week DESC LIMIT ?`).bind(PUBLIC_STATUS, LIST_MAX).all();
    const items = rows.map((row) => weeklyView(row, present)).filter(Boolean).map(weeklyListItem);
    return finish(json(200, { items, total: items.length }), request);
  } catch (error) {
    // 0060（#1210）没应用时表不存在：当作还没有内容（周列表为空，单周 404），不回 503，#1211 可以单独合并。
    if (/no such table/i.test(String(error?.message || ""))) {
      return finish(week !== null ? json(404, { error: "内容暂不可用" }) : json(200, { items: [], total: 0 }), request);
    }
    console.error({ event: "public_weekly_failed", reason: String(error?.name || "Error") });
    return finish(json(503, { error: "每周精选暂不可用" }), request);
  }
}
