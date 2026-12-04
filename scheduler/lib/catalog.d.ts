export const CRONS: readonly string[];
export const MEMBER_REFRESH: { readonly id: string; readonly cron: string };
export function productionAllowed(env?: { ENVIRONMENT?: string; ALLOW_PRODUCTION?: string }): boolean;
