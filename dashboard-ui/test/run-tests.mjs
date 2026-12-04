// Runs dashboard-ui unit/SSR/bundle tests by default (skipping headless Chrome pixel-layout
// tests), or runs the Chrome layout tests when `--layout` is passed (#1721).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TEST_CALL = /(?:^|[^\w.$])test\s*\(/
const testDir = import.meta.dirname
const uiRoot = path.resolve(testDir, '..')
const argv = process.argv.slice(2)
const layoutOnly = argv.includes('--layout')
const explicit = argv.filter(arg => !arg.startsWith('-'))

const allTests = fs.readdirSync(testDir).filter(file => file.endsWith('.test.ts')).sort()

let targets
const env = { ...process.env }

if (explicit.length > 0) {
  targets = explicit
} else if (layoutOnly) {
  targets = allTests
    .filter(file => file !== 'chrome-lock.test.ts' && fs.readFileSync(path.join(testDir, file), 'utf8').includes('chromeLockedTest'))
    .map(file => path.join('test', file))
  delete env.QQBOT_SKIP_LAYOUT
} else {
  targets = allTests
    .filter(file => TEST_CALL.test(fs.readFileSync(path.join(testDir, file), 'utf8')))
    .map(file => path.join('test', file))
  env.QQBOT_SKIP_LAYOUT = '1'
}

const args = layoutOnly
  ? ['--test', ...targets]
  : ['--test', `--test-concurrency=${Number(process.env.DASHBOARD_TEST_CONCURRENCY) || Math.max(2, Math.min(8, os.availableParallelism()))}`, ...targets]
const result = spawnSync(process.execPath, args, { cwd: uiRoot, stdio: 'inherit', env })
if (result.signal) process.kill(process.pid, result.signal)
process.exit(result.status ?? 1)
