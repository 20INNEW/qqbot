/**
 * The framing of a group turn's background text, shared by the bot (src/brain.ts, src/handler.ts) and the cloud
 * group Worker (src/group-agent/recent-chat.ts, #873) so the two cannot drift. No Node imports.
 */
import { assembleLines, RECENT_ANSWER_MAX, RECENT_CHAT_BUDGET, RECENT_LINE_MAX, type ContextLine } from "./context-assembly.js";
import { framing } from "./shadow-context.js";
import { QUIET_GAP_MS, durationText, lineTime, type TurnClock } from "./turn-time.js";

/** Heading of the whole background block in the user message. */
export const RECENT_CONTEXT_LABEL = "【以下是最近群聊记录，仅供理解上下文，不要逐条回应】";
/** Heading of the bot's own recent answers in the group. */
export const RECENT_ANSWERS_LABEL = "【你最近在本群说过的内容（仅供参考，不要重复）】\n";

/**
 * Who is asking, as the user message names them: the owner (on the bot's `admins` list) as Joye, anyone else by
 * nickname and QQ number. The id comes from the reception layer, never from chat text.
 */
export function askerName(senderId: number | undefined, senderName: string | undefined, admins: readonly number[]): string {
  return senderId && admins.includes(senderId) ? `Joye（管理员，${senderId}）` : `${senderName ?? "某位群友"}（${senderId ?? "未知"}）`;
}

/** The heading of a group message to the bot (brain.ts askTurnLabel for a group turn). */
export const groupTurnLabel = (senderId: number | undefined, senderName: string | undefined, admins: readonly number[]) =>
  `【${askerName(senderId, senderName, admins)} 在群里发给你的消息】`;

/** What in the sender's own message no model received (message-segments.ts directUnread), said once (#925). */
export const unreadNote = (gaps: readonly { text?: string }[]) =>
  gaps.length ? `【本条消息中有未读取的内容：${gaps.map(g => g.text).join('、')}。不要假装看过这些内容。】` : "";

/** The background block before the turn label, or "" when there is none. */
export const contextBlock = (context: string) => context ? `${RECENT_CONTEXT_LABEL}\n${context}\n\n` : "";

/**
 * #1152: with a clock, each timed line gets its time in its label (relative within the hour, else the day), and a
 * chat line after a pause of QUIET_GAP_MS or more says how long nobody spoke (gaps between the lines kept here).
 * Without a clock (the bot) the rows are returned unchanged, so its text is exactly as before.
 */
function timed(rows: readonly ContextLine[], clock: TurnClock | undefined, gaps: boolean): readonly ContextLine[] {
  if (!clock) return rows;
  let before: number | undefined;
  return rows.map(row => {
    if (row.time === undefined || !Number.isFinite(row.time)) return row;
    const gap = gaps && before !== undefined && row.time - before >= QUIET_GAP_MS ? `【中间隔了 ${durationText(row.time - before)}没人说话】\n` : "";
    before = row.time;
    return { ...row, label: `${gap}[${lineTime(row.time, clock)}] ${row.label ?? ""}` };
  });
}
/** #1152: when even the newest line is a pause ago, the block says so first (「以下是 30 小时前的聊天」). */
const quietSince = (rows: readonly ContextLine[], clock: TurnClock | undefined) => {
  const newest = clock ? rows.findLast(row => row.time !== undefined && Number.isFinite(row.time))?.time : undefined;
  return clock && newest !== undefined && clock.now - newest >= QUIET_GAP_MS ? `【以下是 ${durationText(clock.now - newest)}前的聊天】\n` : "";
};

/** Recent group lines (`昵称(QQ): 文字`), the current message left out by its turn id. */
export function recentChatText(rows: readonly ContextLine[], exclude?: string, clock?: TurnClock) {
  const kept = rows.filter(row => !(exclude && row.turnId === exclude));
  const head = kept.length ? quietSince(kept, clock) : "";
  const out = assembleLines(timed(kept, clock, true), { separator: "\n", lineMax: RECENT_LINE_MAX, budget: RECENT_CHAT_BUDGET - Array.from(head).length });
  return head && out.text ? { ...out, text: head + out.text, fragments: [framing(head), ...out.fragments] } : out;
}

/** The bot's recent answers in the group, skipping those already shown with their question; times with a clock (#1152). */
export const recentAnswersText = (rows: readonly ContextLine[], shown: ReadonlySet<string>, clock?: TurnClock) =>
  assembleLines(timed(rows.filter(row => !(row.turnId && shown.has(row.turnId))), clock, false), { separator: "\n---\n", lineMax: RECENT_ANSWER_MAX, budget: 2 * RECENT_ANSWER_MAX });
