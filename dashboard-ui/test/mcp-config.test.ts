/** MCP client config templates (#1536): endpoint, header format, and the env-var forms pinned to the jiajia-mcp README. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CLIENTS, ENV_NAME, clientConfig, envLine, DOCS_PATH, ENV_UNSET_NOTE, OAUTH_NOTE, KEY_WARNING } from '../src/public/mcp-config.ts'

const EP = 'https://example.com/mcp'
const FAKE = `jj_${'F'.repeat(43)}`

// Copied from the README 「接入」 section of Joye-Co/jiajia-mcp. If the README changes, change these and mcp-config.ts together.
const README = {
  'claude-code': `{
  "mcpServers": {
    "jiajia": {
      "type": "http",
      "url": "https://example.com/mcp",
      "headers": {
        "Authorization": "Bearer \${JIAJIA_MCP_KEY}"
      }
    }
  }
}`,
  cursor: `{
  "mcpServers": {
    "jiajia": {
      "url": "https://example.com/mcp",
      "headers": {
        "Authorization": "Bearer \${env:JIAJIA_MCP_KEY}"
      }
    }
  }
}`,
  codex: `[mcp_servers.jiajia]
url = "https://example.com/mcp"
bearer_token_env_var = "JIAJIA_MCP_KEY"`,
}
const README_CLI = `claude mcp add --transport http jiajia https://example.com/mcp --header "Authorization: Bearer jj_YOUR_KEY"`

test('env-var forms equal the README text', () => {
  for (const c of CLIENTS) assert.equal(clientConfig(c, EP), README[c], c)
})

test('the claude mcp add command equals the README with the key swapped in', () => {
  assert.equal(clientConfig('claude-code', EP, 'jj_YOUR_KEY'), README_CLI)
})

test('every client template carries the endpoint and a Bearer header with the key', () => {
  for (const c of CLIENTS) {
    const withKey = clientConfig(c, EP, FAKE), env = clientConfig(c, EP)
    assert.ok(withKey.includes(EP) && env.includes(EP), `${c} endpoint`)
    assert.ok(withKey.includes(`Authorization: Bearer ${FAKE}`) || withKey.includes(`"Authorization": "Bearer ${FAKE}"`) || withKey.includes(`Authorization = "Bearer ${FAKE}"`), `${c} header`)
    assert.ok(!env.includes(FAKE), `${c} env form has no key`)
  }
  assert.equal(JSON.parse(clientConfig('cursor', EP, FAKE)).mcpServers.jiajia.headers.Authorization, `Bearer ${FAKE}`)
})

test('the env var is named once and the notes cover the 401 trap', () => {
  assert.equal(envLine(FAKE), `export ${ENV_NAME}=${FAKE}`)
  assert.match(ENV_UNSET_NOTE, /JIAJIA_MCP_KEY/)
  assert.match(ENV_UNSET_NOTE, /连接失败/)
  assert.doesNotMatch(ENV_UNSET_NOTE, /401/)
  assert.match(KEY_WARNING, /别发给模型/)
  assert.match(KEY_WARNING, /别提交到仓库/)
  assert.match(OAUTH_NOTE, /不用 key/)
  assert.equal(DOCS_PATH, '/mcp')
})

test('the key is rendered only in the fresh-key panel', () => {
  const src = (f: string) => readFileSync(new URL(`../src/public/${f}`, import.meta.url), 'utf8')
  const keys = src('McpKeys.tsx')
  // Secret comes from `fresh` only, and `fresh` is cleared by 我已保存.
  assert.match(keys, /\{fresh && \(/)
  assert.ok(!/clientConfig\([^)]*,\s*secret\b/.test(src('McpClientsCard.tsx')))
  assert.equal(src('McpClientsCard.tsx').includes('fresh'), false)
  const outside = keys.split('{fresh && (')[0]
  assert.ok(!/clientConfig\(\s*\w+,\s*[^,)]+,\s*fresh/.test(outside), 'no key-bearing snippet before the fresh panel')
})
