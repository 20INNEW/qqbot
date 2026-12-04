/**
 * #922: once a day, each cloud group's finished days get a history day object: the day's part objects 1..N (one per
 * ingested message, src/group-agent/ingest.ts) joined in sequence order into `cloud-groups/<group>/history/<day>/upto-<N>.jsonl`
 * (cloud-projection.ts historyDayKey). history_search then reads one object per day plus any later part, so it can read
 * 30 days. Write-once: a key is put only if absent, parts are never changed or deleted. A day is joined once it has ended
 * (#1001: the run is at 00:05 Asia/Shanghai, after the store day ends and before the report Workflow at 00:10); a
 * part that still arrives later is read after the object, and the next run writes a higher N.
 * #1001: the review job, the report steps and the workspace writer read these objects too (cloud-projection.ts
 * listGroupRaw).
 */
import { RAW_READ_BATCH, addDays, historyDayKey, listHistoryDays, listKeys, type RawBucket } from "../dashboard/cloud-projection.js";
import { storeDayOf } from "../dashboard/message-rules.js";
import { appendChunk, r2SegmentBucket, sha256Hex, type R2BindingLike } from "../sessions/r2-segments.js";
import { groupList } from "./ingest.js";

/**
 * Daily, 16:05 UTC (00:05 Asia/Shanghai). The store day (Melbourne) has ended by then (13:00 or 14:00 UTC), and the
 * report Workflow starts at 16:10 UTC, so the report's day is one object by the time its steps read it (#1001).
 */
export const SEAL_CRON = "5 16 * * *";
/** As far back as history_search reads (host-tools.ts HISTORY_DAYS). */
export const SEAL_DAYS = 30;

export interface SealEnv {
  SESSION_BUCKET?: R2BindingLike & RawBucket;
  CLOUD_GROUPS?: string;
}

export interface SealResult { status: "not_configured" | "done"; sealed: number; failed: number }

type Log = (event: string, data: Record<string, number | string>) => void;
const defaultLog: Log = (event, data) => console.log(JSON.stringify({ event, ...data }));

export async function sealCloudDays(env: SealEnv, now = Date.now(), log: Log = defaultLog): Promise<SealResult> {
  const binding = env.SESSION_BUCKET;
  const groups = groupList(env.CLOUD_GROUPS);
  if (!binding || !groups.length) return { status: "not_configured", sealed: 0, failed: 0 };
  const today = storeDayOf(new Date(now).toISOString());
  const from = addDays(today, -SEAL_DAYS), to = addDays(today, -1);
  const segments = r2SegmentBucket(binding);
  let sealed = 0, failed = 0;
  for (const group of groups) {
    const done = await listHistoryDays(binding, group, from, to);
    const byDay = new Map<string, Awaited<ReturnType<typeof listKeys>>>();
    for (const part of await listKeys(binding, group, from, to)) if (part.seq > 0) byDay.set(part.day, [...(byDay.get(part.day) ?? []), part]);
    for (const [day, list] of byDay) {
      list.sort((a, b) => a.seq - b.seq);
      const upto = list.at(-1)!.seq;
      if ((done.get(day)?.upto ?? 0) >= upto) continue;
      try {
        let bytes: Uint8Array = new Uint8Array();
        // A few reads at once (#1001); joined in sequence order.
        for (let i = 0; i < list.length; i += RAW_READ_BATCH) {
          const bodies = await Promise.all(list.slice(i, i + RAW_READ_BATCH).map(async part => {
            const object = await binding.get(part.key);
            if (!object) throw new Error("part missing");
            const body = new Uint8Array(await object.arrayBuffer());
            if (await sha256Hex(body) !== part.sha256) throw new Error("part checksum");
            return body;
          }));
          for (const body of bodies) bytes = appendChunk(bytes, body);
        }
        await segments.putIfAbsent(historyDayKey(group, day, upto), bytes, await sha256Hex(bytes));
        sealed++;
      } catch {
        // The parts stay readable; the next run tries this day again.
        failed++;
      }
    }
  }
  log("group_seal_days", { sealed, failed });
  return { status: "done", sealed, failed };
}
