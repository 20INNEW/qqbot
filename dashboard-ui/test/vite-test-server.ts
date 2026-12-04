import { createServer, type InlineConfig, type ViteDevServer } from 'vite'

/**
 * Tests do not need HMR. Vite 8 still listens on 24678 when `hmr` is false
 * and `ws` is left on, and concurrent runners share that port (#650).
 */
export function createTestServer(config: InlineConfig = {}): Promise<ViteDevServer> {
  const server = config.server
  const base = server && typeof server === 'object' ? server : {}
  return createServer({ ...config, server: { ...base, hmr: false, ws: false } })
}
