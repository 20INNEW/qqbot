// No Node imports: the Worker's admin entry route (gateway/worker/admin-entries-route.js) parses with this too.
const STATUSES = ['draft', 'published', 'hidden'] as const;
type EntryStatus = typeof STATUSES[number];

export interface AdminEntryQuery { status?: EntryStatus; q?: string; pending: boolean; page?: number; pageSize?: number }
const ADMIN_LIST_KEYS = new Set(['status', 'q', 'pending', 'page', 'pageSize']);
/**
 * GET /api/entries (#729). `q` matches the title; `pending=1` keeps entries with an update waiting.
 * Without `page` and `pageSize` every match is returned, as before; the Worker parses the same way.
 */
export function parseAdminEntryQuery(params: URLSearchParams): AdminEntryQuery | undefined {
  for (const k of params.keys()) if (!ADMIN_LIST_KEYS.has(k) || params.getAll(k).length !== 1) return undefined;
  const status = params.get('status'), q = params.get('q'), pending = params.get('pending');
  if (status !== null && !(STATUSES as readonly string[]).includes(status)) return undefined;
  if (q !== null && (!q.trim() || [...q].length > 80)) return undefined;
  if (pending !== null && pending !== '1') return undefined;
  const paged = params.has('page') || params.has('pageSize');
  const page = Number(params.get('page') ?? 1), pageSize = Number(params.get('pageSize') ?? 20);
  if (paged && (!Number.isSafeInteger(page) || page < 1 || page > 10000 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50)) return undefined;
  return { ...(status ? { status: status as EntryStatus } : {}), ...(q ? { q: q.trim() } : {}), pending: pending === '1', ...(paged ? { page, pageSize } : {}) };
}
