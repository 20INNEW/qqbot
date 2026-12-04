export type BindEnvironment = 'production' | 'staging';
export type ParsedBindMessage = { kind: 'bind'; code: string; source: BindEnvironment } | { kind: 'confirm' };

export const STAGING_BIND_PREFIX: string;
export const BIND_ALPHABET: string;
export function isBindCode(s: string): boolean;
export function parseBindMessage(text: unknown): ParsedBindMessage | null;
export function plainBindText(event: unknown): string | null;
export function cloudBindingEnabled(value: unknown, environment: unknown): boolean;
export const BIND_REPLIES: Readonly<{
  expired: string; qqTaken: string; lookupFailed: string; notMember: string; confirmTimeout: string; already: string; bound: string;
}>;
export function bindPrompt(maskedEmail: string): string;
export function isBindReply(text: unknown): boolean;
export function bindReplyKind(text: string): 'done' | 'waiting' | 'refused';
