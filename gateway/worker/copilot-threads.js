// #1391: CopilotKit threads read from the D1 tables the 问夹夹 already uses (agent_threads, agent_thread_turns, migration 0001).
// This file only reads. The single writer of a conversation is /api/agent/chat, reached through /api/agent/ag-ui (#1389):
// it creates the thread on a first turn, appends later turns and returns the thread id as state.jiajiaThreadId.
// A second writer here would turn one conversation into two threads.

const WEB_ID = /^[A-Za-z0-9_-]{16}$/;
/** Turns read back for one run. edge-threads.ts keeps 200; a run needs the recent ones, and the model prompt is windowed anyway. */
export const HISTORY_TURNS = 20;

/**
 * The D1 thread a run or connect belongs to, or undefined for a conversation that has none yet.
 * state.jiajiaThreadId (what the last STATE_SNAPSHOT of #1389 told the client) wins; otherwise a threadId that already
 * looks like a D1 id is used as it is, so a thread started on the 问夹夹 page can be opened here. Anything else (a UUID the
 * client invented) names no D1 thread: the first run creates one upstream and reports its id in the state.
 */
export function resolveThreadId(clientId, state) {
  const fromState = state && typeof state === "object" ? state.jiajiaThreadId : undefined;
  if (typeof fromState === "string" && fromState) return fromState;
  return typeof clientId === "string" && WEB_ID.test(clientId) ? clientId : undefined;
}

/** "mine" | "foreign" | "none". Foreign: the id is a D1 thread of another account. It is never read, written or described. */
export async function threadAccess(db, userId, id) {
  if (await db.prepare("SELECT 1 AS x FROM agent_threads WHERE user_id=? AND id=?").bind(userId, id).first()) return "mine";
  if (WEB_ID.test(id) && await db.prepare("SELECT 1 AS x FROM agent_threads WHERE id=? AND user_id<>? LIMIT 1").bind(id, userId).first()) return "foreign";
  return "none";
}

/** Oldest first. Question and answer become a user and an assistant message. */
export async function readHistory(db, userId, id, limit = HISTORY_TURNS) {
  const { results } = await db.prepare("SELECT id, question, answer FROM agent_thread_turns WHERE user_id=? AND thread_id=? ORDER BY at DESC, rowid DESC LIMIT ?").bind(userId, id, limit).all();
  return results.reverse().flatMap((t) => [
    { id: `${t.id}:q`, role: "user", content: t.question },
    { id: `${t.id}:a`, role: "assistant", content: t.answer },
  ]);
}
