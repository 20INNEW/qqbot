// Blog deployment webhook contract (#323). The webhook Workers, the group Worker's queue consumer and the
// bot's local listener share this file. Message shape and ack
export const WEBHOOK_PATH = '/webhooks/vercel/content';
export const BLOG_PROJECT = 'prj_pbIwmFcnzyDwNP4SgE3CNDmetglh';
export const BLOG_TEAM = 'team_PG8Be7cArf95mxh7CD6D1mjJ';
export const MAX_BODY = 64 * 1024;
export const MESSAGE_VERSION = 1;
const identifier = (s) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(s);
const EVENT_KEYS = 'createdAt,deployment,environment,id,project,team,type';

export function parseEvent(raw, ignored = () => {}) {
  const e = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  if (!e || typeof e !== 'object' || !identifier(e.id) || !Number.isSafeInteger(e.createdAt) || e.createdAt <= 0 || typeof e.type !== 'string') throw new Error('malformed event');
  // promoted is documented as production traffic ready, including automatic promotion.
  // Unlike ready/succeeded its documented payload has NO required target/state field.
  if (e.type !== 'deployment.promoted') { ignored('ignored_event_type'); return null; }
  const p = e.payload;
  if (!p || !identifier(p.team?.id) || !identifier(p.project?.id) || !identifier(p.deployment?.id)) throw new Error('incomplete scope');
  if (p.project.id !== BLOG_PROJECT) { ignored('ignored_project'); return null; }
  if (p.team.id !== BLOG_TEAM) { ignored('ignored_team'); return null; }
  if (!identifier(p.user?.id) || typeof p.deployment.name !== 'string' || !p.deployment.name || typeof p.deployment.url !== 'string' || !/^[a-z0-9.-]+\.vercel\.app$/.test(p.deployment.url)) throw new Error('incomplete deployment metadata');
  for (const target of [p.target, p.deployment.target]) if (target !== undefined && target !== 'production') { ignored('ignored_environment'); return null; }
  for (const state of [p.deployment.readyState, p.deployment.state]) if (state !== undefined && state !== 'READY') { ignored('ignored_state'); return null; }
  if (p.deployment.customEnvironmentId != null) { ignored('ignored_environment'); return null; }
  return { id: e.id, deployment: p.deployment.id, project: p.project.id, team: p.team.id, type: e.type, environment: 'production', createdAt: e.createdAt };
}

export function trustedScope(e) {
  return !!e && e.type === 'deployment.promoted' && e.environment === 'production' && e.project === BLOG_PROJECT && e.team === BLOG_TEAM && identifier(e.id) && identifier(e.deployment);
}

/** Same accept/reject rules as the origin's sync HMAC: raw body, SHA-1, lowercase hex. */
export async function verifyVercelSignature(raw, signature, secret) {
  if (!secret || typeof signature !== 'string' || !/^[a-f0-9]{40}$/.test(signature)) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, raw));
  const given = new Uint8Array(mac.length);
  for (let i = 0; i < mac.length; i++) given[i] = Number.parseInt(signature.slice(i * 2, i * 2 + 2), 16);
  // Hash both to a fixed size, then compare every byte. Length is already fixed by the hex check.
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', mac),
    crypto.subtle.digest('SHA-256', given),
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

export function encodeQueueMessage(event) {
  const text = JSON.stringify({
    v: MESSAGE_VERSION,
    event: {
      id: event?.id,
      deployment: event?.deployment,
      project: event?.project,
      team: event?.team,
      type: event?.type,
      environment: event?.environment,
      createdAt: event?.createdAt,
    },
  });
  if (!decodeQueueMessage(text)) throw new Error('scope rejected');
  return text;
}

export function decodeQueueMessage(text) {
  if (typeof text !== 'string' || text.length === 0 || text.length > 4096) return null;
  let msg;
  try { msg = JSON.parse(text); } catch { return null; }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || Object.keys(msg).length !== 2 || msg.v !== MESSAGE_VERSION) return null;
  const e = msg.event;
  if (!e || typeof e !== 'object' || Array.isArray(e) || Object.keys(e).sort().join(',') !== EVENT_KEYS) return null;
  if (!Number.isSafeInteger(e.createdAt) || e.createdAt <= 0 || !trustedScope(e)) return null;
  return { id: e.id, deployment: e.deployment, project: e.project, team: e.team, type: e.type, environment: e.environment, createdAt: e.createdAt };
}
