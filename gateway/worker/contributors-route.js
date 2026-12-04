// The contributor page and the workspace's attribution and level settings (#858). Same requests and answers as the
// origin (src/dashboard/server.ts, src/accounts/workspace-routes.ts, src/contributors/level-routes.ts), with the
// origin's own setting and level functions on the D1 account tables. Two things the origin reads from its own disk
// come from elsewhere: a member's pseudonym from the group Worker (GROUP_JOBS, which holds the pseudonym secret), and
// the score and breakdown from contributor_scores, which the origin's copy pass writes.
// Off with the accounts: without ACCOUNTS_AT_EDGE the settings are 404, as the origin answers with accounts off.
import { csrfOk, json, readJson, sqlOf } from "./d1-batch.js";
import { sessionViewer } from "./accounts.js";
import { handleContributorPage } from "./public-projection-route.js";
import { readAttribution, saveAttribution } from "../../src/accounts/attribution.js";
import { levelHiddenStatement, markRankSeen, readLevelDisplay, setLevelHidden } from "../../src/accounts/level-display.js";
import { validThresholds } from "../../src/contributors/levels.js";
import { myLevel } from "../../src/contributors/my-level.js";

const UNAVAILABLE = { error: "工作台暂时不可用" };
const LABEL = /^群友[1-9][0-9]*$/;
// The same statement as the origin's labelStatement (src/contributors/edge-copy.ts).
const UPSERT_LABEL = `INSERT INTO contributor_profiles(account_id, qq_id, label, updated_at) VALUES (?,?,?,?)
  ON CONFLICT(account_id) DO UPDATE SET qq_id=excluded.qq_id, label=excluded.label, updated_at=excluded.updated_at`;
const MY_LEVEL = `SELECT rank, months, score, answer, useful, correction, interview FROM contributor_stats WHERE label = ? AND rank > 0`;
const THRESHOLDS_SQL = `SELECT value FROM kv_state WHERE namespace = 'contributors' AND key = 'thresholds'`;

/**
 * The pseudonym this QQ id already has, or null when it has none (the origin's existingPseudonym). Throws when the
 * group Worker cannot say: the caller decides whether that may wait for the copy pass or must fail.
 */
async function labelOf(env, qqId) {
  if (typeof env.GROUP_JOBS?.fetch !== "function") throw new Error("unbound");
  const res = await env.GROUP_JOBS.fetch(new Request("https://group-jobs/contributors/label", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ qqId }),
  }));
  const body = res.ok ? await res.json().catch(() => undefined) : undefined;
  if (body?.label === null) return null;
  if (typeof body?.label === "string" && LABEL.test(body.label)) return body.label;
  throw new Error(res.ok ? "answer" : `status ${res.status}`);
}

/** The origin's labelStatement: the label of the account's live binding, or undefined when there is none to record. */
async function labelStatement(sql, env, userId) {
  const binding = await sql.prepare("SELECT qq_id FROM qq_bindings WHERE user_id=? AND status='bound'").bind(userId).first();
  const label = binding ? await labelOf(env, binding.qq_id) : null;
  return label ? sql.prepare(UPSERT_LABEL).bind(userId, binding.qq_id, label, new Date().toISOString()) : undefined;
}

/** The copied snapshot member of this label, in the shape myLevel reads, and the thresholds; undefined when not copied. */
async function copiedMember(sql, label) {
  const [row, thresholdsRow] = await Promise.all([
    sql.prepare(MY_LEVEL).bind(label).first(),
    sql.prepare(THRESHOLDS_SQL).first(),
  ]);
  if (!row || !thresholdsRow) return undefined;
  let thresholds;
  try { thresholds = JSON.parse(thresholdsRow.value); } catch { return undefined; }
  if (!validThresholds(thresholds)) return undefined;
  return {
    member: { rank: row.rank, months: row.months, score: row.score, breakdown: { answer: row.answer, useful: row.useful, correction: row.correction, interview: row.interview } },
    thresholds,
  };
}

async function attribution(request, env, sql, viewer, isPost) {
  const store = { sql };
  const canEnable = viewer.tier === "member";
  if (!isPost) return json(200, { canEnable, attribution: await readAttribution(store, viewer.userId) });
  const body = await readJson(request).catch(() => undefined);
  // Turning it off never needs a binding: someone who left the group must still be able to hide their name.
  if (body?.enabled === true && !canEnable) return json(403, { error: "绑定 QQ 的群友才能开启署名" });
  const r = await saveAttribution(store, viewer.userId, body);
  // Written after the setting, as on the origin. A failure only delays the name until the origin's next copy pass.
  if (r.status === 200 && body.enabled === true) {
    try { const label = await labelStatement(sql, env, viewer.userId); if (label) await label.run(); }
    catch (error) { console.error({ event: "contributor_label_failed", reason: String(error?.message || error?.name || "Error") }); }
  }
  return json(r.status, r.body);
}

async function level(request, env, sql, viewer, isPost) {
  const store = { sql };
  if (isPost) {
    const body = await readJson(request).catch(() => undefined);
    if (!body || typeof body !== "object" || typeof body.hidden !== "boolean" || Object.keys(body).length !== 1) return json(400, { error: "参数无效" });
    // The pseudonym and hidden=1 in one batch, so no response in between shows the level. Without the group Worker
    // nothing is written: a hide that the public routes cannot apply must not report success.
    const label = body.hidden ? await labelStatement(sql, env, viewer.userId) : undefined;
    if (label) await sql.batch([label, levelHiddenStatement(store, viewer.userId, true)]);
    else await setLevelHidden(store, viewer.userId, body.hidden);
    return json(200, { ok: true, hidden: body.hidden });
  }
  const display = await readLevelDisplay(store, viewer.userId);
  const who = viewer.tier === "member" && viewer.qqId ? await labelOf(env, viewer.qqId) : null;
  const copied = who ? await copiedMember(sql, who) : undefined;
  const mine = myLevel(copied?.member, copied?.thresholds ?? []);
  let levelUp = null;
  if (mine && mine.rank > display.seenRank) {
    levelUp = { rank: mine.rank, name: mine.name };
    await markRankSeen(store, viewer.userId, mine.rank);
  }
  return json(200, { hidden: display.hidden, level: mine, levelUp });
}

export async function handleContributors(request, env, deps = {}) {
  const path = new URL(request.url).pathname;
  if (path === "/api/public/contributors") return handleContributorPage(request, env);
  const isPost = request.method === "POST";
  if (!isPost && request.method !== "GET") return json(405, { error: "method not allowed" });
  if (isPost && !csrfOk(request)) return json(403, { error: "请求来源不合法" });
  const sql = sqlOf(env);
  const viewer = sql && await sessionViewer(request, env, deps);
  if (!viewer) return json(503, UNAVAILABLE);
  if (viewer.tier === "visitor" || !viewer.userId) return json(401, { error: "请先登录" });
  try {
    return path === "/api/workspace/attribution" ? await attribution(request, env, sql, viewer, isPost) : await level(request, env, sql, viewer, isPost);
  } catch (error) {
    console.error({ event: "contributor_settings_failed", reason: String(error?.name || "Error") });
    return json(503, UNAVAILABLE);
  }
}
