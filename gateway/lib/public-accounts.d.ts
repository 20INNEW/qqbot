export function redactPublicAccounts(text: string): string;
export function redactDigest<T>(digest: T): T;
export function outsideProtected(text: string, f: (part: string) => string): string;
