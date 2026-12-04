// #1356 (kept free of JSX so node can test it): chunks are lazy (#1341). After a deploy swaps hashes, an old tab asks for a file that is gone;
// React.lazy caches the rejected promise, so the only recovery is a page reload.
const CHUNK_ERROR = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading (?:CSS )?chunk [\w-]+ failed/i
export const RELOAD_KEY = 'qqbot:chunk-reload-at'
// One automatic reload per window: a chunk that is still missing after a reload must not loop.
export const RELOAD_WINDOW_MS = 5 * 60_000

export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const { name, message } = error as { name?: unknown; message?: unknown }
  return name === 'ChunkLoadError' || (typeof message === 'string' && CHUNK_ERROR.test(message))
}

/** True when this tab may reload automatically now; records the attempt. Storage failures mean no reload. */
export function claimAutoReload(now = Date.now()): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_KEY))
    if (Number.isFinite(last) && last > 0 && now - last < RELOAD_WINDOW_MS) return false
    window.sessionStorage.setItem(RELOAD_KEY, String(now))
    return true
  } catch { return false }
}


/** #1429: a missing chunk (stale deploy, network) and an ordinary render error need different words; only the first is cured by a reload. */
export type FailureCopy = { kind: 'chunk' | 'render'; title: string; detail: string }
export function failureCopy(error: unknown, autoReloaded: boolean): FailureCopy {
  if (isChunkLoadError(error)) return {
    kind: 'chunk', title: '加载失败，请刷新',
    detail: autoReloaded ? '页面文件没能下载，已经自动刷新过一次仍然失败。请点「刷新页面」再试，仍不行请检查网络。' : '页面文件没能下载，可能是网络中断，或网站刚刚更新过。',
  }
  return { kind: 'render', title: '这个栏目出错了', detail: '内容显示时出了问题，其他栏目不受影响。可以点「重试」，或换个栏目。' }
}
