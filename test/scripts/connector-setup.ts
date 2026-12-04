import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkTmp } from '../tmp-dir.ts';
import path from 'node:path';
import { connectorConfig, setup } from '../../scripts/connector-setup.js';

test('setup: the environment, ports and groups come from the checkout; a URL for the other environment is refused', () => {
  const random = (n: number) => 'r'.repeat(n);
  const staging = connectorConfig('wss://qqbot-connector-staging.acct.workers.dev/connect', { environment: 'staging', groups: [111, '222'] }, random);
  assert.deepEqual(staging, { env: 'staging', url: 'wss://qqbot-connector-staging.acct.workers.dev/connect', key: 'r'.repeat(32), napcatToken: 'r'.repeat(24), listenPort: 3301, healthPort: 3302, groups: [111, 222] });
  const prod = connectorConfig('wss://qqbot-connector.acct.workers.dev/connect', { groups: [333] }, random);
  assert.equal(prod.env, 'production');
  assert.equal(prod.listenPort, 3201);
  assert.equal('groups' in prod, false);
  assert.throws(() => connectorConfig('wss://qqbot-connector.acct.workers.dev/connect', { environment: 'staging', groups: [1] }), /指向的是生产/);
  assert.throws(() => connectorConfig('wss://qqbot-connector-staging.acct.workers.dev/connect', {}), /指向的是 staging/);
  assert.throws(() => connectorConfig('https://qqbot-connector.acct.workers.dev/connect', {}), /wss/);
  assert.throws(() => connectorConfig('wss://qqbot-connector-staging.acct.workers.dev/connect', { environment: 'staging', groups: [] }), /groups/);
  // The key and every event go to this host: only this repository's connector Worker is accepted.
  for (const url of ['wss://evil-staging.example.com/connect', 'wss://qqbot-connector-staging.acct.workers.dev.evil.com/connect', 'wss://x.qqbot-connector-staging.acct.workers.dev/connect',
    'wss://qqbot-connector-staging.acct.workers.dev:8443/connect', 'wss://qqbot-connector-staging.acct.workers.dev/connect?x=1', 'wss://user@qqbot-connector-staging.acct.workers.dev/connect'])
    assert.throws(() => connectorConfig(url, { environment: 'staging', groups: [1] }), /--url/, url);
});

test('setup: the config lands only once the Worker has the same key; a failed secret write changes nothing', () => {
  const dir = mkTmp('connector-setup-');
  const file = path.join(dir, 'connector.json');
  const url = 'wss://qqbot-connector-staging.acct.workers.dev/connect', cfg = { environment: 'staging', groups: [1] };
  const put: string[] = [];
  const first = setup({ file, url, cfg, putSecret: (key, env) => { put.push(`${env}:${key}`); return true; } });
  assert.deepEqual(put, [`staging:${first.key}`]);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).key, first.key);
  assert.throws(() => setup({ file, url, cfg, putSecret: () => true }), /已经存在/, 'no silent key change');
  const before = fs.readFileSync(file, 'utf8');
  assert.throws(() => setup({ file, url, cfg, force: true, putSecret: () => false }), /什么都没有改/);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'the old config, matching the Worker, is untouched');
  assert.deepEqual(fs.readdirSync(dir), ['connector.json'], 'no temp file left behind');
  const fresh = path.join(dir, 'new', 'connector.json');
  assert.throws(() => setup({ file: fresh, url, cfg, putSecret: () => false }));
  assert.equal(fs.existsSync(fresh), false);
});
