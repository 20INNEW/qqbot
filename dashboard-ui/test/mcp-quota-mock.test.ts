/** #1537: the offline account page reads today's MCP use from the mock, and the numbers are the Worker's. */
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { MCP_MINUTE_LIMIT, PLANS } from '../../gateway/worker/mcp-quota.js'
import { freePort } from './chrome-page.ts'
import { mockDashboardReady, waitForServer } from './wait-for-server.ts'

test('the mock key list carries the shared quota and a today count', { timeout: 20_000 }, async () => {
  const port = await freePort()
  const child: ChildProcess = spawn(process.execPath, [path.join(import.meta.dirname, 'mock-api-server.mjs'), '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    await waitForServer(child, { ready: mockDashboardReady(port) })
    const base = `http://127.0.0.1:${port}`
    const signed = await fetch(`${base}/__mock/viewer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tier: 'email' }) })
    assert.equal(signed.status, 200)
    const res = await fetch(`${base}/api/workspace/mcp-keys`)
    assert.equal(res.status, 200)
    const body = await res.json() as { quota?: { daily?: number; perMinute?: number; used?: number; resetsAt?: string } }
    const meta = await (await fetch(`${base}/api/public/meta`)).json() as { mcpEnabled?: boolean }
    assert.equal(meta.mcpEnabled, true, 'the offline /mcp page stays on unless --mcp off')
    assert.equal(body.quota?.daily, PLANS.free.daily)
    assert.equal(body.quota?.perMinute, MCP_MINUTE_LIMIT)
    assert.equal(typeof body.quota?.used, 'number')
    assert.ok((body.quota?.used ?? -1) >= 0)
    assert.equal(Number.isNaN(Date.parse(body.quota?.resetsAt ?? '')), false)
  } finally {
    child.kill()
  }
})
