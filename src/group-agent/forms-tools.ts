/**
 * The group Worker's form tool (#874): submit_interview on the D1 form tables (0005, the same rows the bot's
 * `dashboard.forms.storage = "d1"` reads). Name, description, parameters and reply text are the bot's
 * (src/tools/submit-interview.ts): the command logic is shared in src/forms/interview-review.ts. Identity is the
 * router's sender, the text is this message's own text; the model supplies neither. soa_registration is
 * retired.
 */
import { Type } from "typebox";
import type { SqlDb } from "../db/sql.js";
import { D1InterviewStore } from "../forms/interview-db.js";
import {
  INTERVIEW_DIRECT_ONLY, INTERVIEW_HELP, SUBMIT_INTERVIEW_DESCRIPTION, interviewCommand, interviewFailure, parseInterviewCommand, type Generate,
} from "../forms/interview-review.js";
import type { HostTool } from "./loop.js";

/** What the form tools know about the turn. All of it comes from the router, never from the model. */
export interface FormsTurn {
  groupId: string;
  userId?: string;
  /** The QQ message id: the interview's idempotency key, like the bot's origin messageId. */
  turnId?: string;
  /** This message's own text (connector/lib/group-turn.js), the bot's direct part. */
  question?: string;
  /** A global admin (the bot's config.admins): interview list/hide. */
  admin?: boolean;
  /** The message quotes or forwards something: no submission, like the bot's reference.present. */
  quoted?: boolean;
  /** The message carries images: no submission, like the bot's part.image. */
  images?: number;
}

export interface FormsDeps {
  sql: SqlDb;
  /** The review model (two calls per new submission). */
  generate: Generate;
  /** Base for published interview links (REPORT_SITE_URL, the bot's dashboard.publicSiteUrl). */
  site: { current?: string };
  /** Review budget; the bot's default is 50 s. */
  reviewTimeoutMs?: number;
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

const MISSING_ORIGIN = "缺少可信原消息，未收录。";

/**
 * One interview command from a sender's own direct text: the submit_interview tool and the
 * 「投稿公开面经：」 entry (#923) both answer through this.
 */
export async function interviewReply(turn: FormsTurn, deps: FormsDeps, signal?: AbortSignal): Promise<string> {
  try {
    if (!turn.userId || !turn.turnId || typeof turn.question !== "string") throw new Error("authority");
    if (turn.quoted) return INTERVIEW_DIRECT_ONLY;
    if (turn.images) return MISSING_ORIGIN;
    const command = parseInterviewCommand(turn.question);
    if (!command) return INTERVIEW_HELP;
    const live = signal ?? new AbortController().signal;
    return await interviewCommand({
      command, key: `group:${turn.groupId}:user:${turn.userId}`, owner: Number(turn.userId), admin: turn.admin === true, messageId: turn.turnId,
      store: () => new D1InterviewStore(deps.sql), generate: deps.generate, guard: () => live.throwIfAborted(), signal: live,
      timeout: deps.reviewTimeoutMs, site: deps.site,
    });
  } catch (error) {
    return interviewFailure(error);
  }
}

function submitInterviewTool(turn: FormsTurn, deps: FormsDeps): HostTool {
  return {
    name: "submit_interview",
    description: SUBMIT_INTERVIEW_DESCRIPTION,
    parameters: Type.Object({}, { additionalProperties: false }),
    effect: "write",
    async execute(_id, params, signal) {
      if (!params || Object.keys(params).length) return text("参数无效，不能指定他人身份或正文。");
      return text(await interviewReply(turn, deps, signal));
    },
  };
}

/** submit_interview, which needs a sender. */
export function createFormTools(turn: FormsTurn, deps: FormsDeps): HostTool[] {
  if (!turn.userId) return [];
  return [submitInterviewTool(turn, deps)];
}
