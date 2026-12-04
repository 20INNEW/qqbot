// Cron and manual trigger entry for member-refresh (#334, #1742).

import { MEMBER_REFRESH, productionAllowed } from "./catalog.js";
import { SCHEDULER_HEADER, parseTrigger, sameSecret } from "./contract.js";
import { runMemberRefresh } from "./members.js";

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json", "cache-control": "no-store" },
});

async function readJson(request) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > 1024) return undefined;
  const text = await request.text();
  if (text.length > 1024) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

async function authorized(request, env) {
  const header = request.headers.get(SCHEDULER_HEADER) || "";
  if (!header || header.includes(",")) return false;
  return sameSecret(header, env.SCHEDULER_KEY);
}

export async function handleFetch(request, env) {
  const staging = env?.ENVIRONMENT === "staging";
  if (!staging && !productionAllowed(env)) return json(404, { error: "not_found" });
  const url = new URL(request.url);
  if (request.method !== "POST" || url.pathname !== "/trigger") return json(404, { error: "not_found" });
  if (!env.SCHEDULER_KEY) return json(503, { error: "not_configured" });
  if (!(await authorized(request, env))) return json(401, { error: "unauthorized" });
  const body = await readJson(request);
  const parsed = parseTrigger(body);
  if (!parsed) return json(400, { error: "invalid_task" });
  return json(200, await runMemberRefresh(env));
}

/**
 * Cron entry for member-refresh. Production runs only with ALLOW_PRODUCTION=on (#849).
 */
export async function handleScheduled(event, env) {
  const staging = env?.ENVIRONMENT === "staging";
  if (!staging && !productionAllowed(env)) return { created: false, reason: "not_staging" };
  if (event?.cron === MEMBER_REFRESH.cron) return runMemberRefresh(env);
  return { created: false, reason: "no_task" };
}
