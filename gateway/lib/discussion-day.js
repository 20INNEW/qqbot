// Community submission quotas reset at midnight in Beijing, not UTC.
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

export function beijingDay(timestamp) {
  return new Date(Date.parse(timestamp) + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}
