/**
 * Tool names the group loop may offer, in the same order as src/tools/index.ts.
 * `forward_to_agent` stays on the local host. The test fails if the lists drift.
 * One name differs on purpose: the bot's `reset_conversation_context` is `compact_conversation_context` here, in its
 * place, because the cloud group compacts instead of resetting (#1171).
 */
export const RENAMED_TOOLS: Readonly<Record<string, string>> = { reset_conversation_context: "compact_conversation_context" };

export const LOCAL_ONLY_TOOLS = ["forward_to_agent"] as const;

export const MEMBER_TOOLS = [
  "submit_interview",
  "corpus_search",
  "web_search",
  "web_fetch",
  "joye_github",
  "history_search",
  "conversation_history",
  "see_image",
  "today_brief",
  "contributor_level",
  "search_group_files",
] as const;

export const MANAGER_TOOLS = [
  "set_public_knowledge",
  "save_to_corpus",
  "set_entertainment_mode",
  "compact_conversation_context",
  "send_group_message",
] as const;

export const ADMIN_TOOLS = [
  "manage_reply_restriction",
  "announce_new_posts",
  "set_public_knowledge",
  "set_entertainment_mode",
  "compact_conversation_context",
  "forward_to_agent",
  "send_group_message",
  "save_correction",
  "save_to_corpus",
  "switch_model",
  "token_stats",
] as const;

/**
 * Tools whose results are private knowledge (#882; the form tools #874, which carry the sender's own records): an answer that used one is kept out of the cloud review,
 * the knowledge jobs and conversation_history, as the bot's markPrivateKnowledge does (src/handoff-context.ts).
 */
export const PRIVATE_KNOWLEDGE_TOOLS: readonly string[] = ["search_group_files", "submit_interview"];
export const privateKnowledgeTurn = (tools: readonly string[]): boolean => tools.some(name => PRIVATE_KNOWLEDGE_TOOLS.includes(name));

/**
 * Offered after the role's tools, like the bot's groupFileChatTools (src/brain.ts): not part of the bot's role lists,
 * and not in a document turn (that turn passes its own allowedTools). Only offered when the archive is bound (#882).
 */
export const GROUP_FILE_CHAT_TOOLS: readonly string[] = ["send_group_file"];

/**
 * #1333: the model files its digest of a link it read. Group-only, like the group-file chat tools; the bot has no link store.
 * Offered where web_fetch is offered, and only when the Worker has the database.
 */
export const LINK_DIGEST_TOOLS: readonly string[] = ["save_link_digest"];

/**
 * Isolated HTML->PNG card renderer for QQ group replies (only offered when the VPS sandbox broker is configured).
 */
export const CARD_IMAGE_TOOLS: readonly string[] = ["render_card_image"];

export type GroupRole = "member" | "manager" | "admin";

/** What an ordinary turn may call: the role's tools plus the group-only chat tools. */
export function turnToolNames(role: GroupRole): readonly string[] {
  return [...toolNamesFor(role), ...LINK_DIGEST_TOOLS, ...CARD_IMAGE_TOOLS, ...GROUP_FILE_CHAT_TOOLS];
}

export function toolNamesFor(role: GroupRole): readonly string[] {
  const names = role === "admin" ? [...MEMBER_TOOLS, ...ADMIN_TOOLS]
    : role === "manager" ? [...MEMBER_TOOLS, ...MANAGER_TOOLS]
    : [...MEMBER_TOOLS];
  return names.filter(name => !(LOCAL_ONLY_TOOLS as readonly string[]).includes(name));
}
