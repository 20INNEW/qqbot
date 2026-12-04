/** Capture #1023 before/after shots at 1280 and 390 against mock-api-server. */
import { spawn } from 'node:child_process'
import { mkdirSync, openSync, readFileSync, existsSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repo = path.resolve(root, '..')
const outDir = process.env.OUT ?? '/opt/cursor/artifacts'
const mode = process.argv[2] ?? 'after'
const base = process.env.BASE ?? 'http://127.0.0.1:4319'
const qaId = '5c0000000000000000001023'

mkdirSync(outDir, { recursive: true })

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => {
      const a = s.address()
      if (!a || typeof a === 'string') return reject(new Error('no port'))
      const port = a.port
      s.close(() => resolve(port))
    })
  })
}

async function waitChrome(port, child) {
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) return null
    try { return await (await fetch(`http://127.0.0.1:${port}/json/version`)).json() }
    catch { await new Promise(r => setTimeout(r, 100)) }
  }
  return null
}

async function chromeShot(bin, url, file, width, height, mobile) {
  const dir = path.join('/tmp', `linkify-chrome-${mode}-${width}-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(dir, { recursive: true })
  const debugPort = await freePort()
  const log = path.join(dir, 'chrome.log')
  const child = spawn(bin, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    '--no-first-run', '--no-default-browser-check', '--disable-features=ProcessSingleton',
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(dir, 'profile')}`,
  ], { stdio: ['ignore', 'ignore', openSync(log, 'w')] })
  const version = await waitChrome(debugPort, child)
  if (!version?.webSocketDebuggerUrl) { child.kill(); throw new Error(`chrome failed ${readFileSync(log, 'utf8').slice(-300)}`) }
  const ws = new WebSocket(version.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject) })
  let id = 0
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const msgId = ++id
    const onMsg = ev => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id === msgId) {
        ws.removeEventListener('message', onMsg)
        if (msg.error) reject(new Error(JSON.stringify(msg.error)))
        else resolve(msg.result)
      }
    }
    ws.addEventListener('message', onMsg)
    ws.send(JSON.stringify({ id: msgId, method, params, ...(sessionId ? { sessionId } : {}) }))
  })
  const { targetInfos } = await send('Target.getTargets')
  const pageTarget = targetInfos.find(t => t.type === 'page')
  const { sessionId } = await send('Target.attachToTarget', { targetId: pageTarget.targetId, flatten: true })
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile }, sessionId)
  await send('Page.navigate', { url }, sessionId)
  await new Promise(r => setTimeout(r, 3500))
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId)
  await import('node:fs/promises').then(fs => fs.writeFile(file, Buffer.from(data, 'base64')))
  ws.close()
  child.kill()
}

const chrome = process.env.CHROME ?? '/usr/local/bin/google-chrome'
if (!existsSync(chrome)) throw new Error(`chrome not found: ${chrome}`)

const url = `${base}/discussions?id=${qaId}`
for (const [name, width, height, mobile] of [['1280', 1280, 900, false], ['390', 390, 844, true]]) {
  const file = path.join(outDir, `${mode}-linkify-${name}.png`)
  await chromeShot(chrome, url, file, width, height, mobile)
  console.log('wrote', file)
}
