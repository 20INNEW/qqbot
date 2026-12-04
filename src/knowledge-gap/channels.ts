/**
 * 知识缺口的渠道（#1201、#1694）。周榜计权和后台筛选共用这一份顺序：
 * 同一话题的 channels 按这个顺序写出，重跑结果一致。
 * 权重在 board.ts。
 */
export const GAP_CHANNELS = [
  "group_unanswered",
  "group_reask",
  "group_partial_miss",
  "web_no_answer",
  "web_partial_miss",
  "search_zero",
] as const;

export type GapChannel = (typeof GAP_CHANNELS)[number];

const ALLOWED = new Set<string>(GAP_CHANNELS);

/** 周榜 `channels` 列：已知渠道、固定顺序。空串和坏 JSON 当成没有。 */
export function parseChannels(raw: unknown): GapChannel[] {
  if (typeof raw !== "string" || raw === "") return [];
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    const present = new Set(value.filter((item): item is GapChannel => typeof item === "string" && ALLOWED.has(item)));
    return GAP_CHANNELS.filter((channel) => present.has(channel));
  } catch {
    return [];
  }
}

/** 写入周榜的 JSON。空集合是 `[]`，不是空串（空串只留给这次迁移之前的行）。 */
export function formatChannels(channels: readonly GapChannel[]): string {
  const present = new Set(channels);
  return JSON.stringify(GAP_CHANNELS.filter((channel) => present.has(channel)));
}
