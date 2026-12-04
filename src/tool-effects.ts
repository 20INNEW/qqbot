export type ToolEffect = 'read' | 'external_read' | 'write' | 'unknown';

/**
 * Effect declarations live next to each tool definition and bind to the tool object's identity,
 * never to its name, description, arguments or output. Undeclared tools are 'unknown' (no replay
 * on the backup model). 'read' requires a reviewed implementation with no external request, no
 * persistent state change beyond local counters and request-local privacy markers, and no cost.
 * 'external_read' is a reviewed, idempotent lookup at an external service (search, fetch, public
 * API GET): it changes no state here or there, so repeating it on the backup model is safe; it is
 * treated like 'read' for replay.
 * 'write' is declared for reviewed tools that change state, so notices can say so accurately.
 */
const readLike = (effect: ToolEffect) => effect === 'read' || effect === 'external_read';
const declared = new WeakMap<object, { effect: ToolEffect; evidence: string }>();
export function declareToolEffect<T extends object>(tool: T, effect: Exclude<ToolEffect, 'unknown'>, evidence: string): T {
  if (declared.has(tool)) throw new Error('Tool effect already declared');
  declared.set(tool, { effect, evidence }); return tool;
}
export const toolEffectOf = (tool: object): ToolEffect => declared.get(tool)?.effect ?? 'unknown';
interface Execution { tool?: object; effect: ToolEffect; claimed: boolean; settled: boolean; failed: boolean }

/** Request-owned evidence. SDK notices alone never prove successful execution.
 * Only the registered host wrapper can claim and settle an execution. Tool
 * arguments/results cannot assign effects or clear earlier executions. */
export class ToolEffects {
  private executions: Execution[] = [];
  attempt() {
    const calls = new Map<string, Execution>();
    let closed = false;
    const notice = (id: string) => {
      if (closed) return;
      if (!calls.has(id)) {
        const record: Execution = { effect: 'unknown', claimed: false, settled: false, failed: false };
        calls.set(id, record); this.executions.push(record);
      }
    };
    return {
      notice,
      start: (id: string, effect: ToolEffect, tool?: object) => {
        if (closed) throw new Error('Tool attempt is closed');
        notice(id);
        const record = calls.get(id)!;
        // Duplicate call IDs must not overwrite a previous write or completion.
        if (record.claimed) { record.failed = true; throw new Error('Duplicate tool execution'); }
        record.claimed = true; record.effect = effect; record.tool = tool;
        return (success: boolean) => {
          if (closed || record.settled) return;
          record.settled = true; record.failed ||= !success;
        };
      },
      close: () => { closed = true; },
    };
  }
  hasCompletedRead(tool: object) {
    return this.executions.some(r => r.tool === tool && readLike(r.effect) && r.settled && !r.failed);
  }
  snapshot() {
    const records = this.executions;
    const effects = records.some(r => r.effect === 'unknown') ? 'unknown'
      : records.some(r => r.effect === 'write') ? 'write' : records.length ? 'read' : 'none';
    const pending = records.filter(r => !r.settled).length;
    const failed = records.some(r => r.failed);
    return { effects, pending, failed, started: records.length, writes: records.filter(r => r.effect === 'write').length,
      completedReads: records.filter(r => readLike(r.effect) && r.settled && !r.failed).length,
      replayAllowed: !pending && !failed && (effects === 'none' || effects === 'read') };
  }
}
