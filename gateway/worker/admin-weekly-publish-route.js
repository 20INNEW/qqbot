// 后台「每周精选」待发布列表（#1208）：#1210 生成的文稿状态是 pending，不会公开；管理员预览后点发布才把 weekly_picks.status 改成 published（进 /weekly 和 /api/public/weekly-picks），也可以撤回成 withdrawn。
// GET 列表；GET ?week= 一周的预览；POST { week, action: "publish" | "withdraw", generatedAt? }。只有 admin，且只在 staging（其他环境 404）。状态就是 #1210 的 0060 表里的三种，不另建表、不加迁移。
// 预览用公开接口同一个 weeklyPresenter + weeklyView + rescanView，所以看到的就是公开后的样子（含「群友N」兜底）；预览过不了脱敏就不能发布。
import { adminGate } from "./admin-auth.js";
import { json, readJson, sqlOf } from "./d1-batch.js";
import { weeklyPresenter } from "./weekly-picks-route.js";
import { PICKS_MIN, PUBLIC_STATUS, isWeekDay, rescanView, weeklyListItem, weeklyView } from "../lib/weekly-picks.js";

const LIST_MAX = 200;
const ACTIONS = new Set(["publish", "withdraw"]);

const SELECT = "SELECT week, status, picks, draft, generated_at FROM weekly_picks";

function describe(row, present) {
  // 和公开页一样：先 weeklyView（假名化 + 脱敏），再 rescanView（页面渲染前的第二道）。预览按“已发布”的样子渲染，状态本身不影响内容。
  const view = weeklyView({ ...row, status: PUBLIC_STATUS }, present);
  const preview = view ? rescanView(view) : undefined;
  return {
    week: row.week,
    state: row.status,
    generatedAt: row.generated_at,
    publishable: row.status !== PUBLIC_STATUS && Number(row.picks) >= PICKS_MIN && (preview?.items.length ?? 0) >= PICKS_MIN,
    ...(preview ? { summary: weeklyListItem(preview) } : {}),
    ...(preview ? { preview } : {}),
  };
}

export async function handleAdminWeeklyPublish(request, env) {
  if (env.ENVIRONMENT !== "staging") return json(404, { error: "not found" });
  const gate = await adminGate(request, env);
  if (gate instanceof Response) return gate;
  const sql = sqlOf(env);
  if (!sql) return json(503, { error: "每周精选暂不可用" });
  try {
    const present = await weeklyPresenter(sql);
    if (request.method === "POST") return await publishOrWithdraw(request, sql, present);
    const url = new URL(request.url);
    const week = url.searchParams.get("week");
    if ([...url.searchParams.keys()].some((key) => key !== "week") || url.searchParams.getAll("week").length > 1 || (week !== null && !isWeekDay(week))) return json(400, { error: "参数无效" });
    if (week !== null) {
      const row = await sql.prepare(`${SELECT} WHERE week = ?`).bind(week).first();
      return row ? json(200, { items: [describe(row, present)] }) : json(404, { error: "找不到这一周" });
    }
    const rows = await sql.prepare(`${SELECT} ORDER BY week DESC LIMIT ?`).bind(LIST_MAX).all();
    // 列表不带整份预览，进某一周再取；只给概要。
    const items = rows.map((row) => { const { preview, ...rest } = describe(row, present); return rest; });
    return json(200, { items, total: items.length });
  } catch (error) {
    const missing = /no such table/i.test(String(error?.message || ""));
    console.error({ event: "weekly_publish_failed", reason: String(error?.name || "Error") });
    return json(503, missing ? { error: "每周精选还没建表", code: "WEEKLY_PUBLISH_MISSING" } : { error: "每周精选暂不可用", code: "WEEKLY_PUBLISH_FAILED" });
  }
}

async function publishOrWithdraw(request, sql, present) {
  const body = await readJson(request, 1024);
  if (!body || typeof body !== "object" || !isWeekDay(body.week) || !ACTIONS.has(body.action)
    || (body.generatedAt !== undefined && typeof body.generatedAt !== "string")) return json(400, { error: "参数无效" });
  const row = await sql.prepare(`${SELECT} WHERE week = ?`).bind(body.week).first();
  if (!row) return json(404, { error: "找不到这一周" });
  if (body.action === "publish") {
    if (row.status === PUBLIC_STATUS) return json(409, { error: "这一周已经公开" });
    // 管理员看的是哪一版草稿，发布的就是那一版：期间被重新生成了就拒绝，让他重新预览。
    if (body.generatedAt !== undefined && body.generatedAt !== row.generated_at) return json(409, { error: "草稿刚刚更新过，请重新预览后再发布" });
    if (Number(row.picks) < PICKS_MIN) return json(422, { error: "条数不够，不能发布" });
    const described = describe(row, present);
    if (!described.preview) return json(422, { error: "预览没通过脱敏，不能发布" });
    // 预览里能公开的条数也要够：候选链接不是公开问答路径、或条目被脱敏丢掉后，预览可以是 0 条的空周，不能发布。
    if (described.preview.items.length < PICKS_MIN) return json(422, { error: "预览里可公开的条数不够，不能发布" });
    // generated_at 一起比：读到写之间草稿被重新生成，这条 UPDATE 就不命中。
    const result = await sql.prepare("UPDATE weekly_picks SET status = 'published' WHERE week = ? AND status != 'published' AND generated_at = ?").bind(row.week, row.generated_at).run();
    if (result?.meta?.changes === 0) return json(409, { error: "草稿刚刚更新过，请重新预览后再发布" });
    console.log({ event: "weekly_publish", action: "publish", week: row.week });
  } else {
    if (row.status !== PUBLIC_STATUS) return json(409, { error: "这一周现在没有公开，不用撤回" });
    await sql.prepare("UPDATE weekly_picks SET status = 'withdrawn' WHERE week = ? AND status = 'published'").bind(row.week).run();
    console.log({ event: "weekly_publish", action: "withdraw", week: row.week });
  }
  const fresh = await sql.prepare(`${SELECT} WHERE week = ?`).bind(row.week).first();
  return json(200, { items: [describe(fresh, present)] });
}
