/**
 * The Worker consumer of the blog deployment Queue (#870), replacing the origin's HTTP pull (#323). One message is
 * one `deployment.promoted` (content-webhook/lib/contract.js). Each delivery runs at most one check of the bot's
 * visibility window (eventStep: up to six checks, at least four) and then acks, or retries the message with the
 * window's delay. The event row in D1 (0037) is the bot's events.sqlite row: the deployment id is the idempotency
 * key, so a redelivered or repeated deployment is acked without a second check.
 */
import type { SqlDb } from "../db/sql.js";
import { syncBlogToCorpus } from "../dream/blog-sync.js";
import { decodeQueueMessage } from "../../content-webhook/lib/contract.js";
import { MAX_ATTEMPTS, eventStep } from "../content-announcement-core.js";
import type { CloudAnnouncer } from "./content-announce.js";

/** The part of a Cloudflare Queues message used here. */
export interface QueueMessageLike {
  body: unknown;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

type Log = (event: string, data: Record<string, unknown>) => void;
type EventRow = { id: string; deployment: string; status: string; attempts: number; next_at: number };

const EVENTS = {
  receive: "INSERT OR IGNORE INTO content_announcement_events (id, deployment, event, status, attempts, next_at, received_at, updated_at, reason) VALUES (?, ?, ?, 'received', 0, ?, ?, ?, 'received')",
  find: "SELECT id, deployment, status, attempts, next_at FROM content_announcement_events WHERE id = ? OR deployment = ? ORDER BY received_at LIMIT 1",
  // Persist the attempt BEFORE any business action, as the bot does: a crash consumes an attempt, not an endless retry.
  start: "UPDATE content_announcement_events SET status = 'processing', attempts = ?, updated_at = ?, reason = 'processing' WHERE id = ? AND attempts = ?",
  settle: "UPDATE content_announcement_events SET status = ?, next_at = ?, updated_at = ?, reason = ?, sent = sent + ?, held = ? WHERE id = ?",
} as const;

/** Retry a message we could not even look at (D1 down): soon, without spending an attempt. */
const SOON = 15;

export interface ContentQueueDeps {
  sql: SqlDb;
  /** Undefined when DB, ROUTER or the announcement group is missing: every check fails and is retried like the bot's disabled state. */
  announcer?: CloudAnnouncer;
  now?: () => number;
  log?: Log;
}

/** Messages one by one, in batch order (the consumer is configured with batch size 1 and concurrency 1). */
export async function consumeContentQueue(messages: readonly QueueMessageLike[], deps: ContentQueueDeps): Promise<void> {
  for (const message of messages) {
    let decision: { ack: true } | { ack: false; delaySeconds: number };
    try { decision = await settle(message.body, deps); }
    catch (error) {
      (deps.log ?? (() => {}))("content_announce_queue_failed", { error: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
      decision = { ack: false, delaySeconds: SOON };
    }
    if (decision.ack) message.ack();
    else message.retry({ delaySeconds: decision.delaySeconds });
  }
}

async function settle(body: unknown, deps: ContentQueueDeps): Promise<{ ack: true } | { ack: false; delaySeconds: number }> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  // decodeQueueMessage rejects anything that is not a string; its declaration only says string.
  const event = decodeQueueMessage(body as string);
  if (!event) {
    // Only v1 text messages exist; anything else would sit in the queue forever. Nothing is stored.
    log("content_announce_queue_rejected", {});
    return { ack: true };
  }
  const at = now();
  await deps.sql.prepare(EVENTS.receive).bind(event.id, event.deployment, JSON.stringify(event), at, at, at).run();
  const row = await deps.sql.prepare(EVENTS.find).bind(event.id, event.deployment).first<EventRow>();
  if (!row) return { ack: false, delaySeconds: SOON };
  if (row.status === "done" || row.status === "error") return { ack: true };
  if (row.next_at > at) return { ack: false, delaySeconds: Math.min(43_200, Math.max(1, Math.ceil((row.next_at - at) / 1000))) };
  if (row.attempts >= MAX_ATTEMPTS) {
    await deps.sql.prepare(EVENTS.settle).bind("error", 0, at, "attempts_exhausted_after_interruption", 0, 0, row.id).run();
    log("content_announce_event", { status: "error", attempt: row.attempts, reason: "attempts_exhausted_after_interruption" });
    return { ack: true };
  }
  const attempt = row.attempts + 1;
  if ((await deps.sql.prepare(EVENTS.start).bind(attempt, at, row.id, row.attempts).run()).changes !== 1) return { ack: false, delaySeconds: SOON };
  let result: { sent?: number; pending?: number; held?: number } | undefined;
  let error: string | undefined;
  try {
    if (!deps.announcer) throw new Error("content announcement target unset");
    result = await deps.announcer.run("check", () => true, { requireBaseline: true, drain: true });
    // #1718: keep D1 group_corpus in step whenever a blog/notes deployment webhook arrives.
    await syncBlogToCorpus(deps.sql, { now }).catch(err => log("blog_corpus_sync_failed", { reason: err instanceof Error ? err.name : "Error" }));
  } catch (e) {
    result = undefined;
    error = e instanceof Error ? e.message.slice(0, 120) : "unknown";
  }
  const step = eventStep(attempt, result);
  const done = now();
  await deps.sql.prepare(EVENTS.settle).bind(step.status, step.status === "retry" ? done + step.delayMs : 0, done, step.reason, result?.sent ?? 0, result?.held ?? 0, row.id).run();
  log("content_announce_event", { status: step.status, attempt, reason: step.reason, sent: result?.sent ?? 0, pending: result?.pending ?? 0, held: result?.held ?? 0, ...(error ? { error } : {}) });
  return step.status === "retry" ? { ack: false, delaySeconds: Math.ceil(step.delayMs / 1000) } : { ack: true };
}
