/** 队列级硬超时：单条任务（含会话创建等非 LLM 环节）卡死时强制放弃，不堵后续队列。
 *  300s：brain LLM 超时 180s（config.json），但多轮工具调用（搜索/抓取）时间累加在 LLM 超时之外，
 *  150s 会误杀 gpt6+多轮搜索的长任务（2026-09-05 事故），留双倍余量。群 DO 也用这个值（#885）。 */
export const TASK_HARD_TIMEOUT_MS = 300_000;
/** Tasks past their hard deadline whose work has not settled yet (shown in /health, #71). */
let overdue = 0;
export const overdueTasks = () => overdue;

/** Deadline revokes authority, but settlement alone releases execution capacity. */
export async function runWithDeadline(task: () => Promise<void>, timeoutMs: number, revoke: () => void): Promise<void> {
  let late = false;
  const timer = setTimeout(() => { late = true; overdue++; revoke(); }, timeoutMs);
  try { await task(); } finally { clearTimeout(timer); if (late) overdue--; }
}
