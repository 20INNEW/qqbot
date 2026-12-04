/**
 * #334: every group message of a cloud group, and the group object's own delivered answers, enter Cloudflare
 * the way the bot logs them on the Mac (src/handler.ts → logSession → dashboard ingest):
 *
 * 1. Raw rows (SessionEntry shape, real ids and text) go to R2 as session-log segment objects (#541), under
 *    `cloud-groups/<groupId>/` (src/sessions/segment-objects.js). #1154: the same rows also go to D1 group_messages
 *    (group-messages.ts), after the R2 put and whatever it did; a D1 failure is one fixed log line
 *    (`group_messages_failed`) and changes neither the R2 write, the result nor the ack (#1018's rule).
 * 2. Rows the dashboard keeps (public group, not private, audit-only or JEV) become dashboard_messages in D1:
 *    same id rule, pseudonym speaker, desensitized text (src/dashboard/message-rules.ts, desensitize.ts).
 *
 * Both writes are idempotent: the same line bytes are one segment (checksum in the key), the same id is one row.
 * A failed write throws IngestStageError. The router still opens the turn (#1018); it does not retry the archive
 * by withholding ack. Nothing here is public and no log line carries ids or text.
 */
import type { SqlDb } from "../db/sql.js";
import { desensitizeText } from "../dashboard/desensitize.js";
import {
  BOT_SPEAKER, dashboardEligible, messageIdAsync, pseudonymHashAsync, pseudonymLabel, storeDayOf, type RuleEntry,
} from "../dashboard/message-rules.js";
import { d1PseudonymSeq } from "../dashboard/pseudonym-d1.js";
import { directLearningIntent, interviewIntent, soaSensitiveText } from "../group-intents.js";
import { cloudGroupPrefix, prefixedSegmentBucket, putSegment, type SegmentBucket } from "../sessions/r2-segments.js";
import { rowStatements, writeStatements, type MessageMeta } from "./group-messages.js";

/** The fields of a SessionEntry (src/session-log.ts) a cloud group row carries. */
export interface CloudSessionEntry extends RuleEntry {
  kind: "group";
  groupId: number;
  nick?: string;
  turnId?: string;
  commitTurn?: string;
  outcome?: "answer";
  delivery?: "uncertain";
}

const ID = /^[1-9][0-9]{0,18}$/;
const IMAGE_PLACEHOLDER = "[发送了一张图片]";
const TEXT_MAX = 200_000;

const idOf = (value: unknown): number | undefined => {
  const s = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : "";
  return ID.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : undefined;
};

/**
 * The rows the bot would log for this group message (processOne in src/handler.ts): the text segments joined
 * and trimmed, flagged privateKnowledge for learning or SOA text; a separate image row; nothing for interview
 * commands. Not modeled: document turns, reply blocks and context epochs (Mac-only state).
 */
export function entriesFromEvent(event: any, receivedAt: number): CloudSessionEntry[] {
  if (!event || event.post_type !== "message" || event.message_type !== "group") return [];
  const groupId = idOf(event.group_id), userId = idOf(event.user_id);
  if (!groupId || !userId || !Number.isSafeInteger(receivedAt)) return [];
  if (idOf(event.self_id) === userId) return [];
  const t = new Date(receivedAt).toISOString();
  const parts: any[] = Array.isArray(event.message) ? event.message : [];
  const text = parts.filter(s => s?.type === "text").map(s => (typeof s.data?.text === "string" ? s.data.text : "")).join("").trim();
  if (interviewIntent(text)) return [];
  const nick = typeof event.sender?.nickname === "string" ? event.sender.nickname : undefined;
  const turnId = idOf(event.message_id) ? String(event.message_id) : undefined;
  const base = { t, kind: "group" as const, role: "user" as const, groupId, userId, ...(nick !== undefined ? { nick } : {}) };
  const rows: CloudSessionEntry[] = [];
  if (text && text.length <= TEXT_MAX) {
    rows.push({ ...base, text, ...(turnId ? { turnId } : {}), privateKnowledge: directLearningIntent(text) || soaSensitiveText(text) });
  }
  if (parts.some(s => s?.type === "image" && (s.data?.url || s.data?.file || s.data?.file_id || s.data?.r2Key))) {
    rows.push({ ...base, text: IMAGE_PLACEHOLDER, ...(turnId ? { turnId } : {}) });
  }
  return rows;
}

/**
 * The bot row for an answer the group object delivered (the commitTurn session row in src/handler.ts).
 * An uncertain delivery carries its turn in commitTurn and stays audit-only, like the bot's.
 */
/** privateKnowledge: the answer read private material (a document #880, group notes #919); the row is archived but never reviewed or searched. */
export function botEntry(input: { groupId: string; userId: string; turnId: string; text: string; at: string; uncertain: boolean; privateKnowledge?: boolean }): CloudSessionEntry | undefined {
  const groupId = idOf(input.groupId), userId = idOf(input.userId);
  if (!groupId || !userId || !input.text.trim() || !Number.isFinite(Date.parse(input.at))) return undefined;
  const turn = input.uncertain ? { delivery: "uncertain" as const, commitTurn: input.turnId } : { turnId: input.turnId };
  return { t: new Date(input.at).toISOString(), kind: "group", role: "bot", groupId, userId, nick: "bot", text: input.text, ...turn, outcome: "answer",
    // #880: a document answer is the bot's private-knowledge row, kept off the dashboard like the bot's.
    ...(input.privateKnowledge ? { privateKnowledge: true } : {}) };
}

/** Comma-separated group ids (DASHBOARD_GROUPS, CLOUD_GROUPS). Anything else is ignored. */
export function groupList(value: unknown): number[] {
  if (typeof value !== "string") return [];
  return value.split(",").map(s => idOf(s.trim())).filter((n): n is number => n !== undefined);
}

export class IngestUnavailable extends Error {
  constructor(readonly missing: string) {
    super(`ingest not configured: ${missing}`);
    this.name = "IngestUnavailable";
  }
}

export type IngestStage = "entries" | "documents" | "segment" | "pseudonym" | "dashboard" | "validate";

/** A write failed at `stage`. `cause` is unwrapped for the log and is not itself logged. */
export class IngestStageError extends Error {
  readonly stage: IngestStage;
  constructor(stage: IngestStage, cause: unknown) {
    super("ingest failed", { cause });
    this.name = "IngestStageError";
    this.stage = stage;
  }
}

export class IngestError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "IngestError";
    this.code = code;
  }
}

const SAFE_TOKEN = /^[A-Za-z0-9_-]{1,40}$/;

/** Fields for `group_ingest_failed`. Stage, error name and a short code only: no message, ids or QQ numbers. */
export function ingestFailureLog(error: unknown, role: "user" | "bot"): { role: "user" | "bot"; stage: string; name: string; code: string } {
  const stage = error instanceof IngestStageError ? error.stage : "unexpected";
  const cause = error instanceof IngestStageError ? error.cause : error;
  const name = cause instanceof Error && SAFE_TOKEN.test(cause.name) ? cause.name : "Error";
  const raw = cause instanceof IngestUnavailable ? cause.missing
    : cause && typeof cause === "object" && "code" in cause ? (cause as { code: unknown }).code
    : undefined;
  const code = typeof raw === "string" && SAFE_TOKEN.test(raw) ? raw : "unexpected";
  return { role, stage, name, code };
}

export { ASSIGN_PSEUDONYM, READ_PSEUDONYM } from "../dashboard/pseudonym-d1.js";
export const INSERT_MESSAGE = `INSERT INTO dashboard_messages (id, t, role, speaker, text, group_id) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO NOTHING`;

/** 群友N for this user: the existing one, or a new one from D1, the only allocator (src/dashboard/pseudonym-d1.ts). */
export async function d1Pseudonym(sql: SqlDb, secret: string, userId: number): Promise<string> {
  return pseudonymLabel(await d1PseudonymSeq(sql, await pseudonymHashAsync(secret, userId)));
}

export interface IngestConfig {
  sql?: SqlDb;
  bucket?: SegmentBucket;
  secret?: string;
  /** Groups whose messages the dashboard keeps (the Worker's DASHBOARD_GROUPS). */
  dashboardGroups: readonly number[];
  /**
   * #1019: after a write that stored at least one row, or when write throws (`stored` omitted).
   * A stored-nothing success is not reported. Must not change the ingest result; errors are ignored.
   */
  onResult?: (groupId: number, stored: IngestResult | undefined) => Promise<void>;
  /** #1154: `group_messages_failed` when the D1 copy fails. Fields are fixed tokens, never ids or text. */
  log?: (event: string, data: Record<string, string | number>) => void;
  now?: () => number;
}

export interface IngestResult { raw: number; dashboard: number }

const encoder = new TextEncoder();

/** One group's rows. Calls are serialized: a segment's sequence is one past the last listed part. */
export class GroupIngest {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly config: IngestConfig) {}

  /**
   * Raw first, then the D1 copy (#1154, never throws), then the dashboard rows. Throws when something is missing or a
   * write fails. `meta`: the quoted ids and image count of the QQ message the user rows came from (messageMeta).
   */
  ingest(rows: readonly CloudSessionEntry[], meta: MessageMeta = {}): Promise<IngestResult> {
    const run = this.chain.then(() => this.write(rows, meta)).then(async stored => {
      if (rows.length > 0 && (stored.raw > 0 || stored.dashboard > 0)) await this.config.onResult?.(rows[0]!.groupId, stored).catch(() => undefined);
      return stored;
    }, async (error: unknown) => {
      if (rows.length > 0) await this.config.onResult?.(rows[0]!.groupId, undefined).catch(() => undefined);
      throw error;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async write(rows: readonly CloudSessionEntry[], meta: MessageMeta): Promise<IngestResult> {
    if (!rows.length) return { raw: 0, dashboard: 0 };
    const { bucket, sql, secret, dashboardGroups } = this.config;
    try {
      if (!bucket) throw new IngestUnavailable("SESSION_BUCKET");
      const kept = rows.filter(row => dashboardEligible(row, dashboardGroups));
      if (kept.length && !sql) throw new IngestUnavailable("DB");
      if (kept.some(row => row.role === "user") && !secret) throw new IngestUnavailable("DASHBOARD_PSEUDONYM_SECRET");
      const byDay = new Map<string, string>();
      for (const row of rows) {
        const day = storeDayOf(row.t);
        if (day === "invalid") throw new IngestError("invalid row time", "invalid-time");
        byDay.set(day, (byDay.get(day) ?? "") + JSON.stringify(row) + "\n");
      }
      const groups = new Set(rows.map(row => row.groupId));
      if (groups.size !== 1) throw new IngestError("one group per ingest", "one-group");
      const group = [...groups][0]!;
      const archive = prefixedSegmentBucket(bucket, cloudGroupPrefix(group));
      let segment: { error: unknown } | undefined;
      try {
        for (const [day, lines] of byDay) await putSegment(archive, day, encoder.encode(lines));
      } catch (error) {
        segment = { error };
      }
      // #1154: also when the R2 put failed, so the D1 copy has the row R2 lost (R2 is still the record).
      await this.copyToD1(rows, group, meta);
      if (segment) throw new IngestStageError("segment", segment.error);
      let dashboard = 0;
      for (const row of kept) {
        let speaker: string;
        try {
          speaker = row.role === "bot" ? BOT_SPEAKER : await d1Pseudonym(sql!, secret!, row.userId);
        } catch (error) {
          throw new IngestStageError("pseudonym", error);
        }
        try {
          const id = await messageIdAsync(row);
          const { changes } = await sql!.prepare(INSERT_MESSAGE).bind(id, row.t, row.role, speaker, desensitizeText(row.text), row.groupId).run();
          dashboard += changes;
        } catch (error) {
          throw new IngestStageError("dashboard", error);
        }
      }
      return { raw: rows.length, dashboard };
    } catch (error) {
      if (error instanceof IngestStageError) throw error;
      throw new IngestStageError("validate", error);
    }
  }

  /** One D1 batch per ingest. Without DB nothing happens; a failure is logged with a fixed reason and swallowed. */
  private async copyToD1(rows: readonly CloudSessionEntry[], group: number, meta: MessageMeta): Promise<void> {
    const { sql, log } = this.config;
    if (!sql) return;
    try {
      const now = new Date(this.config.now?.() ?? Date.now()).toISOString();
      const statements = await rowStatements(sql, rows, group, { source: "ingest", now, meta });
      if (statements.length) await writeStatements(sql, statements);
    } catch (error) {
      const name = error instanceof Error && SAFE_TOKEN.test(error.name) ? error.name : "Error";
      log?.("group_messages_failed", { stage: "ingest", name });
    }
  }
}
