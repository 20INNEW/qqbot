/**
 * The user message of a cloud group turn, assembled like the bot's (src/handler.ts respond → src/brain.ts):
 * one background block (recent group lines, the asker's QA memory, the bot's recent answers, quotes) under the
 * bot's heading, then who is asking, then the question. Every piece uses the bot's own text functions. No Node imports.
 */
import { recentWindow } from "../conversation/memory-window.js";
import { contextBlock } from "../group-context-text.js";
import { estimateTextTokens } from "../token-estimate.js";
import type { TurnClock } from "../turn-time.js";
import type { StoredTurn } from "./session-store.js";

/** What did not fit the window: retained turns left out, and the estimated tokens of those that were read (#1171 step 2). */
export interface MemoryOverflow { omitted: number; droppedTokens: number }

/**
 * The asker's QA memory with the bot's header, the ids it shows (their answers are not repeated), and what was left
 * out, which decides whether the group object compacts the overflow after the turn (compaction.ts autoCompact).
 */
export function memoryText(turns: readonly StoredTurn[], total?: number, clock?: TurnClock): { text: string; shown: Set<string> } & MemoryOverflow {
  const kept = turns.filter(turn => turn.phase === "done" && turn.answer);
  const rows = kept.map(turn => ({ id: turn.id, time: turn.at, question: turn.question, answer: turn.answer, delivery: turn.delivery })).reverse();
  const { text, selected, omitted } = recentWindow(rows, Math.max(total ?? 0, kept.length), undefined, { clock });
  const shown = new Set(selected.map(row => row.id));
  const droppedTokens = rows.filter(row => !shown.has(row.id)).reduce((sum, row) => sum + estimateTextTokens(row.question) + estimateTextTokens(row.answer), 0);
  return { text, shown, omitted, droppedTokens };
}

export interface TurnPromptParts {
  /** Recent group lines. */
  chat?: string;
  /**
   * #1171: the summary this segment carries (compaction.ts summaryBlock), right before the QA memory it replaced. A
   * rolling summary (step 2) holds the turns the memory no longer shows; the two never repeat each other.
   */
  summary?: string;
  /** The asker's QA memory (memoryText). */
  memory?: string;
  /** The bot's recent answers, framed (src/group-agent/recent-chat.ts). */
  answers?: string;
  /** The wrapped quote block (src/group-agent/references.ts). */
  references?: string;
  /** unreadNote of the message's own segments no model receives (#925). */
  unread?: string;
  /** #1152: the current time line (turn-time.ts currentTimeNote), host text after the background, never in the system prompt. */
  time?: string;
  /** #1036: the 【图片输入状态】 line (turn-images.ts imageStatusNote), host text right before the heading like the bot's. */
  images?: string;
  /**
   * #1157: the asker's own long-term profile for this group (src/profiles/facts.ts renderProfile), its own block after
   * the background. User message only, never the system prompt.
   */
  profile?: string;
  /** The asker's heading (group-context-text.ts groupTurnLabel), as the bot puts it before the question (#920). */
  label?: string;
  question: string;
}

/** Same order and separators as the bot: [chat, [summary, memory, answers], references, unread] joined by blank lines. */
export function turnPrompt(parts: TurnPromptParts): string {
  const qa = [parts.summary, parts.memory, parts.answers].filter(Boolean).join("\n\n");
  const context = [parts.chat, qa, parts.references, parts.unread].filter(Boolean).join("\n\n");
  return `${contextBlock(context)}${parts.profile ? `${parts.profile}\n\n` : ""}${parts.time ?? ""}${parts.images ?? ""}${parts.label ? `${parts.label}\n` : ""}${parts.question}`;
}
