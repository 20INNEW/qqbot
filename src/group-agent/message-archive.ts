/**
 * The group message archive: every QQ group message of a cloud group, asked
 * or not, as the relay delivered it (all segments, the image marks with their R2 key and sha256), and every answer the
 * bot sent. Records go as OTLP logs to the Collector on the VPS, which writes them to ClickHouse qqbot_archive; image
 * bytes go to the VPS MinIO (qqbot-archive/images/<sha256>), because the R2 copies expire after 7 days. Nothing here
 * can change ingest or an answer: it is started after the write and never throws.
 */
import type { LogRecord } from "../observability/otlp.js";
import { messageMeta } from "./group-messages.js";
import type { CloudSessionEntry } from "./ingest.js";

export interface ArchiveSink {
  logs(records: readonly LogRecord[]): Promise<void>;
  archiveImage(sha256: string, read: () => Promise<{ data: ArrayBuffer; type?: string } | undefined>): Promise<void>;
}

export interface ArchivedImage { sha256: string; r2Key?: string; size?: number; file?: string }

const idText = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : undefined;

/** The plain text of a message's segments: text as is, everything else as a short [type] mark. */
export function plainText(parts: unknown): string {
  if (typeof parts === "string") return parts;
  return (Array.isArray(parts) ? parts : []).map(part => {
    const seg = part as { type?: unknown; data?: Record<string, unknown> } | null;
    if (!seg || typeof seg.type !== "string") return "";
    if (seg.type === "text") return typeof seg.data?.text === "string" ? seg.data.text : "";
    if (seg.type === "at") return `[@${idText(seg.data?.qq) ?? ""}]`;
    if (seg.type === "face") return `[face:${idText(seg.data?.id) ?? ""}]`;
    return `[${seg.type}]`;
  }).join("");
}

/** Every image segment that the relay stored (sha256 known), in message order. */
export function eventImages(event: unknown): ArchivedImage[] {
  const parts = (event as { message?: unknown })?.message;
  const out: ArchivedImage[] = [];
  for (const part of Array.isArray(parts) ? parts : []) {
    const seg = part as { type?: unknown; data?: Record<string, unknown> } | null;
    if (seg?.type !== "image" || !seg.data) continue;
    const sha256 = typeof seg.data.sha256 === "string" ? seg.data.sha256.toLowerCase() : "";
    if (!/^[0-9a-f]{64}$/.test(sha256)) continue;
    out.push({
      sha256,
      ...(typeof seg.data.r2Key === "string" ? { r2Key: seg.data.r2Key } : {}),
      ...(typeof seg.data.size === "number" ? { size: seg.data.size } : {}),
      ...(typeof seg.data.file === "string" ? { file: seg.data.file } : {}),
    });
  }
  return out;
}

/** One record for one incoming group event. Undefined for anything that is not a group message. */
export function eventRecord(event: unknown, receivedAt: number): LogRecord | undefined {
  const e = event as { post_type?: unknown; message_type?: unknown; group_id?: unknown; user_id?: unknown; self_id?: unknown; message_id?: unknown; message?: unknown; raw_message?: unknown; time?: unknown; sender?: { card?: unknown; nickname?: unknown; role?: unknown } } | null;
  if (e?.post_type !== "message" || e.message_type !== "group") return undefined;
  const groupId = idText(e.group_id);
  if (!groupId) return undefined;
  const userId = idText(e.user_id), selfId = idText(e.self_id);
  const nick = typeof e.sender?.card === "string" && e.sender.card ? e.sender.card : typeof e.sender?.nickname === "string" ? e.sender.nickname : undefined;
  const images = eventImages(e);
  const meta = messageMeta(e);
  const text = plainText(e.message ?? e.raw_message);
  return {
    time: receivedAt,
    body: text,
    attributes: {
      "qqbot.kind": "group_message",
      "qqbot.role": userId && selfId && userId === selfId ? "self" : "user",
      "qqbot.group": groupId,
      "qqbot.user": userId,
      "qqbot.nick": nick,
      "qqbot.sender_role": typeof e.sender?.role === "string" ? e.sender.role : undefined,
      "qqbot.message_id": idText(e.message_id),
      "qqbot.qq_time": typeof e.time === "number" ? e.time : undefined,
      "qqbot.reply_to": meta.replyTo ? [...meta.replyTo] : undefined,
      "qqbot.images": images.length ? JSON.stringify(images) : undefined,
      "qqbot.event": JSON.stringify(e),
      "qqbot.source": "ingest",
    },
  };
}

/** One record for an answer the bot sent (or may have sent: delivery uncertain). */
export function botRecord(row: CloudSessionEntry, delivery: string, images?: readonly ArchivedImage[]): LogRecord {
  const turnId = (row as { turnId?: string; commitTurn?: string }).turnId ?? (row as { commitTurn?: string }).commitTurn;
  return {
    time: Date.parse(row.t) || Date.now(),
    body: row.text,
    attributes: {
      "qqbot.kind": "group_message",
      "qqbot.role": "bot",
      "qqbot.group": String(row.groupId),
      "qqbot.user": row.userId !== undefined ? String(row.userId) : undefined,
      "qqbot.reply_to": turnId ? [turnId] : undefined,
      "qqbot.delivery": delivery,
      "qqbot.images": images?.length ? JSON.stringify(images) : undefined,
      "qqbot.private_knowledge": row.privateKnowledge ? true : undefined,
      "qqbot.source": "answer",
    },
  };
}

/** The image type from its first bytes (what QQ sends: JPEG, PNG, GIF, WebP), else undefined. */
export function sniffImage(data: ArrayBuffer): string | undefined {
  const b = new Uint8Array(data.slice(0, 12));
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return undefined;
}
