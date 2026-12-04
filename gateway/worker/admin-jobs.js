// The admin's run-now buttons (#851): entry distill, picks and knowledge extraction. When on (adminJobsOn) the
// group Worker runs its own content job once, through the GROUP_JOBS service binding. No model call here, and no
// second copy of the jobs: The caller has passed adminGate.
import { json } from "./http.js";

const UNBOUND = { error: "群 Worker 没有绑定", code: "EDGE_JOBS_UNBOUND" };
const FAILED = { error: "群 Worker 没有回答", code: "EDGE_JOBS_FAILED" };
const CODE = /^[a-z_]{1,40}$/;
const KEY = /^[A-Za-z]{1,20}$/;

/** Status codes and counts only. The jobs return nothing else, and model text must never reach the browser. */
export function jobAnswer(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.status !== "string" || !CODE.test(body.status)) return undefined;
  const out = { status: body.status };
  if (typeof body.reason === "string" && CODE.test(body.reason)) out.reason = body.reason;
  for (const [key, value] of Object.entries(body)) {
    if (key === "status" || key === "reason" || !KEY.test(key)) continue;
    if ((typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean") out[key] = value;
  }
  return out;
}

/**
 * Enabled by default everywhere (#1742); set ADMIN_JOBS_AT_EDGE === "0" to opt out.
 * Do not write ADMIN_JOBS_AT_EDGE into wrangler.jsonc (keep_vars).
 */
export function adminJobsOn(env) {
  return env?.ADMIN_JOBS_AT_EDGE !== "0";
}

const DISABLED = { error: "后台任务已暂停", code: "EDGE_JOBS_DISABLED" };

/**
 * No timeout: the group Worker's own run budget and lease bound the wait.
 */
export async function runAdminJob(request, env, job, offBody = DISABLED) {
  if (request.method !== "POST") return json(405, { error: "method not allowed" });
  if (!adminJobsOn(env)) return json(503, offBody);
  if (typeof env.GROUP_JOBS?.fetch !== "function") return json(503, UNBOUND);
  let answer;
  try {
    const res = await env.GROUP_JOBS.fetch(new Request("https://group-jobs/content/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ job }),
    }));
    answer = res.ok ? jobAnswer(await res.json().catch(() => undefined)) : undefined;
  } catch (error) {
    console.error({ event: "admin_job_failed", job, reason: String(error?.name || "Error") });
    return json(502, FAILED);
  }
  if (!answer) {
    console.error({ event: "admin_job_failed", job, reason: "answer" });
    return json(502, FAILED);
  }
  console.log({ event: "admin_job", job, status: answer.status });
  return json(200, answer);
}
