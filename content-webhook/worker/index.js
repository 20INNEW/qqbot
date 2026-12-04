// Receiver for the blog deployment webhook (#323; production since #1032).
// Verify the same HMAC as the origin, enqueue the trusted event, return. No announcement work here.
// Secret VERCEL_WEBHOOK_SECRET is set in each Worker's console. Each environment writes to its own Queue.
import { MAX_BODY, WEBHOOK_PATH, encodeQueueMessage, parseEvent, verifyVercelSignature } from '../lib/contract.js';

const ENVIRONMENTS = new Set(['staging', 'production']);

const json = (status, reason) => new Response(JSON.stringify({ status: reason }), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

export async function handle(request, env) {
  const url = new URL(request.url);
  if (url.pathname !== WEBHOOK_PATH) return json(404, 'not_found');
  if (request.method !== 'POST') return json(405, 'method_not_allowed');
  // ENVIRONMENT comes from wrangler.jsonc: staging at the top level, production in env.production. Anything else
  // (a preview, a copy deployed without --env) is not configured.
  if (!ENVIRONMENTS.has(env?.ENVIRONMENT) || !env.VERCEL_WEBHOOK_SECRET || !env.CONTENT_EVENTS) return json(503, 'not_configured');
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(type) || request.headers.get('content-encoding')) return json(415, 'unsupported_media_type');
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY)) return json(413, 'body_too_large');
  let raw;
  try { raw = new Uint8Array(await request.arrayBuffer()); } catch { return json(400, 'malformed_event'); }
  if (raw.byteLength > MAX_BODY) return json(413, 'body_too_large');
  const signature = request.headers.get('x-vercel-signature');
  if (!(await verifyVercelSignature(raw, signature, env.VERCEL_WEBHOOK_SECRET))) return json(401, 'invalid_signature');
  let event;
  try { event = parseEvent(raw, () => {}); } catch { return json(400, 'malformed_event'); }
  if (!event) return json(200, 'ignored');
  try {
    // text, not json: a pull consumer would otherwise see base64.
    await env.CONTENT_EVENTS.send(encodeQueueMessage(event), { contentType: 'text' });
  } catch {
    return json(503, 'persistence_unavailable');
  }
  return json(202, 'received');
}

export default { fetch: handle };
