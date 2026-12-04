import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { BLOG_PROJECT, BLOG_TEAM } from '../lib/contract.js';

const secret = 'offline-fixture-secret-not-a-production-credential';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// The top level is staging; #1032 added env.production. Both run in workerd with their own Queue binding.
for (const envArgs of [[], ['--env', 'production']]) test(`workerd (--local, not --remote${envArgs.length ? ', --env production' : ''}): bad signature is 401 and a trusted promotion is 202`, async () => {
  const port = await freePort();
  const persist = path.join(os.tmpdir(), `content-webhook-dev-${port}`);
  const output = [];
  const child = spawn('npx', ['-y', 'wrangler@4.151.0', 'dev', '--config', 'wrangler.example.jsonc', ...envArgs, '--local', '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0', '--persist-to', persist, '--var', `VERCEL_WEBHOOK_SECRET:${secret}`, '--show-interactive-dev-session', 'false'], {
    cwd: root,
    detached: true,
    env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => output.push(chunk.toString()));
  child.stderr.on('data', (chunk) => output.push(chunk.toString()));
  const stop = () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ } };
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`wrangler did not become ready:\n${output.join('').slice(-2000)}`)), 90_000);
      const watch = () => {
        const text = output.join('');
        if (text.includes(`Ready on http://127.0.0.1:${port}`)) { clearTimeout(timer); resolve(); }
        else if (/ERROR|newest date supported/.test(text) && !text.includes('Ready on')) { clearTimeout(timer); reject(new Error(text.slice(-2000))); }
      };
      child.stdout.on('data', watch);
      child.stderr.on('data', watch);
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`wrangler exited ${code}\n${output.join('').slice(-2000)}`)); });
      watch();
    });
    assert.equal(output.join('').includes('--remote'), false);
    const event = { id: 'evt_one', type: 'deployment.promoted', createdAt: 1800000000000, payload: { team: { id: BLOG_TEAM }, project: { id: BLOG_PROJECT }, user: { id: 'fixture_user' }, deployment: { id: 'dpl_one', name: 'blog', url: 'blog-fixture.vercel.app' } } };
    const raw = Buffer.from(JSON.stringify(event));
    const signature = createHmac('sha1', secret).update(raw).digest('hex');
    const send = (body, sig) => fetch(`http://127.0.0.1:${port}/webhooks/vercel/content`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-vercel-signature': sig }, body });
    assert.equal((await send(raw, 'ab'.repeat(20))).status, 401);
    const accepted = await send(raw, signature);
    assert.equal(accepted.status, 202);
    assert.equal(await accepted.json().then(body => body.status), 'received');
    const ignoredBody = Buffer.from(JSON.stringify({ ...event, type: 'deployment.ready' }));
    const ignored = await send(ignoredBody, createHmac('sha1', secret).update(ignoredBody).digest('hex'));
    assert.equal(ignored.status, 200);
  } finally { stop(); }
});
