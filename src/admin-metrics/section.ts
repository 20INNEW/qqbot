import type { SqlDb } from '../db/sql.js';
import type { MetricRange } from './range.js';

/** One `section` of GET /api/admin/metrics. The route adds the envelope around `load`. */
export interface MetricSection {
  id: string;
  /** Account tables. The route returns 404 when this is set and accounts are not at the edge (#1088). */
  accounts?: boolean;
  load(sql: SqlDb, range: MetricRange, opts?: { guestDaily: number }): Promise<object>;
}
