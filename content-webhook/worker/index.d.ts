export function handle(request: Request, env: Record<string, unknown>): Promise<Response>;
declare const worker: { fetch: typeof handle };
export default worker;
