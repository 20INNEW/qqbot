type Call = (action: string, params: any) => Promise<any>;
export function directFortuneRequest(text: string): boolean;
export const FORTUNE_NOTICE: string;
export function fortuneCandidate(ev: any, selfId: number): { replyId: string | null } | undefined;
export function quotesBot(ev: any, selfId: number, replyId: string, call: Call): Promise<boolean>;
export function muteFortuneTeller(ev: any, selfId: number, opts: { protectedUser?: boolean; call: Call; beforeBan?: () => unknown }): Promise<string>;
export function fortuneNotice(groupId: number, call: Call): Promise<'ok' | 'failed' | 'unknown'>;
