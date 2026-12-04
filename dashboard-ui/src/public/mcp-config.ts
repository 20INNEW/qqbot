// MCP client config templates (#1536): the one place the snippets shown after a key is made live. They follow the
// 「接入」 section of the jiajia-mcp README (private repo); test/mcp-config.test.ts pins the env-var forms to that text
// so a change here without the README (or the reverse) fails. Quota numbers are not repeated here (gateway/worker/mcp-quota.js).

export const CLIENTS = ['claude-code', 'cursor', 'codex'] as const
export type ClientId = (typeof CLIENTS)[number]
export const ENV_NAME = 'JIAJIA_MCP_KEY'
/** The intro page (#1188), a site-relative path. */
export const DOCS_PATH = '/mcp'

export const CLIENT_LABEL: Record<ClientId, string> = { 'claude-code': 'Claude Code', cursor: 'Cursor', codex: 'Codex' }
export const CLIENT_FILE: Record<ClientId, string> = { 'claude-code': '终端里运行；或写进项目的 .mcp.json', cursor: '写在 ~/.cursor/mcp.json（全局）或项目的 .cursor/mcp.json', codex: '写在 ~/.codex/config.toml' }

const json = (v: unknown) => JSON.stringify(v, null, 2)

/** `secret` set: the key written into the snippet. Unset: the README form that reads the environment variable. */
export function clientConfig(client: ClientId, endpoint: string, secret?: string): string {
  const bearer = secret ? `Bearer ${secret}` : null
  switch (client) {
    case 'claude-code':
      return secret
        ? `claude mcp add --transport http jiajia ${endpoint} --header "Authorization: ${bearer}"`
        : json({ mcpServers: { jiajia: { type: 'http', url: endpoint, headers: { Authorization: `Bearer \${${ENV_NAME}}` } } } })
    case 'cursor':
      return json({ mcpServers: { jiajia: { url: endpoint, headers: { Authorization: bearer ?? `Bearer \${env:${ENV_NAME}}` } } } })
    case 'codex':
      return secret
        ? `[mcp_servers.jiajia]\nurl = "${endpoint}"\nhttp_headers = { Authorization = "${bearer}" }`
        : `[mcp_servers.jiajia]\nurl = "${endpoint}"\nbearer_token_env_var = "${ENV_NAME}"`
  }
}

export const envLine = (secret: string) => `export ${ENV_NAME}=${secret}`

export const KEY_WARNING = '别发给模型，也别提交到仓库。'
// 两个客户端遇到没设置的变量都会直接报错、连不上（Claude Code 不接受没有默认值的 ${VAR}；Codex 的 bearer_token_env_var
// 没设置时这个服务器启动失败），不会把占位符发给服务端。
export const ENV_UNSET_NOTE = `用环境变量写法时，先在启动客户端的环境里设置好 ${ENV_NAME}，没设置会连接失败。`
export const OAUTH_NOTE = 'Claude 网页版、ChatGPT 直接填这个地址，不用 key：客户端会跳到这里登录并请你授权。'
