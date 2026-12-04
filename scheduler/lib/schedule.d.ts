export function handleFetch(request: Request, env: Record<string, unknown>): Promise<Response>;
export function handleScheduled(event: { cron?: string; scheduledTime?: number }, env: Record<string, unknown>): Promise<unknown>;
