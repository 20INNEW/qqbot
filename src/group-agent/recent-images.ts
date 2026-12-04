/**
 * #973 / #1772: "post the picture, then @ the bot" in a cloud group, now backed directly by
 * `group_message_images` (0042) with the same 10-minute `RECENT_IMAGE_MAX_AGE_MS` window,
 * per-group/asker latest-message semantics, context epoch check, and null-message_id handling.
 * No Node imports: the Worker bundles this file.
 */
import type { SqlDb } from "../db/sql.js";
import { RECENT_IMAGE_MAX_AGE_MS, refersToRecentImage } from "../recent-image-rules.js";
import { LATEST_OWN, MessageImages, PRUNE_IMAGES, RECORD_IMAGE } from "./message-images.js";

export { LATEST_OWN as READ_IMAGES, PRUNE_IMAGES, RECORD_IMAGE as RECORD_IMAGES };

/**
 * The asker's recent images and the group message that posted them (#976: see_image asks the strict patch by that id).
 * An event with no valid NapCat message id leaves `messageId` undefined, so turn-images uses `get_image` only.
 */
export interface RecentImageMessage { files: string[]; messageId?: string }

/**
 * The bot's turnImages condition for falling back to recent images: the message has no images of its own, quotes
 * and forwards nothing (they bring their own material), and the question points at a picture. A document turn
 * drops images later (object.ts), as the bot's document round does.
 */
export function wantsRecentImages(turn: { question: string; imageFiles?: readonly unknown[]; replyIds?: readonly unknown[]; forwards?: readonly unknown[] }): boolean {
  if (turn.imageFiles?.length || turn.replyIds?.length || turn.forwards?.length) return false;
  return refersToRecentImage(turn.question) || nearlyBare(turn.question);
}

/**
 * #1036: an @ with almost nothing else (「@夹夹」「@夹夹 ？」「@夹夹 嗯」) right after posting a picture is about that
 * picture. Cloud groups only: the bot's refersToRecentImage is unchanged. At most two letters once spaces,
 * punctuation and symbols are gone.
 */
export function nearlyBare(question: string): boolean {
  return [...question.replace(/[\s\p{P}\p{S}]/gu, "")].length <= 2;
}

export class RecentImages {
  private readonly images: MessageImages;
  constructor(sql: SqlDb) { this.images = new MessageImages(sql); }

  /** Record a group message's images for its sender in group_message_images. */
  record(event: any, receivedAt: number): Promise<boolean> {
    return this.images.record(event, receivedAt);
  }

  /** The asker's latest image message within ten minutes of `now` and in the current epoch, or no files. */
  recent(groupId: string, userId: string, now: number): Promise<RecentImageMessage> {
    return this.images.recentOwn(groupId, userId, now, RECENT_IMAGE_MAX_AGE_MS);
  }
}
