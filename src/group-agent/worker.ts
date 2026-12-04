/**
 * Staging worker for the per-group agent loop (#334). Not deployed by this change.
 * The class does not read Durable Object storage. Session rows go through GroupSessionStore.
 * The Cron Triggers run the cloud review job (#334 step 2, every minute, off unless CLOUD_REVIEW is set) and the
 * content jobs (#334 step 3, knowledge and entries every three hours, off unless CLOUD_CONTENT names them).
 * POST /reports/step runs one report step for the staging report Workflow (#334 第 6 项, off unless CLOUD_REPORTS is set).
 * POST /content/run runs one content job now for the admin's run-now buttons (#851, through the dashboard's GROUP_JOBS binding).
 * POST /contributors/label reads a member's existing pseudonym for the workspace settings (#858, same binding).
 * GET /models/available says which catalog models this Worker can call, for the admin model page (#988, same binding).
 * queue() consumes the blog deployment Queue and announces new and updated posts (#870, content-queue.ts).
 * POST /release/announce sends one release note to RELEASE_ANNOUNCE_GROUP for the bot (#869, same binding, release-announce.ts).
 * The hourly cron rolls cloud groups' R2 segments into session_daily_stats_by_group (#887, #1275, daily-stats-job.ts, off unless CLOUD_DAILY_STATS=on).
 * The daily SEAL_CRON also copies finished days from R2 into D1 group_messages (#1154, messages-backfill.ts).
 * Another hourly cron extracts member profiles (#1157, profile-job.ts, off unless MEMBER_PROFILES=on).
 */
import { GroupAgent } from "./object.js";
import { runReviewJob } from "./review-job.js";
import { CONTENT_CRONS, handleContentRun, runContentJob, type ContentJobEnv } from "./content-jobs.js";
import { handleReportStep, type ReportStepEnv } from "./report-steps.js";
import { handleKnowledgeGap, KNOWLEDGE_GAP_READ_PATH, KNOWLEDGE_GAP_RECURRENCE_PATH, KNOWLEDGE_GAP_RUN_PATH } from "./knowledge-gap-job.js";
import { WORKSPACE_CRON, runWorkspaceJob } from "./workspace-job.js";
import { CONTRIBUTOR_LABEL_PATH, handleContributorLabel, type ContributorLabelEnv } from "./contributor-label.js";
import { CONTRIBUTOR_STATS_CRON, runContributorStatsJob, type ContributorStatsJobEnv } from "./contributor-stats-job.js";
import { MODEL_AVAILABILITY_PATH, handleModelAvailability, type ModelAvailabilityEnv } from "./model-availability.js";
import { SEAL_CRON, sealCloudDays, type SealEnv } from "./seal-days.js";
import { DAILY_STATS_CRON, runDailyStatsJob } from "./daily-stats-job.js";
import { backfillGroupMessages, type BackfillEnv } from "./messages-backfill.js";
import { PROFILE_CRON, runProfileJob } from "./profile-job.js";
import { DREAM_CRON, DREAM_RUN_PATH, handleDreamRun, runDreamJob, type DreamJobEnv } from "./dream-job.js";
import { runConversationClaimsPurge, type ConversationClaimsPurgeEnv } from "./session-store.js";
import { CloudAnnouncer, announceTarget, type ContentAnnounceEnv } from "./content-announce.js";
import { consumeContentQueue, type QueueMessageLike } from "./content-queue.js";
import { routerGroupSend } from "./report-steps.js";
import { handleReleaseAnnounce, type ReleaseAnnounceEnv } from "./release-announce.js";
import { checkDeliveryFailureRate, checkMentionSilence } from "./watch.js";
import { RELEASE_ANNOUNCE_JOB_PATH } from "../release-announcement-protocol.js";
import { d1Sql } from "../db/sql.js";
import { flushTraces } from "../observability/exporter.js";

export { GroupAgent };

interface Namespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

export interface Env extends ReportStepEnv, ContentJobEnv, ContributorLabelEnv, ContributorStatsJobEnv, ContentAnnounceEnv, ModelAvailabilityEnv, DreamJobEnv, Pick<ReleaseAnnounceEnv, "RELEASE_ANNOUNCE_GROUP"> {
  GROUP_AGENT: Namespace;
}

const log = (event: string, data: Record<string, unknown>) => console.log(JSON.stringify({ event, ...data }));

interface Ctx { waitUntil(promise: Promise<unknown>): void }

/** Model calls made while answering keep sending their traces after the response. */
const withTraces = (ctx: Ctx | undefined, response: Promise<Response>) => response.finally(() => { ctx?.waitUntil(flushTraces()); });

export default {
  async fetch(request: Request, env: Env, ctx?: Ctx): Promise<Response> {
    return withTraces(ctx, route(request, env));
  },
  /**
   * #334: each cron has its own job. "* * * * *" is the cloud review (review-job.ts, needs CLOUD_REVIEW); the others are
   * in CONTENT_CRONS (content-jobs.ts, need CLOUD_CONTENT). A minute that matches two crons runs each once.
   * Each job's model-call traces are sent before its waitUntil settles (flushTraces).
   */
  async scheduled(controller: { cron?: string }, env: Env, ctx: Ctx): Promise<void> {
    return scheduled(controller, env, { waitUntil: promise => ctx.waitUntil(promise.finally(() => flushTraces())) });
  },
  queue,
};

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  // #334 第 6 项: the report Workflow's steps, through its service binding only (report-steps.ts).
  if (url.pathname === "/reports/step") return handleReportStep(request, env);
  // #1201: the weekly knowledge-gap leaderboard (build and read-only output), through the same binding only.
  if (url.pathname === KNOWLEDGE_GAP_RUN_PATH || url.pathname === KNOWLEDGE_GAP_READ_PATH || url.pathname === KNOWLEDGE_GAP_RECURRENCE_PATH) return handleKnowledgeGap(request, env);
  // #851: the admin's run-now buttons, through the dashboard Worker's GROUP_JOBS service binding only.
  if (url.pathname === "/content/run") return handleContentRun(request, env);
  // #858: a member's own pseudonym for the dashboard's workspace settings, through the same binding only.
  if (url.pathname === CONTRIBUTOR_LABEL_PATH) return handleContributorLabel(request, env);
  // #869: one release note the production bot handed to the site Worker, through the same binding only.
  if (url.pathname === RELEASE_ANNOUNCE_JOB_PATH) return handleReleaseAnnounce(request, env as unknown as ReleaseAnnounceEnv);
  // #988: which models this Worker can call, for the admin page (names and booleans only), through the same binding only.
  if (url.pathname === MODEL_AVAILABILITY_PATH) return handleModelAvailability(request, env);
  // #1718: manual persona dreaming trigger and one-step rollback, through internal service binding only.
  if (url.pathname === DREAM_RUN_PATH) return handleDreamRun(request, env);
  const match = /^\/groups\/([1-9][0-9]{0,18})\/(turn|raw)$/.exec(url.pathname);
  if (!match || request.method !== "POST") return new Response(null, { status: 404 });
  const body = await request.text();
  let parsed: { groupId?: unknown };
  try { parsed = JSON.parse(body); } catch { return new Response(null, { status: 400 }); }
  if (String(parsed.groupId ?? "") !== match[1]) return new Response(null, { status: 400 });
  const stub = env.GROUP_AGENT.get(env.GROUP_AGENT.idFromName(match[1]));
  return stub.fetch(new Request(`https://group-agent/${match[2]}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  }));
}

async function scheduled(controller: { cron?: string }, env: Env, ctx: Ctx): Promise<void> {
  // #334 第 7 项: WORKSPACE_CRON is the members' "我的问答" objects (workspace-job.ts, needs CLOUD_CONTENT=workspace).
  if (controller?.cron === WORKSPACE_CRON) return ctx.waitUntil(runWorkspaceJob(env));
  // #922: SEAL_CRON joins each cloud group's finished days into history day objects (seal-days.ts).
  // #1154: after the seal, the newly finished days are copied from R2 into D1 group_messages (messages-backfill.ts).
  // #1769: bounded indexed cleanup of expired conversation_claims (session-store.ts, LIMIT 500).
  // Note: group_agent_traces and group_agent_turns are retained permanently on VPS for evals (no automatic purge).
  if (controller?.cron === SEAL_CRON) {
    const sealThenCopy = sealCloudDays(env as unknown as SealEnv).catch(() => undefined).then(() => backfillGroupMessages(env as unknown as BackfillEnv));
    return ctx.waitUntil(Promise.all([
      sealThenCopy,
      runConversationClaimsPurge(env as unknown as ConversationClaimsPurgeEnv),
    ]).then(() => undefined));
  }
  // #887/#1275: DAILY_STATS_CRON rolls cloud-groups/ into session_daily_stats_by_group (daily-stats-job.ts). Off unless CLOUD_DAILY_STATS=on.
  if (controller?.cron === DAILY_STATS_CRON) return ctx.waitUntil(runDailyStatsJob(env));
  // #1157: PROFILE_CRON extracts member profiles from the askers' own QA (profile-job.ts). Off unless MEMBER_PROFILES=on.
  if (controller?.cron === PROFILE_CRON) return ctx.waitUntil(runProfileJob(env));
  // #1718: DREAM_CRON (03:35 Beijing Time) runs nightly/weekly xhigh persona dreaming. Off unless PERSONA_DREAM=on.
  if (controller?.cron === DREAM_CRON) return ctx.waitUntil(runDreamJob(env));
  // #1775: CONTRIBUTOR_STATS_CRON recomputes contributor_stats & kv_state thresholds every 6 hours from D1.
  if (controller?.cron === CONTRIBUTOR_STATS_CRON) return ctx.waitUntil(runContributorStatsJob(env));
  const job = controller?.cron ? CONTENT_CRONS[controller.cron] : undefined;
  if (job) return ctx.waitUntil(runContentJob(job, env));
  // "* * * * *" is the review job, and the only every-minute trigger. #1019 checks open @ mentions here.
  ctx.waitUntil(runReviewJob(env));
  ctx.waitUntil(checkMentionSilence(env, { log }).catch(() => log("group_alert_check_failed", { reason: "check" })));
  // #1463: answers generated but not confirmed sent.
  ctx.waitUntil(checkDeliveryFailureRate(env, { log }).catch(() => log("group_alert_check_failed", { reason: "delivery" })));
}

/**
 * #870: the blog deployment Queue (qqbot-content-webhook-staging, staging only). Without DB the messages are
 * retried, so nothing is lost; without ROUTER or the announcement group every check fails like the bot's disabled state.
 */
async function queue(batch: { messages: readonly QueueMessageLike[] }, env: Env): Promise<void> {
  if (!env.DB) {
    log("content_announce_queue_failed", { error: "db unbound" });
    for (const message of batch.messages) message.retry({ delaySeconds: 600 });
    return;
  }
  const sql = d1Sql(env.DB);
  const target = announceTarget(env);
  if (target === undefined) log("content_announce_target_unset", {});
  const announcer = env.ROUTER && target !== undefined ? new CloudAnnouncer({ sql, target, send: routerGroupSend(env.ROUTER), log }) : undefined;
  await consumeContentQueue(batch.messages, { sql, announcer, log });
}
