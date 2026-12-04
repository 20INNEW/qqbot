/**
 * #869: release notes for a cloud group, sent by the group Worker. The production bot reads the committed manifest
 * at boot, as before, and hands each note to the site Worker's /api/internal/release-announcement, which forwards it
 * here through the GROUP_JOBS service binding. This Worker never holds a manifest: it checks the note with the bot's
 * own rules, keeps the D1 ledger (release_ledger, 0007) and sends through the routing object's /act.
 * Same semantics as the bot's local ledger: the `sending` intent is written before the send, only an ACK with a
 * message id is `sent`, an uncertain result stays `sending` and is never retried, one row per id and group.
 * A definite non-send (REJECTED, NOT_CONNECTED, REFUSED) becomes `failed`, which the next request may take again.
 */
import { createHash } from "node:crypto";
import type { SqlDb } from "../db/sql.js";
import { d1Sql, type D1Like } from "../db/sql.js";
import type { ActResult } from "../dashboard/cloud-reports.js";
import { RELEASE_PREFIX, validateRelease } from "../release-note.js";
import { readRelease, releaseKey } from "../conversation/release-ledger.js";
import { RELEASE_ANNOUNCE_BODY_MAX, type ReleaseAnswer } from "../release-announcement-protocol.js";
import { actOutcome } from "./content-announce.js";
import type { RouterNamespace } from "./deliver.js";
import { groupList } from "./ingest.js";
import { routerGroupSend } from "./report-steps.js";

export interface ReleaseAnnounceEnv {
  /** Comma-separated cloud groups, the same value as the connector's CLOUD_GROUPS. */
  CLOUD_GROUPS?: string;
  /** The one group that gets release notes (the bot's config.groups[0]). Plain text in the dashboard; must be on CLOUD_GROUPS. */
  RELEASE_ANNOUNCE_GROUP?: string;
  DB?: D1Like;
  ROUTER?: RouterNamespace;
}

/** RELEASE_ANNOUNCE_GROUP when it is a cloud group. No fallback: unset means every request is refused. */
export function releaseTarget(env: ReleaseAnnounceEnv): number | undefined {
  const raw = (env.RELEASE_ANNOUNCE_GROUP ?? "").trim();
  if (!/^[1-9][0-9]{0,18}$/.test(raw)) return undefined;
  const group = Number(raw);
  return Number.isSafeInteger(group) && groupList(env.CLOUD_GROUPS).includes(group) ? group : undefined;
}

export interface ReleaseRequest { releaseId: string; text: string; commit: string; groupId: number }

/** Exactly the four fields the bot sends. The note itself is checked later, with the bot's validateRelease. */
export function parseReleaseRequest(body: unknown): ReleaseRequest | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const b = body as Record<string, unknown>;
  const keys = Object.keys(b);
  if (keys.length !== 4 || !["releaseId", "text", "commit", "groupId"].every(k => keys.includes(k))) return undefined;
  if (typeof b.releaseId !== "string" || typeof b.text !== "string" || typeof b.commit !== "string" || !/^[0-9a-f]{40}$/.test(b.commit)) return undefined;
  if (typeof b.groupId !== "number" || !Number.isSafeInteger(b.groupId) || b.groupId <= 0) return undefined;
  return { releaseId: b.releaseId, text: b.text, commit: b.commit, groupId: b.groupId };
}

type Log = (event: string, data: Record<string, unknown>) => void;
const defaultLog: Log = (event, data) => console.log(JSON.stringify({ event, ...data }));

export interface ReleaseDeps {
  sql: SqlDb;
  target?: number;
  send: (group: number, text: string) => Promise<ActResult>;
  now?: () => number;
  log?: Log;
}

const COLUMNS = "key, release_id, group_id, status, text_hash, commit_sha, attempted_at, message_id, sent_at, body";
const LEDGER = {
  claim: `INSERT INTO release_ledger (${COLUMNS}) VALUES (?, ?, ?, 'sending', ?, ?, ?, NULL, NULL, ?) ON CONFLICT DO NOTHING`,
  reclaim: "UPDATE release_ledger SET status = 'sending', commit_sha = ?, attempted_at = ?, body = ? WHERE key = ? AND status = 'failed' AND text_hash = ? AND attempted_at = ?",
  sent: "UPDATE release_ledger SET status = 'sent', message_id = ?, sent_at = ?, body = ? WHERE key = ? AND status = 'sending' AND attempted_at = ?",
  failed: "UPDATE release_ledger SET status = 'failed', body = ? WHERE key = ? AND status = 'sending' AND attempted_at = ?",
} as const;

/**
 * One note for one group. Nothing is written for a refused request; a held row is never touched. The claim (insert,
 * or failed → sending) is conditional, so of two concurrent requests only one sends; the other sees `held`.
 */
export async function announceRelease(request: ReleaseRequest, deps: ReleaseDeps): Promise<ReleaseAnswer> {
  const log = deps.log ?? defaultLog;
  const answer = (value: ReleaseAnswer): ReleaseAnswer => {
    // Status codes only: no group id, release text or message id in Workers Logs.
    log("release_announce", { ...value });
    return value;
  };
  const note = validateRelease({ id: request.releaseId, text: request.text });
  if (!note) return answer({ status: "refused", reason: "invalid_release" });
  if (deps.target === undefined) return answer({ status: "refused", reason: "target_unset" });
  if (request.groupId !== deps.target) return answer({ status: "refused", reason: "target_mismatch" });
  const group = deps.target;
  const key = releaseKey(note.id, group);
  const textHash = createHash("sha256").update(note.text).digest("hex");
  const now = deps.now ?? Date.now;
  const attemptedAt = new Date(now()).toISOString();
  const identity = { version: 1, releaseId: note.id, groupId: group, commit: request.commit, textHash, via: "cloud" };
  const intent = { ...identity, status: "sending", attemptedAt };

  const row = await readRelease(deps.sql, note.id, group);
  if (row && row.text_hash !== textHash) return answer({ status: "held", reason: "id_changed" });
  if (row?.status === "sent") return answer({ status: "sent", reason: "already" });
  if (row && row.status !== "failed") return answer({ status: "held", reason: row.status === "sending" ? "sending" : "unexpected_state" });
  const claimed = row
    ? await deps.sql.prepare(LEDGER.reclaim).bind(request.commit, attemptedAt, JSON.stringify(intent), key, textHash, row.attempted_at).run()
    : await deps.sql.prepare(LEDGER.claim).bind(key, note.id, group, textHash, request.commit, attemptedAt, JSON.stringify(intent)).run();
  if (claimed.changes !== 1) return answer({ status: "held", reason: "claimed_elsewhere" });

  let result: ActResult;
  try { result = await deps.send(group, RELEASE_PREFIX + note.text); } catch { result = { code: "UNKNOWN" }; }
  const outcome = actOutcome(result);
  if (outcome.status === "sent") {
    const sentAt = new Date(now()).toISOString();
    try {
      const { changes } = await deps.sql.prepare(LEDGER.sent)
        .bind(outcome.messageId, sentAt, JSON.stringify({ ...intent, status: "sent", messageId: outcome.messageId, sentAt }), key, attemptedAt).run();
      if (changes === 1) return answer({ status: "sent" });
    } catch {}
    // Delivered, but the row still says sending: held, as an ACK lost after the send would be.
    return answer({ status: "unknown", reason: "persist_failed" });
  }
  if (outcome.status === "failed") {
    try {
      const { changes } = await deps.sql.prepare(LEDGER.failed)
        .bind(JSON.stringify({ ...intent, status: "failed", failure: result.code }), key, attemptedAt).run();
      if (changes === 1) return answer({ status: "failed", reason: result.code.toLowerCase() });
    } catch {}
    // Never sent, but the intent could not be released: it stays held rather than risk a second claim.
    return answer({ status: "held", reason: "release_failed" });
  }
  return answer({ status: "unknown", reason: "ambiguous_ack" });
}

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** POST /release/announce, through the site Worker's GROUP_JOBS binding only (this Worker has no public route). */
export async function handleReleaseAnnounce(request: Request, env: ReleaseAnnounceEnv, log: Log = defaultLog): Promise<Response> {
  if (request.method !== "POST") return reply(404, { error: "not_found" });
  const text = await request.text();
  if (text.length > RELEASE_ANNOUNCE_BODY_MAX) return reply(400, { error: "bad_request" });
  let body: unknown;
  try { body = JSON.parse(text); } catch { return reply(400, { error: "bad_request" }); }
  const parsed = parseReleaseRequest(body);
  if (!parsed) return reply(400, { error: "bad_request" });
  if (!env.DB || !env.ROUTER) {
    log("release_announce", { status: "refused", reason: "unbound" });
    return reply(200, { status: "refused", reason: "unbound" });
  }
  try {
    return reply(200, await announceRelease(parsed, { sql: d1Sql(env.DB), target: releaseTarget(env), send: routerGroupSend(env.ROUTER), log }));
  } catch (error) {
    // A D1 read or claim failed before anything was sent: no row was written by this request, so asking again is safe.
    log("release_announce_failed", { reason: error instanceof Error ? error.name : "error" });
    return reply(500, { error: "ledger_unavailable" });
  }
}
