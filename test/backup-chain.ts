import test from 'node:test';
import assert from 'node:assert/strict';

const { backupChain, webModelRoute } = await import('../src/backup-model.js');
const cmd = { provider: 'cmd-code', id: 'deepseek/deepseek-v4.1-flash' }, official = { provider: 'deepseek-official', id: 'deepseek-flash' };
/** Command Code is gone (#988): `cmd` only appears as a value that must be refused. */

test('brain.backup is an ordered chain; a single object and no config stay single-tier (#115)', () => {
  assert.deepEqual(backupChain({}), [official], 'default: official DeepSeek only');
  assert.deepEqual(backupChain({ brain: { backup: official } }), [official], 'legacy single object');
  assert.deepEqual(backupChain({ brain: { backup: [official] } }), [official]);
  assert.deepEqual(backupChain({ brain: { backup: [{ ...official, extra: 'ignored' }] } }), [official]);
});
test('web.model / web.backup is its own reviewed chain and never guesses GPT-6', () => {
  assert.deepEqual(webModelRoute({ web: { model: official, backup: [] } }), { primary: official, backup: [] });
  assert.deepEqual(webModelRoute({ web: { model: { ...official, extra: 'ignored' } } }), { primary: official, backup: [] }, 'no web.backup is no backup');
  const gpt = { provider: 'openai-codex', id: 'gpt-6-astra' };
  for (const web of [
    undefined,
    {},
    { model: cmd },
    { model: cmd, backup: [official] },
    { model: gpt, backup: [official] },
    { model: official, backup: [gpt] },
    { model: official, backup: [cmd] },
    { model: official, backup: [official] },
    { model: official, backup: [official, official] },
    { backup: [official] },
  ]) assert.throws(() => webModelRoute({ web }), /Unverified/, JSON.stringify(web));
});
test('only reviewed backup models, no duplicates, no empty chain (#115)', () => {
  for (const backup of [[], [{ provider: 'openai-codex', id: 'gpt-6-astra' }], [cmd], [cmd, official], [official, official], { provider: 'cmd-code', id: 'cc/deepseek-v4-flash' }, 'deepseek-official'])
    assert.throws(() => backupChain({ brain: { backup } }), /Unverified backup model/, JSON.stringify(backup));
});
