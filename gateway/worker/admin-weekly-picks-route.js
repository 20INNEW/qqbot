// #1207: the weekly picks draft, staging only. GET lists weeks or reads one; POST generates one (default: last week).
// Anything but staging answers 404 and writes nothing. Reads public_qa, weekly_picks and the nickname tables (pseudonyms, member_nicks, projection_meta), never group messages.
import { adminGate } from "./admin-auth.js";
import { json, sqlOf } from "./d1-batch.js";
import { presentPublicText } from "../../src/dashboard/nicknames.js";
import { nicknameMaps } from "./public-projection-route.js";
import { generateWeekly, listWeekly, previousWeek, readWeekly, spacedNicks, validWeek } from "../../src/weekly-picks/draft.js";

/**
 * The public pages' nickname pass over the same tables (pseudonyms, member_nicks), read fresh: a nickname written in a
 * question or an answer becomes 群友 X, as it does on a public Q&A page. If the tables cannot be read, no draft is made.
 */
async function nicknamePresenter(sql) {
  const [rows, admin] = await Promise.all([
    sql.prepare("SELECT ('群友' || seq) AS label, nick FROM dashboard_pseudonyms ORDER BY seq").all(),
    sql.prepare("SELECT value FROM kv_state WHERE namespace = 'projection' AND key = 'admin_label'").first(),
  ]);
  const maps = nicknameMaps(rows, admin?.value, rows);
  return spacedNicks((text) => presentPublicText(text, maps, false), maps.toDisplay.map(([nick]) => nick));
}

export async function handleAdminWeeklyPicks(request, env, now = Date.now) {
  if (env.ENVIRONMENT !== "staging") return json(404, { error: "not found" });
  const gate = await adminGate(request, env);
  if (gate instanceof Response) return gate;
  const sql = sqlOf(env);
  const week = new URL(request.url).searchParams.get("week");
  if (week !== null && !validWeek(week)) return json(400, { error: "week 要是周一的日期（YYYY-MM-DD）" });
  try {
    if (!sql) throw new Error("no database");
    if (request.method === "POST") {
      const result = await generateWeekly(sql, week ?? previousWeek(now()), now(), await nicknamePresenter(sql));
      if (result.kept) return json(409, { error: "这一周已发布，不会被重新生成覆盖；先撤回再重跑", code: "WEEK_PUBLISHED" });
      return json(200, { status: result.status, enough: result.enough, eligible: result.eligible, draft: result.draft });
    }
    if (week === null) return json(200, { items: await listWeekly(sql) });
    const found = await readWeekly(sql, week);
    return found ? json(200, found) : json(404, { error: "这一周还没有文稿" });
  } catch (error) {
    console.error({ event: "weekly_picks_failed", reason: String(error?.name || "Error") });
    return json(503, { error: "每周精选暂不可用", code: "WEEKLY_PICKS_FAILED" });
  }
}

/** The scheduled handler's part: staging only, last week's draft when missing. Logs the outcome, never content. */
export async function scheduledWeeklyPicks(env, now = Date.now) {
  if (env.ENVIRONMENT !== "staging") return;
  try {
    const sql = sqlOf(env);
    if (!sql) return;
    const { generateIfMissing } = await import("../../src/weekly-picks/draft.js");
    const outcome = await generateIfMissing(sql, now(), await nicknamePresenter(sql));
    if (outcome !== "exists") console.log({ event: "weekly_picks", outcome });
  } catch (error) {
    console.error({ event: "weekly_picks_failed", reason: String(error?.name || "Error") });
  }
}
