/**
 * Download failures are stored and logged as a short code (#666).
 * A value that is not a code is dropped: names, group ids, QQ numbers, URLs, tokens and file text never qualify.
 */
const CODE = /^[a-z][a-z0-9_]{0,40}$/;
const TIMEOUT_ERRNO = new Set(['ETIMEDOUT', 'ABORT_ERR', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

function asCode(value: unknown): string | undefined {
  return typeof value === 'string' && CODE.test(value) ? value : undefined;
}

function httpStatus(error: { status?: unknown; statusCode?: unknown; message?: unknown }): number | undefined {
  for (const value of [error.status, error.statusCode]) {
    const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d{3}$/.test(value) ? Number(value) : undefined;
    if (n !== undefined && n >= 400 && n <= 599) return n;
  }
  if (typeof error.message === 'string') {
    const match = /^HTTP (\d{3})$/.exec(error.message);
    if (match) {
      const n = Number(match[1]);
      if (n >= 400 && n <= 599) return n;
    }
  }
  return undefined;
}

function errno(value: unknown): string | undefined {
  return typeof value === 'string' && (/^E[A-Z0-9_]{2,30}$/.test(value) || /^UND_ERR_[A-Z0-9_]{2,40}$/.test(value) || value === 'ABORT_ERR') ? value : undefined;
}

/** Code already stored on a row. Anything else becomes `unknown` and the original text is not shown. */
export function publicGroupFileErrorCode(value: unknown): string {
  return asCode(value) ?? 'unknown';
}

/**
 * Code for a failed download. An abort/TimeoutError is `timeout`, then a code NapCat or the gateway put on the error
 * (kept even if the signal aborted afterwards, e.g. during retry backoff), then `aborted` as timeout, then an HTTP status,
 * then timeout / network. Anything else is `download_failed`.
 */
export function groupFileDownloadErrorCode(error: unknown, aborted = false): string {
  if (!error || typeof error !== 'object') return aborted ? 'timeout' : 'download_failed';
  const e = error as { name?: unknown; message?: unknown; code?: unknown; error?: unknown; status?: unknown; statusCode?: unknown; data?: { error?: unknown }; cause?: { name?: unknown; code?: unknown } };
  if (e.name === 'TimeoutError' || e.name === 'AbortError' || e.cause?.name === 'TimeoutError' || e.cause?.name === 'AbortError') return 'timeout';
  const passed = asCode(e.code) ?? asCode(e.error) ?? asCode(e.data?.error) ?? asCode(e.message);
  if (passed) return passed;
  if (aborted) return 'timeout';
  const status = httpStatus(e);
  if (status !== undefined) return `http_${status}`;
  const code = errno(e.code) ?? errno(e.cause?.code);
  if (code && TIMEOUT_ERRNO.has(code)) return 'timeout';
  if (code) return 'network';
  if (e.message === 'fetch failed' || (e.name === 'TypeError' && typeof e.message === 'string' && /fetch|network/i.test(e.message))) return 'network';
  return 'download_failed';
}
