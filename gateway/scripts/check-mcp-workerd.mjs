// #1186: runs the real Worker on wrangler's local workerd and talks to /mcp over HTTP. Node tests with a fake
// fetch miss runtime differences (CONTRIBUTING.md「验证与结果记录」, #388); this one does not. Synthetic config only,
// no account, no remote resources. Usage: node scripts/check-mcp-workerd.mjs   (from gateway/)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root, startLocalWorker } from './local-workerd.mjs';
import { ACCOUNT_VARS, accountSeed } from './mcp-synthetic.mjs';
import { NO_PUBLISHED_INTERVIEW_HINT, zeroResultsMessage } from '../lib/interview-catalog.js';

const MODERN = '2026-07-28';
const LEGACY = '2025-11-25';
// #1534：和生产一样不设 MCP_TRIAL_VERSIONS，只认兼容清单。
const { default: COMPAT } = await import('../vendor/jiajia-mcp/compat.json', { with: { type: 'json' } });
const { default: INSTRUCTIONS } = await import('../vendor/jiajia-mcp/instructions.json', { with: { type: 'json' } });
// A synthetic account and key, inserted only into the temp local D1 below. The key is never a real one.
const KEY = `jj_${'k'.repeat(43)}`;
const keyHash = crypto.createHash('sha256').update(KEY).digest('hex');

const TOKEN = 'jjo_synthetic-local-check-token';

const worker = await startLocalWorker({
  name: 'mcp-local-check',
  entry: `export { default } from ${JSON.stringify(path.join(root, 'worker/index.js'))};\n`,
  vars: {
    ALLOWED_HOSTS: '127.0.0.1', MCP_ENABLED: '1',
    // #1296: /mcp has no anonymous layer, so a synthetic key must exist in the local D1.
    ...ACCOUNT_VARS,
  },
  minuteLimit: 60,
  // The real migrations plus one synthetic topic, so tools/call runs the tool layer on workerd too. #1297: /mcp has no
  // anonymous tier, so the seed also holds one synthetic OAuth grant and access token (only the SHA-256 is stored,
  // same as hashToken in worker/mcp-oauth.js).
  seed: [
    "INSERT INTO kv_state(namespace, key, value, updated_at) VALUES ('projection', 'public_enabled', '1', '2026-10-01T00:00:00.000Z');",
    ...accountSeed({ userId: 'workerd-check-user', email: 'check@example.org', clientId: 'local-check', grantId: 'local-grant', token: TOKEN }),
    `INSERT INTO mcp_account_keys(id, user_id, key_hash, label, prefix, created_at) VALUES ('0123456789abcdef', 'workerd-check-user', '${keyHash}', 'check', 'jj_kkkk…kkkk', '2026-10-01T00:00:00.000Z');`,
    "INSERT INTO topic_nodes(id, name, intro, parent_id, position, created_at, updated_at) VALUES ('cache', '缓存', '缓存设计', NULL, 0, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');",
  ].join('\n'),
});

const endpoint = `${worker.base}/mcp`;
const meta = { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientInfo': { name: 'workerd-check', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} };
async function call(method, params = {}, { version = MODERN, headers = {}, auth = `Bearer ${KEY}` } = {}) {
  const modern = version === MODERN;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: Object.fromEntries(Object.entries({
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
      ...(method === 'initialize' ? {} : { 'mcp-protocol-version': version }),
      ...(modern ? { 'mcp-method': method, ...(params.name ? { 'mcp-name': params.name } : {}) } : {}),
      ...(auth ? { authorization: auth } : {}),
      ...headers,
    }).filter(([, value]) => value !== undefined)),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: modern ? { ...params, _meta: meta } : params }),
  });
  return { status: res.status, www: res.headers.get('www-authenticate') ?? '', body: await res.json() };
}

try {
  // #1619: the skill markdown is a text module. A missing loader fails the bundle and wrangler dev never answers
  // (the ready probe used to hang until the job was cancelled). These reads also fail if workerd rejects the
  // file: URL and the text-module fallback does not run. Each fetch is bounded so a stuck isolate fails the step.
  const skillOnDisk = readFileSync(new URL('../../skills/jiajia/SKILL.md', import.meta.url), 'utf8');
  const skillGet = async (pathname) => {
    const res = await fetch(`${worker.base}${pathname}`, { signal: AbortSignal.timeout(10_000) });
    return { status: res.status, type: res.headers.get('content-type') ?? '', body: Buffer.from(await res.arrayBuffer()) };
  };
  const skillFile = await skillGet('/.well-known/agent-skills/jiajia/SKILL.md');
  assert.equal(skillFile.status, 200);
  assert.match(skillFile.type, /^text\/markdown/);
  assert.equal(skillFile.body.toString('utf8'), skillOnDisk);
  const skillIndex = await skillGet('/.well-known/agent-skills/index.json');
  assert.equal(skillIndex.status, 200);
  const published = JSON.parse(skillIndex.body.toString('utf8')).skills[0];
  assert.equal(published.digest, `sha256:${crypto.createHash('sha256').update(skillOnDisk).digest('hex')}`);
  const skillZip = await skillGet('/.well-known/agent-skills/jiajia.zip');
  assert.equal(skillZip.status, 200);
  assert.match(skillZip.type, /^application\/zip/);
  assert.equal(skillZip.body.subarray(0, 2).toString('latin1'), 'PK');
  assert.ok(skillZip.body.includes(Buffer.from(skillOnDisk)));

  // No credential, or a bad one: 401 with a WWW-Authenticate that points at the resource metadata, never an anonymous answer.
  for (const auth of [null, 'Bearer jjo_not-a-real-token', 'Bearer nope', `Bearer jj_${'z'.repeat(43)}`]) {
    const denied = await call('initialize', { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: 'workerd-check', version: '1' } }, { version: LEGACY, auth });
    assert.equal(denied.status, 401);
    assert.equal(denied.body.error.code, -32001);
    assert.equal(denied.body.result, undefined);
    assert.match(denied.www, /^Bearer /);
    assert.match(denied.www, /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource/);
  }

  // #1188: a Streamable HTTP client's SSE GET is still the endpoint's 405, never the introduction page.
  const sse = await fetch(endpoint, { headers: { accept: 'text/event-stream', authorization: `Bearer ${KEY}` } });
  assert.equal(sse.status, 405);
  assert.equal(sse.headers.get('allow'), 'POST');
  assert.match(sse.headers.get('vary') ?? '', /\bAccept\b/);
  await sse.body?.cancel();

  // The OAuth access token resolves to the same account as the key: same tool list.
  assert.equal((await call('tools/list', {}, { auth: `Bearer ${TOKEN}` })).body.result.tools.length, 10);
  const init = await call('initialize', { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: 'workerd-check', version: '1' } }, { version: LEGACY });
  assert.equal(init.body.result.protocolVersion, LEGACY);
  assert.equal(init.body.result.instructions, INSTRUCTIONS.instructions);
  const discover = await call('server/discover');
  assert.equal(discover.body.result.resultType, 'complete');
  assert.equal(discover.body.result.instructions, INSTRUCTIONS.instructions);
  assert.deepEqual(discover.body.result.supportedVersions, COMPAT.protocolVersions);
  assert.deepEqual(discover.body.result.capabilities.extensions['io.modelcontextprotocol/skills'], {});
  assert.equal(init.body.result.capabilities.extensions['io.modelcontextprotocol/skills'].directoryRead, undefined);
  const skills = await call('skills/list');
  assert.equal(skills.status, 200);
  const skill = skills.body.result.skills[0];
  assert.equal(skill.resources[0].digest, published.digest);
  assert.equal(skill.resources[0].size, Buffer.byteLength(skillOnDisk));
  const skillRead = await call('resources/read', { uri: skill.uri });
  assert.equal(skillRead.body.result.contents[0].text, skillOnDisk);
  const missingSkill = await call('skills/get', { uri: 'skill://other/SKILL.md' });
  assert.equal(missingSkill.body.error.code, -32602);
  const listed = (await call('tools/list')).body.result.tools;
  assert.equal(listed.length, 10);
  // This seed publishes no interviews, so get_interview says to search first (#1697).
  const interviewTool = listed.find((tool) => tool.name === 'get_interview');
  assert.ok(interviewTool.description.includes(NO_PUBLISHED_INTERVIEW_HINT));
  assert.equal((await call('tools/list', {}, { version: LEGACY })).body.result.tools.length, 10);
  assert.equal((await call('prompts/list')).body.result.prompts.length, 2);
  assert.equal((await call('prompts/get', { name: 'deep_dive', arguments: { question: '缓存' } })).body.result.messages.length, 1);
  const mismatch = await call('tools/list', {}, { headers: { 'mcp-method': 'prompts/list' } });
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.body.error.code, -32020);
  // The tool layer on workerd: a read through the site's own route, zero results, and a structured not_found.
  // Each call first passes the quota (HMAC client id, MCP_LIMIT, the daily upsert on D1); any failure there is unavailable.
  const topics = (await call('tools/call', { name: 'list_topics', arguments: {} })).body.result;
  assert.equal(topics.isError, false, JSON.stringify(topics));
  assert.deepEqual(topics.structuredContent.topics.map((t) => t.id), ['cache']);
  const none = (await call('tools/call', { name: 'search', arguments: { query: '不存在的词' } })).body.result;
  assert.equal(none.isError, false, JSON.stringify(none));
  // Same empty catalog: the zero-result message uses the hint and does not point at get_interview.
  assert.equal(none.structuredContent.zeroResults.message, zeroResultsMessage(true));
  assert.equal(none.structuredContent.zeroResults.suggestions.some((item) => item.includes('get_interview')), false);
  const missing = (await call('tools/call', { name: 'get_answer', arguments: { id: 'nope' } })).body.result;
  assert.equal(missing.structuredContent.error.code, 'not_found');
  // #1582: Client ID Metadata Documents on workerd. The flag is advertised; a URL client_id the SSRF rules refuse is the
  // error page without a fetch; one that passes them but cannot be fetched here (no network for a synthetic name) is the
  // same error page, never a 500, so the fetch options (redirect: "manual", AbortSignal.timeout) do not throw on workerd.
  const asMeta = await (await fetch(`${worker.base}/.well-known/oauth-authorization-server`)).json();
  assert.equal(asMeta.client_id_metadata_document_supported, true);
  const authorizeWith = (clientId) => fetch(`${worker.base}/oauth/authorize?${new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: 'https://client.example/callback', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', state: 's',
  })}`, { redirect: 'manual' });
  for (const clientId of ['https://127.0.0.1/client.json', 'https://cimd-check.example/oauth/client.json']) {
    const res = await authorizeWith(clientId);
    assert.equal(res.status, 400, clientId);
    assert.equal(res.headers.get('location'), null, clientId);
    assert.match(await res.text(), /客户端或回调地址无效/, clientId);
  }
  console.log('mcp workerd ok: skill markdown and zip, Skills extension list/get/read, SSE GET 405, 401 without a credential, key and OAuth token logins, legacy initialize, server/discover, 10 tools, 2 prompts, header check, tools/call with quota on local D1, CIMD refusals');
} finally {
  await worker.stop();
}
