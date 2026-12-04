import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  NIL_UUID,
  PROD_D1_PLACEHOLDER,
  STAGING_D1_PLACEHOLDER,
  WRANGLER_TARGETS,
  renderWranglerFile,
  renderWranglerText,
  resolveWranglerConfigPath,
} from '../render-wrangler.mjs';

const PROD_UUID = '11111111-1111-4111-8111-111111111111';
const STAGING_UUID = '22222222-2222-4222-8222-222222222222';

const SAMPLE_D1_TEMPLATE = JSON.stringify(
  {
    name: 'qqbot-sample',
    d1_databases: [{ binding: 'DB', database_name: 'qqbot-database', database_id: PROD_D1_PLACEHOLDER }],
    env: {
      staging: {
        name: 'qqbot-sample-staging',
        d1_databases: [{ binding: 'DB', database_name: 'qqbot-database-staging', database_id: STAGING_D1_PLACEHOLDER }],
      },
    },
  },
  null,
  2,
);

test('renderWranglerText replaces D1 placeholders and optionally rewrites qqbot- worker prefix', () => {
  const rendered = renderWranglerText(SAMPLE_D1_TEMPLATE, {
    env: { CF_D1_DATABASE_ID: PROD_UUID, CF_D1_STAGING_DATABASE_ID: STAGING_UUID, CF_WORKER_PREFIX: 'acme' },
  });
  assert.ok(rendered.includes(`"database_id": "${PROD_UUID}"`));
  assert.ok(rendered.includes(`"database_id": "${STAGING_UUID}"`));
  assert.ok(rendered.includes('"name": "acme-sample"'));
  assert.ok(rendered.includes('"name": "acme-sample-staging"'));
  assert.equal(rendered.includes(PROD_D1_PLACEHOLDER), false);
  assert.equal(rendered.includes(STAGING_D1_PLACEHOLDER), false);
});

test('renderWranglerText fills non-deployed environment placeholder with NIL_UUID when scoped by targetEnv', () => {
  const stagingOnly = renderWranglerText(SAMPLE_D1_TEMPLATE, {
    env: { CF_D1_STAGING_DATABASE_ID: STAGING_UUID },
    targetEnv: 'staging',
  });
  assert.ok(stagingOnly.includes(`"database_id": "${NIL_UUID}"`));
  assert.ok(stagingOnly.includes(`"database_id": "${STAGING_UUID}"`));

  const prodOnly = renderWranglerText(SAMPLE_D1_TEMPLATE, {
    env: { CF_D1_DATABASE_ID: PROD_UUID },
    targetEnv: 'production',
  });
  assert.ok(prodOnly.includes(`"database_id": "${PROD_UUID}"`));
  assert.ok(prodOnly.includes(`"database_id": "${NIL_UUID}"`));
});

test('renderWranglerText allows non-D1 templates without D1 env vars and rejects missing or malformed inputs', () => {
  const nonD1 = renderWranglerText('{"name":"qqbot-monitor","vars":{"LABEL":"staging"}}', { env: {} });
  assert.match(nonD1, /"qqbot-monitor"/);

  assert.throws(
    () => renderWranglerText(SAMPLE_D1_TEMPLATE, { env: { CF_D1_DATABASE_ID: PROD_UUID } }),
    /CF_D1_STAGING_DATABASE_ID/,
  );
  assert.throws(
    () => renderWranglerText(SAMPLE_D1_TEMPLATE, { env: { CF_D1_STAGING_DATABASE_ID: STAGING_UUID } }),
    /CF_D1_DATABASE_ID/,
  );
  assert.throws(
    () => renderWranglerText(SAMPLE_D1_TEMPLATE, { env: { CF_D1_DATABASE_ID: 'not-a-uuid', CF_D1_STAGING_DATABASE_ID: STAGING_UUID } }),
    /Invalid CF_D1_DATABASE_ID/,
  );
  assert.throws(
    () => renderWranglerText(SAMPLE_D1_TEMPLATE, { env: { CF_D1_DATABASE_ID: PROD_UUID, CF_D1_STAGING_DATABASE_ID: STAGING_UUID, CF_WORKER_PREFIX: 'BAD PREFIX' } }),
    /Invalid CF_WORKER_PREFIX/,
  );
});

test('renderWranglerFile honors --if-missing, refuses overwrite without --force, overwrites with --force, and resolves paths', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-render-wrangler-'));
  try {
    assert.equal(WRANGLER_TARGETS.length, 7);
    const gatewayDir = path.join(rootDir, 'gateway');
    const monitorDir = path.join(rootDir, 'monitor');
    fs.mkdirSync(gatewayDir, { recursive: true });
    fs.mkdirSync(monitorDir, { recursive: true });
    fs.writeFileSync(path.join(gatewayDir, 'wrangler.example.jsonc'), SAMPLE_D1_TEMPLATE);
    fs.writeFileSync(path.join(monitorDir, 'wrangler.example.jsonc'), '{"name":"qqbot-monitor"}\n');

    assert.equal(
      resolveWranglerConfigPath('gateway/wrangler.jsonc', rootDir),
      path.join(gatewayDir, 'wrangler.example.jsonc'),
    );

    const dry = renderWranglerFile('gateway', {
      rootDir,
      env: { CF_D1_DATABASE_ID: PROD_UUID, CF_D1_STAGING_DATABASE_ID: STAGING_UUID },
      dryRun: true,
    });
    assert.equal(dry.action, 'dry-run');
    assert.equal(fs.existsSync(path.join(gatewayDir, 'wrangler.jsonc')), false);

    const rendered = renderWranglerFile('gateway', {
      rootDir,
      env: { CF_D1_DATABASE_ID: PROD_UUID, CF_D1_STAGING_DATABASE_ID: STAGING_UUID },
    });
    assert.equal(rendered.action, 'rendered');
    assert.equal(
      resolveWranglerConfigPath('gateway', rootDir),
      path.join(gatewayDir, 'wrangler.jsonc'),
    );

    fs.writeFileSync(path.join(gatewayDir, 'wrangler.jsonc'), '{"custom":"keep"}\n');
    const kept = renderWranglerFile('gateway', { rootDir, env: {}, ifMissing: true });
    assert.equal(kept.action, 'existing');
    assert.equal(fs.readFileSync(path.join(gatewayDir, 'wrangler.jsonc'), 'utf8'), '{"custom":"keep"}\n');

    assert.throws(
      () => renderWranglerFile('gateway', { rootDir, env: { CF_D1_DATABASE_ID: PROD_UUID, CF_D1_STAGING_DATABASE_ID: STAGING_UUID } }),
      /Refusing to overwrite/,
    );

    const overwritten = renderWranglerFile('gateway', {
      rootDir,
      env: { CF_D1_DATABASE_ID: PROD_UUID, CF_D1_STAGING_DATABASE_ID: STAGING_UUID },
      force: true,
    });
    assert.equal(overwritten.action, 'overwritten');
    assert.ok(fs.readFileSync(path.join(gatewayDir, 'wrangler.jsonc'), 'utf8').includes(PROD_UUID));

    const out = execFileSync(process.execPath, ['scripts/render-wrangler.mjs', 'monitor', 'content-webhook', '--dry-run', '--force', '--env', 'staging'], {
      encoding: 'utf8',
    });
    assert.match(out, /dry-run: monitor\/wrangler\.jsonc/);
    assert.match(out, /dry-run: content-webhook\/wrangler\.jsonc/);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
