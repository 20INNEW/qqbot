/** Safe categories only. Call the envelope adapter at SDK boundaries, never on answer/tool text. */
export type ErrorCategory = 'quota' | 'rate_limit' | 'overload' | 'service' | 'authentication' | 'context' | 'cancelled' | 'provider_unknown' | 'quota_state';
export class ProviderError extends Error {
  constructor(readonly category: ErrorCategory, readonly quotaWindows?: Record<string, number | null>) { super(`provider_${category}`); this.name = 'ProviderError'; }
}
export function sdkErrorEnvelope(message: { role?: string; stopReason?: string; errorMessage?: unknown; provider?: string }): ProviderError | undefined {
  if (message.role !== 'assistant' || message.stopReason !== 'error') return;
  const text = typeof message.errorMessage === 'string' ? message.errorMessage : '';
  let category: ErrorCategory = 'provider_unknown';
  // Order matters: transport/upstream failures are checked before the broad cancel/context words,
  // so "503 context deadline exceeded" or "upstream aborted: 502" stay service errors (#69).
  // Official adapter serializes safe categories before SDK sessions/telemetry see errors.
  const safe = message.provider === 'anthropic-official'
    ? /^provider_(quota|rate_limit|overload|service|authentication|context|cancelled|provider_unknown)$/.exec(text) : null;
  if (safe) category = safe[1] as ErrorCategory;
  else if (/auth|credential|api.?key|\b401\b|\b403\b/i.test(text)) category = 'authentication';
  else if (/usage[ _.-]limit|quota|insufficient_quota/i.test(text)) category = 'quota';
  else if (/\b429\b|rate.?limit|too many requests/i.test(text)) category = 'rate_limit';
  else if (/\boverloaded\b|\boverload\b|\b529\b/i.test(text)) category = 'overload';
  else if (/\b(?:500|502|503|504)\b|service unavailable|internal server error|bad gateway|\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT)\b|fetch failed|network error|socket hang up|connection error|timed out|\bterminated\b|stream disconnected/i.test(text)) category = 'service';
  else if (/cancel|abort/i.test(text)) category = 'cancelled';
  else if (/context|token.limit|maximum.*tokens/i.test(text)) category = 'context';
  let windows: Record<string, number | null> | undefined;
  return new ProviderError(category, windows);
}
/** SDK auth resolution can throw before producing an assistant error envelope. */
export function sdkSetupError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  const message = error instanceof Error ? error.message : '';
  if (/^(?:ANTHROPIC_AUTH_UNAVAILABLE:|No API key found)/.test(message)) return new ProviderError('authentication');
  // Our own adapters' "request failed or returned no answer" is a failed request, not a refusal (#69).
  if (/^PROVIDER_REQUEST_FAILED:/.test(message)) return new ProviderError('service');
  return new ProviderError('provider_unknown');
}
