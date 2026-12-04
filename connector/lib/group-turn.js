// Turn payload the router hands to the group Durable Object (#334).
// Text segments, plus the file selectors of the message's images (#892): the group object asks for the bytes
// with get_image through /act and reads them from R2. Bytes never travel in the turn.
// Quotes go along as replyIds (the quoted message ids, at most 2) and forwards (forward, merged-forward card, node)
// as they arrived (#881): the group object reads what they point to through /act with the bot's rules
// (src/group-agent/references.ts). Never the quoted text itself: the group object reads it from QQ.

import { interviewIntent } from "../../src/interview-intent.js";

const ID = /^[1-9][0-9]{0,18}$/;
const FORWARDS = new Set(["forward", "json", "node"]);
/** Segments the turn already carries another way; the rest go to otherSegments (#925). */
const CARRIED = new Set(["text", "image", "reply", "forward", "json", "node", "at"]);
/** The fields src/message-segments.ts classifySegment reads, and nothing else (no file names, URLs or paths). */
const KEPT = ["id", "faceText", "result", "resultId", "summary"];
/** NapCat message ids, which may be negative. */
const REPLY_ID = /^-?[0-9]{1,20}$/;

/**
 * The file selectors of a message's images, at most 3 (see_image's limit). The group object records the same
 * selectors from /ingest as the asker's recent images (#973, src/group-agent/recent-images.ts).
 */
export function imageFilesOf(parts) {
  return (Array.isArray(parts) ? parts : [])
    .filter((part) => part && part.type === "image" && part.data)
    .map((part) => typeof part.data.file === "string" && part.data.file ? part.data.file : part.data.file_id)
    .filter((file) => typeof file === "string" && file.length > 0 && file.length <= 512)
    .slice(0, 3);
}

function id(value) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && ID.test(value)) return value;
}

/** A group text message becomes one turn. Anything else is ignored. questionOverride is the text the trigger check already normalized. */
export function groupTurnFromEvent(event, questionOverride) {
  if (!event || event.post_type !== "message" || event.message_type !== "group") return;
  const groupId = id(event.group_id);
  const turnId = id(event.message_id);
  if (!groupId || !turnId) return;
  const parts = Array.isArray(event.message) ? event.message : [];
  const question = typeof questionOverride === "string" ? questionOverride.trim() : parts
    .filter((part) => part && part.type === "text" && part.data && typeof part.data.text === "string")
    .map((part) => part.data.text)
    .join("")
    .trim();
  if (!question || question.length > 200_000) return;
  // userId keys conversation memory per person in the group, the same scope the bot uses (#723).
  const userId = id(event.user_id);
  const imageFiles = imageFilesOf(parts);
  // Quoted message ids, at most 2: #881 reads the quotes, #880's document test reads them too.
  const replyIds = parts
    .filter((part) => part && part.type === "reply" && part.data)
    .map((part) => typeof part.data.id === "number" && Number.isSafeInteger(part.data.id) ? String(part.data.id) : part.data.id)
    .filter((value) => typeof value === "string" && REPLY_ID.test(value))
    .slice(0, 2);
  // #920: the nickname the bot puts in the user-message heading. Bounded; anything else is left out.
  const nick = typeof event.sender?.nickname === "string" && event.sender.nickname.length <= 200 ? event.sender.nickname : undefined;
  // #925: what the group object must tell the model it did not read (voice, video, file, stickers…), like the bot.
  const otherSegments = parts
    .filter((part) => part && typeof part.type === "string" && part.type && !CARRIED.has(part.type))
    .slice(0, 20)
    .map((part) => {
      const d = part.data && typeof part.data === "object" ? part.data : {};
      const data = {};
      for (const key of KEPT) if (typeof d[key] === "string" ? d[key].length <= 200 : typeof d[key] === "number") data[key] = d[key];
      if (typeof d.raw?.faceText === "string" && d.raw.faceText.length <= 200) data.raw = { faceText: d.raw.faceText };
      return { type: part.type.slice(0, 40), data };
    });
  const forwards = parts.filter((part) => part && typeof part === "object" && FORWARDS.has(part.type));
  // No role: the group object reads the asker's role from the admin lists in D1 (#875).
  return {
    groupId, turnId, question, ...(userId ? { userId } : {}), ...(nick !== undefined ? { nick } : {}), ...(imageFiles.length ? { images: imageFiles.length, imageFiles } : {}),
    ...(replyIds.length ? { replyIds } : {}), ...(forwards.length ? { forwards } : {}), ...(otherSegments.length ? { otherSegments } : {}),
  };
}

/**
 * #923: an interview command (「投稿公开面经：」 and the queries) from a group message, with or without @, the bot's
 * reception-layer entry (src/handler.ts admit). `text` is the message's text segments joined and trimmed;
 * `directOnly` is the bot's check that the message holds only text and @ of the bot. Undefined for anything else.
 */
export function interviewFromEvent(event, selfId) {
  if (!event || event.post_type !== "message" || event.message_type !== "group") return;
  const groupId = id(event.group_id);
  const turnId = id(event.message_id);
  const userId = id(event.user_id);
  if (!groupId || !turnId || !userId) return;
  const parts = Array.isArray(event.message) ? event.message : [];
  const text = parts
    .filter((part) => part && part.type === "text" && part.data && typeof part.data.text === "string")
    .map((part) => part.data.text)
    .join("")
    .trim();
  if (!text || !interviewIntent(text)) return;
  const self = Number(selfId);
  const directOnly = parts.every((part) => part && (part.type === "text" || (part.type === "at" && self > 0 && Number(part.data?.qq) === self)));
  return { groupId, turnId, userId, text, directOnly };
}
