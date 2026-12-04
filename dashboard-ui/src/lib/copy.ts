// Copy buttons answer in place (#349): the label turns into "已复制" for a moment, so the reader
// does not have to spot a toast in the far corner of the screen.
export type CopyState = 'idle' | 'copied' | 'failed'
export const COPY_RESET_MS = 2000

/** Whether the text reached the clipboard. Embedded browsers and plain HTTP have no clipboard API. */
export async function writeClipboard(text: string, clipboard: Pick<Clipboard, 'writeText'> | undefined = globalThis.navigator?.clipboard): Promise<boolean> {
  try {
    if (!clipboard) return false
    await clipboard.writeText(text)
    return true
  } catch { return false }
}

export const copyLabel = (state: CopyState, idle: string) => state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : idle
