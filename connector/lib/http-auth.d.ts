export function validKeys(env: Record<string, unknown>): string[];
export function authorized(request: Request, keys: readonly string[]): Promise<boolean>;
