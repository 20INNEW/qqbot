/**
 * #1036: where each image of a cloud group message is in R2. The relay stores the bytes when the event arrives
 * (connector/host/media.js captureEventImages) and marks the image segment with `r2Key`, or `r2Error` with the #964
 * category; /ingest writes one D1 row per image (0042), keyed by group, message id and the segment's selector.
 * A turn reads the row of each image it shows the model (turn-images.ts), so a quoted older image is read from R2,
 * not from QQ's cache or link. Rows and stored images are retained permanently for replay and evals.
 * No Node imports: the Worker bundles this file.
 */
import type { SqlDb } from "../db/sql.js";
import { IMAGE_TTL_MS, mediaKeyMatches } from "../../connector/lib/media-keys.js";
import { RECENT_IMAGE_MAX_AGE_MS } from "../recent-image-rules.js";

const ID = /^[1-9][0-9]{0,18}$/;
/** A NapCat message id, which may be negative (connector/lib/group-turn.js REPLY_ID). */
export const MESSAGE_ID = /^-?[0-9]{1,20}$/;
/** A selector as the turn names an image (connector/lib/group-turn.js imageFilesOf). */
const FILE_SELECTOR = /^[^\s\u0000-\u001f]{1,512}$/;
/** A category from the relay (connector/host/media.js CATEGORY). */
const CATEGORY = /^[a-z0-9_]{1,40}$/;

const idOf = (value: unknown): string | undefined => {
  const s = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : "";
  return ID.test(s) ? s : undefined;
};
const messageIdOf = (value: unknown): string | undefined => {
  const s = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : "";
  return MESSAGE_ID.test(s) ? s : undefined;
};

/** The group's epoch as the session store reads it (session-store.ts D1GroupSessionStore). */
const EPOCH = "coalesce((SELECT CAST(value AS INTEGER) FROM kv_state WHERE namespace = 'conversation_epochs' AND key = ?), 0)";
/**
 * A redelivered event without the relay's marks (the relay restarted before the ack) never wipes a stored key, and a
 * later stored key replaces a failure.
 */
export const RECORD_IMAGE = `INSERT INTO group_message_images(group_id, message_id, file, user_id, at, epoch, r2_key, reason) VALUES (?, ?, ?, ?, ?, ${EPOCH}, ?, ?)
  ON CONFLICT(group_id, message_id, file) DO UPDATE SET
    r2_key = coalesce(excluded.r2_key, group_message_images.r2_key),
    reason = CASE WHEN coalesce(excluded.r2_key, group_message_images.r2_key) IS NULL THEN coalesce(excluded.reason, group_message_images.reason) END`;
export const PRUNE_IMAGES = "DELETE FROM group_message_images WHERE group_id = ? AND at < ?";
const READ_IMAGE = "SELECT r2_key, reason FROM group_message_images WHERE group_id = ? AND message_id = ? AND file = ?";
const REMEMBER_KEY = "UPDATE group_message_images SET r2_key = ?, reason = NULL WHERE group_id = ? AND message_id = ? AND file = ?";
/** Synthetic message_id key for events lacking a valid NapCat message_id (fits <= 21 chars, never matches MESSAGE_ID). */
const noMessageId = (receivedAt: number) => `n:${receivedAt}`;

/** The asker's latest image message within a time window in the current epoch, for recent images (#973) and see_image (#1036). */
export const LATEST_OWN = `SELECT message_id, file FROM group_message_images WHERE group_id = ? AND user_id = ? AND at >= ? AND epoch = ${EPOCH}
  AND message_id = (SELECT message_id FROM group_message_images WHERE group_id = ? AND user_id = ? AND at >= ? AND epoch = ${EPOCH} ORDER BY at DESC, rowid DESC LIMIT 1)
  ORDER BY rowid LIMIT 3`;

/** What the relay said about one image: its R2 key, or why it has none ("not_captured" when the event had no mark). */
export type StoredImage = { r2Key: string; reason?: undefined } | { r2Key?: undefined; reason: string };

/** The first three image segments of a message with the relay's marks, checked: another group's key is no key. */
export function markedImages(groupId: string, parts: unknown): { file: string; image: StoredImage }[] {
  const out: { file: string; image: StoredImage }[] = [];
  for (const part of Array.isArray(parts) ? parts : []) {
    const seg = part as { type?: unknown; data?: Record<string, unknown> } | null;
    if (!seg || seg.type !== "image" || !seg.data) continue;
    const data = seg.data;
    const file = typeof data.file === "string" && data.file ? data.file : data.file_id;
    if (typeof file !== "string" || !FILE_SELECTOR.test(file)) continue;
    const reason = (value: unknown) => typeof value === "string" && CATEGORY.test(value) ? value : undefined;
    const image: StoredImage = typeof data.r2Key === "string" && mediaKeyMatches(data.r2Key, { kind: "group", id: groupId }, "image")
      ? { r2Key: data.r2Key }
      : { reason: typeof data.r2Key === "string" ? "wrong_scope" : [reason(data.r2Error), reason(data.r2Strict) && `strict_${reason(data.r2Strict)}`].filter(Boolean).join("/").slice(0, 81) || "not_captured" };
    out.push({ file, image });
    if (out.length === 3) break;
  }
  return out;
}

export class MessageImages {
  constructor(private readonly sql: SqlDb) {}

  /** One row per image of a group message (retained permanently). False when there is nothing to record. */
  async record(event: any, receivedAt: number): Promise<boolean> {
    if (!event || event.post_type !== "message" || event.message_type !== "group" || !Number.isSafeInteger(receivedAt) || receivedAt < 0) return false;
    const groupId = idOf(event.group_id), userId = idOf(event.user_id);
    if (!groupId || !userId || idOf(event.self_id) === userId) return false;
    const messageId = messageIdOf(event.message_id) ?? noMessageId(receivedAt);
    const images = markedImages(groupId, event.message);
    if (!images.length) return false;
    await this.sql.batch(
      images.map(({ file, image }) => this.sql.prepare(RECORD_IMAGE).bind(groupId, messageId, file, userId, receivedAt, `group:${groupId}`, image.r2Key ?? null, image.reason ?? null)),
    );
    return true;
  }

  /** The row of one image, or undefined when there is none (posted before 0042, or the archive was off). */
  async lookup(groupId: string, messageId: string, file: string, _now?: number): Promise<StoredImage | undefined> {
    if (!idOf(groupId) || !MESSAGE_ID.test(messageId) || !FILE_SELECTOR.test(file)) return undefined;
    const row = await this.sql.prepare(READ_IMAGE).bind(groupId, messageId, file).first<{ r2_key: string | null; reason: string | null }>();
    if (!row) return undefined;
    if (row.r2_key && mediaKeyMatches(row.r2_key, { kind: "group", id: groupId }, "image")) return { r2Key: row.r2_key };
    return { reason: row.reason || "not_captured" };
  }

  /** An image read on demand later, so the next quote of it is read from R2 too. Only an existing row changes. */
  async remember(groupId: string, messageId: string, file: string, r2Key: string): Promise<void> {
    if (!idOf(groupId) || !MESSAGE_ID.test(messageId) || !mediaKeyMatches(r2Key, { kind: "group", id: groupId }, "image")) return;
    await this.sql.prepare(REMEMBER_KEY).bind(r2Key, groupId, messageId, file).run();
  }

  /** The asker's latest image message within `maxAgeMs` (default 10 min, #973) in this epoch, or no files. */
  async recentOwn(groupId: string, userId: string, now: number, maxAgeMs = RECENT_IMAGE_MAX_AGE_MS): Promise<{ files: string[]; messageId?: string }> {
    if (!idOf(groupId) || !idOf(userId)) return { files: [] };
    const since = now - maxAgeMs, chat = `group:${groupId}`;
    const rows = await this.sql.prepare(LATEST_OWN).bind(groupId, userId, since, chat, groupId, userId, since, chat).all<{ message_id: string; file: string }>();
    if (!rows.length) return { files: [] };
    const messageId = MESSAGE_ID.test(rows[0]!.message_id) ? rows[0]!.message_id : undefined;
    return { files: rows.map(row => row.file), ...(messageId ? { messageId } : {}) };
  }

  /** The asker's own latest image message of the last seven days in this epoch, for see_image's earlier image. */
  async latestOwn(groupId: string, userId: string, now: number): Promise<{ messageId?: string; files: string[] } | undefined> {
    const found = await this.recentOwn(groupId, userId, now, IMAGE_TTL_MS);
    return found.files.length ? found : undefined;
  }
}
