export function sendAlert(
  env: Record<string, unknown>,
  params: { kind: "daily" | "weekly"; from: string; to: string },
  outcome: { disposition?: string; runStatus?: string; reason?: string; step?: string; last?: string; skipped?: boolean },
  fetchImpl?: typeof fetch,
  now?: Date | number,
): Promise<boolean>;
