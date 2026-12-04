export type RepeatDecision = { triggered: boolean; deleteIds: number[]; warn: boolean };
type Call = (action: string, params: any) => Promise<any>;
export function repeatMaterial(message: unknown): string | null;
export class RepeatStreaks {
  constructor(groups: readonly number[] | ((group: number) => boolean), keyOf?: (message: unknown) => string | null);
  observe(ev: any): RepeatDecision;
}
export function moderateRepeats(decision: RepeatDecision, groupId: number, call: Call, report: (id: number, error?: unknown) => void): Promise<void>;
export function withdrawRepeats(ids: number[], call: Call, report: (id: number, error?: unknown) => void): Promise<void>;
