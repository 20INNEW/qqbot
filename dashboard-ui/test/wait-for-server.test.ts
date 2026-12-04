/** #650: a server that listens after the old 2.5s poll must still count as ready. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import net from 'node:net'
import { SERVER_READY_DEADLINE_MS, waitForServer } from './wait-for-server.ts'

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

test('a server that listens after 3s is ready within the deadline', { timeout: 20_000 }, async () => {
  assert.equal(SERVER_READY_DEADLINE_MS, 15_000)
  const port = await freePort()
  // Start the clock before spawn. The child timer starts as soon as the process runs,
  // which can be before spawn() returns; measuring after that made a slow runner look early.
  // performance.now is monotonic. Date.now stepped backward on a shared runner, so a real
  // 3s listen measured 2039ms. The 2500ms floor stays.
  const started = performance.now()
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import http from 'node:http'
    setTimeout(() => {
      http.createServer((req, res) => { res.writeHead(200); res.end('ok') })
        .listen(${port}, '127.0.0.1', () => { console.log('ready ${port}') })
        .on('error', error => { console.error(error.message); process.exit(1) })
    }, 3000)
  `], { stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    // URL polling accepts any HTTP 200. Parallel dashboard tests can bind this port
    // first, so the slow listen is recognized only from this child's ready line.
    await waitForServer(child, { ready: `ready ${port}\n` })
    const elapsed = performance.now() - started
    assert.ok(elapsed >= 2_500, `returned in ${elapsed}ms, before the slow listen`)
    assert.ok(elapsed < SERVER_READY_DEADLINE_MS, `took ${elapsed}ms`)
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'ok')
  } finally {
    child.kill()
  }
})

test('a ready line finishes the wait while the url is still down', async () => {
  const child = spawn(process.execPath, ['-e', 'console.log("ready now"); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'pipe'] })
  const started = Date.now()
  try {
    await waitForServer(child, { ready: 'ready now', url: 'http://127.0.0.1:9/', deadlineMs: 5_000 })
    assert.ok(Date.now() - started < 2_000)
  } finally {
    child.kill()
  }
})

test('a child that exits early fails with its stderr', async () => {
  const child = spawn(process.execPath, ['-e', 'console.error("boot-failed-stderr"); process.exit(3)'], { stdio: ['ignore', 'pipe', 'pipe'] })
  const started = Date.now()
  try {
    await assert.rejects(
      () => waitForServer(child, { url: 'http://127.0.0.1:9/', ready: 'ready', deadlineMs: 15_000 }),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /exited before ready \(code 3,/)
        assert.match(error.message, /boot-failed-stderr/)
        return true
      },
    )
    assert.ok(Date.now() - started < 2_000, 'early exit should not wait for the deadline')
  } finally {
    child.kill()
  }
})
