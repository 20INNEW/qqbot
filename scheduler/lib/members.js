// Group member identity refresh in this Worker (#334). Reads and writes group_membership in its D1 (DB) and asks QQ
// through the routing DO of its connector (ROUTER, POST /act get_group_member_info). Staging, or production with
// ALLOW_PRODUCTION=on (#849).
// The loop and SQL are src/accounts/membership.js, the same copy the bot uses.
// Logs and responses carry counts only: no QQ ids, group ids or emails.

import { cloudGroupSet } from "../../connector/lib/mode.js";
import { MEMBERSHIP_REFRESH, memberOfAny, refreshStaleMembers } from "../../src/accounts/membership.js";
import { sendAlert } from "./alert.js";
import { MEMBER_REFRESH, productionAllowed } from "./catalog.js";

const LOOKUP_TIMEOUT_MS = 10_000;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

/** PUBLIC_GROUPS: comma or space separated group ids, set as a secret in the Worker console. Bad items are dropped. */
export function publicGroups(value) {
  return [...cloudGroupSet(value)].map(Number);
}

/**
 * One group's answer through the routing DO. OK with this user is a member; REJECTED (NapCat answered with a
 * failure, e.g. not in the group) is not; anything else (NOT_CONNECTED, TIMEOUT, REFUSED) throws so the record stays.
 */
export function routerLookup(namespace, timeoutMs = LOOKUP_TIMEOUT_MS) {
  const router = namespace.get(namespace.idFromName("main"));
  return async (group, qqId) => {
    const response = await router.fetch(new Request("https://router/act", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "get_group_member_info", params: { group_id: group, user_id: qqId, no_cache: true }, timeoutMs }),
    }));
    let body;
    try { body = await response.json(); } catch { body = null; }
    if (body?.code === "OK") return Number(body?.data?.user_id) === qqId;
    if (body?.code === "REJECTED") return false;
    throw fail("lookup_failed");
  };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One run. Not configured is a skip, not an alert. Every lookup failing (Mac mini or NapCat down) is an alert. */
export async function runMemberRefresh(env, deps = {}) {
  if (env?.ENVIRONMENT !== "staging" && !productionAllowed(env)) return { ok: false, reason: "not_staging" };
  const groups = publicGroups(env.PUBLIC_GROUPS);
  const db = env.DB;
  const ns = env.ROUTER;
  if (!groups.length || typeof db?.prepare !== "function" || typeof ns?.get !== "function" || typeof ns?.idFromName !== "function") {
    console.log({ event: "task_skipped", task: MEMBER_REFRESH.id, reason: "not_configured" });
    return { ok: false, reason: "not_configured" };
  }
  const alert = deps.alert ?? ((reason) => sendAlert(env, MEMBER_REFRESH.id, reason, deps.fetch ?? fetch));
  const check = deps.lookup ?? routerLookup(ns);
  let result;
  try {
    result = await refreshStaleMembers({
      sql: db,
      isMember: (qqId) => memberOfAny(groups, qqId, check),
      now: deps.now ?? Date.now,
      maxAgeMs: MEMBERSHIP_REFRESH.staleAfterMs,
      limit: MEMBERSHIP_REFRESH.perRun,
      pause: deps.pause ?? (() => wait(MEMBERSHIP_REFRESH.pauseMs)),
    });
  } catch {
    await alert("d1_failed");
    console.error({ event: "member_refresh_failed", reason: "d1_failed" });
    return { ok: false, reason: "d1_failed" };
  }
  const { listed, checked, failed } = result;
  console.log({ event: "member_refresh", listed, checked, failed });
  if (failed > 0 && checked === 0) {
    await alert("lookup_failed");
    return { ok: false, reason: "lookup_failed", listed, checked, failed };
  }
  return { ok: true, listed, checked, failed };
}
