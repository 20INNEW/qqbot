/**
 * #334: the one pseudonym allocator for the dashboard store, the D1 table dashboard_pseudonyms (0014).
 * The group Worker assigns through it on ingest (src/group-agent/ingest.ts). On a staging bot with
 * QQBOT_CLOUD_STORE=1 the bot assigns through it as well and keeps pseudonyms.json only as a cache
 * (src/dashboard/cloud-store.ts), so two writers can never hand out the same 群友N.
 * No Node or config imports: the Worker bundles this file.
 */
import type { SqlDb } from "../db/sql.js";

/** New pseudonyms take one statement each: D1 runs statements one at a time, and seq is UNIQUE. */
export const ASSIGN_PSEUDONYM = `INSERT INTO dashboard_pseudonyms (hash, seq)
  SELECT ?, max(coalesce((SELECT max(seq) FROM dashboard_pseudonyms), 0) + 1,
                 coalesce(CAST((SELECT value FROM kv_state WHERE namespace = 'dashboard_pseudonym' AND key = 'next_seq_floor') AS INTEGER), 1))
  WHERE NOT EXISTS (SELECT 1 FROM dashboard_pseudonyms WHERE hash = ?)
  ON CONFLICT DO NOTHING`;
export const READ_PSEUDONYM = "SELECT seq FROM dashboard_pseudonyms WHERE hash = ?";

/** The sequence number of this pseudonym hash: the existing one, or a new one from a single atomic statement. */
export async function d1PseudonymSeq(sql: SqlDb, hash: string): Promise<number> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const found = await sql.prepare(READ_PSEUDONYM).bind(hash).first<{ seq: number }>();
    if (found) return Number(found.seq);
    await sql.prepare(ASSIGN_PSEUDONYM).bind(hash, hash).run();
  }
  throw new Error("pseudonym not assigned");
}
