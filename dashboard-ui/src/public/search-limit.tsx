import { useEffect, useRef } from 'react'
import { ApiError } from '@/api'
import { StateView } from '@/components/site/StateView'
import { report, SEARCH_RATE_LIMIT_HINT, SEARCH_RATE_LIMIT_TITLE, searchRateLimitedEvent } from './analytics'
import { usageAdmin } from './is-admin'

type Failing = { error?: ApiError; refreshError?: ApiError }
const is429 = (e: unknown) => e instanceof ApiError && e.kind === 'http' && e.status === 429

/** True when a search request got HTTP 429 (#684): a first failure or a refresh over kept results.
 * Only a non-empty `q` counts. Reports one `search_rate_limited` per limited query, with the
 * box `location` and `is_admin` only. A 429 is never "连不上" or "没找到". */
export function useSearchLimit(res: Failing, location: string, q: string): boolean {
  const limited = !!q.trim() && (is429(res.error) || is429(res.refreshError))
  const reported = useRef('')
  useEffect(() => {
    if (!limited) { reported.current = ''; return }
    if (reported.current === q) return
    reported.current = q
    report(searchRateLimitedEvent(location, usageAdmin()))
  }, [limited, q, location])
  return limited
}

export const SearchLimited = () => <StateView kind="unavailable" title={SEARCH_RATE_LIMIT_TITLE} description={SEARCH_RATE_LIMIT_HINT} />
