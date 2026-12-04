/**
 * The request budget and provider failure classes, without the bot's runtime (#723): the group
 * Durable Object imports this module, so it must not read files or use Node-only APIs.
 */
import { ProviderError } from './provider-error.js';

export interface QueuePolicy { maxWaiting: number; perUserWaiting: number; waitMs: number; progressMs: number; totalMs: number; failures: number; cooldownMs: number; fallbackMinMs: number }
/** totalMs is a ceiling for protected groups: other members queue behind the active request,
 * so it is deliberately shorter than brain.timeoutMs. */
export const initialPolicy: Readonly<QueuePolicy> = Object.freeze({ maxWaiting: 3, perUserWaiting: 1, waitMs: 30_000, progressMs: 20_000, totalMs: 90_000, failures: 2, cooldownMs: 30_000, fallbackMinMs: 15_000 });
/** A backup attempt needs this much of the request budget left to be worth starting (#72):
 * fallbackMinMs, but at most a quarter of the total so short standalone budgets still allow one. */
export const fallbackFloorMs = (policy: QueuePolicy) => Math.min(policy.fallbackMinMs, Math.floor(policy.totalMs / 4));
/**
 * The most a turn waits for a model's first output (#1146): the model's own allowance, never below the idle limit
 * (progressMs) and never so long that the backup loses its floor. Used by the group Durable Object and brain.ts.
 */
export const firstProgressMsFor = (policy: QueuePolicy, modelMs: number = policy.progressMs): number =>
  Math.max(policy.progressMs, Math.min(modelMs, policy.totalMs - fallbackFloorMs(policy)));
export type Failure = 'quota' | 'rate_limit' | 'overload' | 'service' | 'no_progress' | 'authentication';
/** Never inspect arbitrary exceptions, normal assistant answers, or tool content. */
export function providerFailure(error: unknown): Failure | undefined {
  if (!(error instanceof ProviderError)) return;
  if (['quota', 'rate_limit', 'overload', 'service', 'authentication'].includes(error.category)) return error.category as Failure;
  // An unusable quota state only means the primary cannot be admitted safely (#47).
  if (error.category === 'quota_state') return 'service';
  // context (the backup window is smaller), cancelled, and provider_unknown stay with the primary:
  // provider_unknown includes a model's own refusal delivered as an error, and a refusal must never
  // be "shopped" to another model. Recognisable transport failures are classified as service (#69).
}
