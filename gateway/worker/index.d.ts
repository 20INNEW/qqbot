declare const worker: {
  fetch(request: Request, env: Record<string, unknown>, ctx?: { waitUntil(promise: Promise<unknown>): void }): Promise<Response>;
  scheduled(controller: { cron?: string; scheduledTime?: number }, env: Record<string, unknown>, ctx?: { waitUntil(promise: Promise<unknown>): void }): Promise<void>;
};
export default worker;
export function accessEmail(request: Request, env: Record<string, unknown>, certsFetch?: typeof fetch): Promise<string | null>;
