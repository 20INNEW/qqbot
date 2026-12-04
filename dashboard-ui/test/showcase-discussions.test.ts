/** The screenshot dataset's 群友讨论 count is the topic-feed discussion, not a hardcoded 0. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import net from 'node:net'
import { mockDashboardReady, waitForServer } from './wait-for-server.ts'

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') { reject(new Error('no port')); return }
      const port = addr.port
      server.close(() => resolve(port))
    })
  })
}

test('showcase Q&A list reports the one 群友讨论, and that tab contains it', async () => {
  const port = await freePort()
  const child = spawn(process.execPath, [
    path.join(import.meta.dirname, 'mock-api-server.mjs'),
    '--data', path.join(import.meta.dirname, 'mock-showcase.json'),
    '--port', String(port),
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    await waitForServer(child, {
      ready: mockDashboardReady(port),
      url: `http://127.0.0.1:${port}/api/public/meta`,
    })
    const qa = await (await fetch(`http://127.0.0.1:${port}/api/public/conversations?page=1&pageSize=20&view=qa`)).json() as { qaCount: number; otherCount: number; items: { kind: string }[] }
    assert.equal(qa.qaCount, 18, '16 条原有问答，加上 #1023 复现与搜索页用来命中「面试」的那两条')
    assert.equal(qa.otherCount, 1)
    assert.equal(qa.items.some(item => item.kind === 'standalone'), false)
    const other = await (await fetch(`http://127.0.0.1:${port}/api/public/conversations?page=1&pageSize=20&view=other`)).json() as { total: number; otherCount: number; items: { id: string; kind: string }[] }
    assert.equal(other.total, 1)
    assert.equal(other.otherCount, 1)
    assert.equal(other.items[0].id, 's-discuss')
    assert.equal(other.items[0].kind, 'standalone')
    const feed = await (await fetch(`http://127.0.0.1:${port}/api/public/topic-feed?topic=agent-engineering&filter=all&page=1&pageSize=20`)).json() as { items: { kind: string; id: string; path?: string }[] }
    const row = feed.items.find(item => item.kind === 'qa' && item.path)
    assert.ok(row?.path)
    assert.match(row.path, /^\/qa\/[a-f0-9]{8,23}-/)
    const item = await (await fetch(`http://127.0.0.1:${port}/api/public/knowledge?id=k-project`)).json() as { items: { id: string; topic: string }[] }
    assert.equal(item.items[0]?.id, 'k-project')
    assert.match(item.items[0]?.topic ?? '', /项目/)
  } finally {
    child.kill('SIGTERM')
  }
})
