// #1530: mcp-local.mjs measure must count only searches that answered. The failure it missed was HTTP 200 with
// result.isError and `unavailable` (no MCP_CLIENT_HASH_KEY), so the status alone is not a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT_VARS, accountVars, toolCallFailure } from '../scripts/mcp-synthetic.mjs';

const unavailable = {
  jsonrpc: '2.0', id: 1,
  result: { content: [{ type: 'text', text: '暂时不可用' }], structuredContent: { error: { code: 'unavailable', message: '暂时不可用' } }, isError: true },
};

test('a tool error on HTTP 200 is a failure, named with its code', () => {
  assert.equal(toolCallFailure(200, unavailable), 'result.isError is true, error unavailable');
});

test('a result with isError false passes', () => {
  assert.equal(toolCallFailure(200, { jsonrpc: '2.0', id: 1, result: { content: [], structuredContent: { groups: [] }, isError: false } }), null);
});

test('HTTP errors, JSON-RPC errors and missing results are failures', () => {
  assert.equal(toolCallFailure(503, { error: 'unavailable' }), 'HTTP 503');
  assert.equal(toolCallFailure(200, { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'bad params' } }), 'JSON-RPC error -32602: bad params');
  assert.equal(toolCallFailure(200, { jsonrpc: '2.0', id: 1 }), 'no result');
  assert.equal(toolCallFailure(200, { jsonrpc: '2.0', id: 1, result: { content: [] } }), 'result.isError is undefined');
});

test('--fault no-hash-key drops only the metering key', () => {
  const { MCP_CLIENT_HASH_KEY, ...rest } = ACCOUNT_VARS;
  assert.ok(MCP_CLIENT_HASH_KEY);
  assert.deepEqual(accountVars('no-hash-key'), rest);
  assert.deepEqual(accountVars(), ACCOUNT_VARS);
  assert.throws(() => accountVars('nope'), /unknown fault "nope"; known: no-hash-key/);
});
