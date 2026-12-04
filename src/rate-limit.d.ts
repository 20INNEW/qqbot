export const USER_WINDOW_MS: number;
export const SCOPE_WINDOW_MS: number;
export const DEFAULT_RATE_LIMIT: { readonly perUserPerMin: number; readonly globalPerHour: number; readonly maxQuestionLen: number };
export interface RateVerdict { ok: boolean; reason?: string }
export interface RateLimiter {
  peek(userId: number, isAdmin: boolean, scope: string, now: number, limits: { perUserPerMin: number; globalPerHour: number }): RateVerdict;
  commit(userId: number, isAdmin: boolean, scope: string, now: number): void;
  cancel(userId: number, isAdmin: boolean, scope: string, now: number): void;
  check(userId: number, isAdmin: boolean, scope: string, now: number, limits: { perUserPerMin: number; globalPerHour: number }): RateVerdict;
  stats(): { users: number; scopes: number };
}
export function createRateLimiter(): RateLimiter;
