import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMigratedD1 } from '../helpers/migrated-d1.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staging-origin-'));
process.env.QQBOT_CONFIG_DIR = path.join(root, 'config');
const { parseSeedArgs, seedAccounts } = await import('../../scripts/staging-seed-accounts.js');
const opened: { close(): void }[] = [];
after(() => { for (const s of opened) try { s.close(); } catch {} fs.rmSync(root, { recursive: true, force: true }); });

const STAGING = { environment: 'staging' }, PRODUCTION = {};

function store() {
  const env = openMigratedD1();
  opened.push(env);
  return env;
}

test('seed: refuses production config; creates email users and in-group members; a rerun changes nothing', async () => {
  const { db, accounts } = store();
  const plan = parseSeedArgs(['--email', 'Reader@Example.org', '--member', 'member@example.org=123456789']);
  await assert.rejects(() => seedAccounts(accounts, plan, PRODUCTION), /只能在 staging/);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n, 0, 'nothing written under production config');
  assert.deepEqual(await seedAccounts(accounts, plan, STAGING), { created: ['reader@example.org', 'member@example.org'], bound: ['member@example.org'], unchanged: [] });
  const snapshot = () => JSON.stringify([db.prepare('SELECT email FROM users ORDER BY email').all(), db.prepare("SELECT qq_id, status FROM qq_bindings").all(), db.prepare('SELECT qq_id, in_group FROM group_membership').all()]);
  const before = snapshot();
  assert.deepEqual(await seedAccounts(accounts, plan, STAGING), { created: [], bound: [], unchanged: ['member@example.org'] });
  assert.equal(snapshot(), before);
  assert.deepEqual(db.prepare('SELECT type FROM account_events ORDER BY seq').all().map((r: any) => r.type), ['created', 'created', 'bound']);
});

test('seed: a conflicting binding writes nothing at all', async () => {
  const { db, accounts } = store();
  await seedAccounts(accounts, parseSeedArgs(['--member', 'a@example.org=111111111']), STAGING);
  const conflict = parseSeedArgs(['--email', 'new@example.org', '--member', 'b@example.org=111111111']);
  await assert.rejects(() => seedAccounts(accounts, conflict, STAGING), /已经绑定了另一个账号/);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM users WHERE email IN ('new@example.org','b@example.org')").get() as { n: number }).n, 0, 'rolled back');
  await assert.rejects(() => seedAccounts(accounts, parseSeedArgs(['--member', 'a@example.org=222222222']), STAGING), /另一个 QQ/);
  for (const bad of [['--email', 'nope'], ['--member', 'a@example.org'], ['--member', 'a@example.org=0'], ['--qq', '1'], []]) assert.throws(() => parseSeedArgs(bad), JSON.stringify(bad));
});
