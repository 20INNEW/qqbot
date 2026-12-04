import type { ChildProcess } from 'node:child_process'

/** Shared runners cold-start slower than a 50×50ms poll (#650). */
export const SERVER_READY_DEADLINE_MS = 15_000

/** Prefix printed by mock-api-server.mjs from its listen callback. */
export function mockDashboardReady(port: number) {
  return `mock dashboard http://127.0.0.1:${port} `
}

function sawReady(text: string, ready: string | RegExp) {
  if (typeof ready === 'string') return text.includes(ready)
  return new RegExp(ready.source, ready.flags.replace(/[gy]/g, '')).test(text)
}

/**
 * Resolves when `ready` appears on stdout or `url` returns ok, whichever
 * comes first, and rejects at `deadlineMs`. If the child closes first, the
 * error includes its stderr.
 */
export function waitForServer(child: ChildProcess, options: {
  deadlineMs?: number
  ready?: string | RegExp
  url?: string
} = {}): Promise<void> {
  const deadlineMs = options.deadlineMs ?? SERVER_READY_DEADLINE_MS
  if (options.ready == null && options.url == null) {
    return Promise.reject(new Error('waitForServer needs a ready line or a url'))
  }
  if (options.ready != null && child.stdout == null) {
    return Promise.reject(new Error('waitForServer ready line needs the child stdout piped'))
  }
  if (child.stderr == null) {
    return Promise.reject(new Error('waitForServer needs the child stderr piped'))
  }

  let stdout = ''
  let stderr = ''
  child.stdout?.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  const onStdout = (chunk: string) => { stdout += chunk }
  const onStderr = (chunk: string) => { stderr += chunk }
  child.stdout?.on('data', onStdout)
  child.stderr.on('data', onStderr)

  return new Promise((resolve, reject) => {
    let settled = false
    let poll: ReturnType<typeof setTimeout> | undefined
    const detail = () => {
      const text = stderr.trim()
      return text ? `: ${text}` : ''
    }
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(poll)
      child.off('close', onClose)
      if (error) reject(error)
      else resolve()
    }
    const succeedIfReady = () => {
      if (options.ready != null && sawReady(stdout, options.ready)) finish()
    }
    const onClose = (code: number | null, signal: NodeJS.Signals | null) => {
      succeedIfReady()
      finish(new Error(`server exited before ready (code ${code ?? 'null'}, signal ${signal ?? 'null'})${detail()}`))
    }
    const timer = setTimeout(() => {
      finish(new Error(`server was not ready within ${deadlineMs}ms${detail()}`))
    }, deadlineMs)
    child.stdout?.on('data', succeedIfReady)
    child.on('close', onClose)
    succeedIfReady()
    if (child.exitCode !== null || child.signalCode !== null) queueMicrotask(() => onClose(child.exitCode, child.signalCode))

    const pollUrl = () => {
      if (settled || options.url == null) return
      fetch(options.url).then(response => {
        if (response.ok) finish()
        else schedule()
      }, () => schedule())
    }
    const schedule = () => {
      if (!settled) poll = setTimeout(pollUrl, 50)
    }
    if (options.url != null) pollUrl()
  })
}
