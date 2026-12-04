/**
 * The per-day rollup behind session_daily_stats_by_group (#541, #704, #887, #1275). One copy: the origin
 * (src/sessions/daily-stats.ts) and the group Worker (src/group-agent/daily-stats-job.ts) both call it.
 * Days are Melbourne store days, the same calendar as dayKeyOf (src/dashboard/store.ts) and DAY_ZONE.
 * Do not switch this to the report zone.
 */
import { createHash } from "node:crypto";
import { clusterDay } from "../dashboard/topic-clusters.js";
import { storeDayOf } from "../dashboard/message-rules.js";
import { DAY_TOPICS, TOPIC_TOKENS, type DailyRow } from "./daily-stats-row.js";

/** What rollupDay reads. The dashboard's DashMessage is this shape. */
export interface RollupMessage {
  id: string;
  t: string;
  role: "user" | "bot";
  speaker: string;
  text: string;
  /** The message's group; rows are split by it (#1275). Absent: the group is unknown and the row's key is ''. */
  groupId?: number;
}

/** sha256 of the day's sorted message ids. An unchanged day is not rewritten. */
export function sourceSig(ids: readonly string[]): string {
  return createHash("sha256").update([...ids].sort().join("\n")).digest("hex");
}

/**
 * The opaque key of a group in a day row (#1275): 16 hex of sha256, never the group id (D1 holds no group id,
 * gateway/migrations/0068). A hash of a small number is guessable; it is a label, not a secret.
 */
export function groupKey(groupId: number | undefined | null): string {
  if (groupId == null) return "";
  let key = groupKeys.get(groupId);
  if (key === undefined) groupKeys.set(groupId, key = createHash("sha256").update(`daily-stats-group:${groupId}`).digest("hex").slice(0, 16));
  return key;
}
const groupKeys = new Map<number, string>();

/** First id wins, as sessionDashMessages does. */
export function dedupeById<T extends { id: string }>(items: readonly T[]): T[] {
  const out = new Map<string, T>();
  for (const item of items) if (!out.has(item.id)) out.set(item.id, item);
  return [...out.values()];
}

/** One (day, group) row from that group's dashboard messages of the day. `group` is a groupKey. */
export function rollupDay(day: string, messages: readonly RollupMessage[], now = Date.now(), group = ""): DailyRow {
  let userCount = 0, botCount = 0, minT = "", maxT = "";
  const speakers = new Set<string>();
  const users: RollupMessage[] = [];
  for (const m of messages) {
    if (!minT || m.t < minT) minT = m.t;
    if (!maxT || m.t > maxT) maxT = m.t;
    if (m.role === "user") { userCount++; speakers.add(m.speaker); users.push(m); } else botCount++;
  }
  users.sort((a, b) => a.t.localeCompare(b.t) || a.id.localeCompare(b.id));
  const topics = clusterDay(users)
    .map((c, i) => ({ c, i }))
    .sort((a, b) => b.c.count - a.c.count || a.i - b.i)
    .slice(0, DAY_TOPICS)
    .map(({ c }) => ({ sample: c.sample, count: c.count, tokens: [...c.tokens].slice(0, TOPIC_TOKENS) }));
  return {
    day, group, userCount, botCount, minT, maxT,
    speakers: [...speakers].sort(),
    topics,
    sourceSig: sourceSig(messages.map((m) => m.id)),
    rolledAt: new Date(now).toISOString(),
  };
}

/** Rows for every Melbourne store day and group present in `messages`, oldest day first. Nothing for an empty day or group. */
export function rollupMessages(messages: readonly RollupMessage[], now = Date.now()): DailyRow[] {
  const byKey = new Map<string, { day: string; group: string; list: RollupMessage[] }>();
  for (const m of messages) {
    const day = storeDayOf(m.t);
    if (day === "invalid") continue;
    const group = groupKey(m.groupId);
    const key = `${day}|${group}`;
    let hit = byKey.get(key);
    if (!hit) byKey.set(key, hit = { day, group, list: [] });
    hit.list.push(m);
  }
  return [...byKey.values()]
    .sort((a, b) => a.day.localeCompare(b.day) || a.group.localeCompare(b.group))
    .map(({ day, group, list }) => rollupDay(day, list, now, group));
}
