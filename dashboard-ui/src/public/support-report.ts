// Reader-submitted support report (#537). The description and file bytes go to our API.
// The usage event is built in analytics.ts and cannot carry a name, a key or an address.

export const FILE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,application/pdf'
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024
export const MAX_DESCRIPTION = 2000

const IMAGE = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

export type AttachmentCheck = { kind: 'none' | 'image' | 'pdf' } | { error: 'unsupported' | 'too_large' }

/** What the browser may send before the server checks the bytes. A missing file is `none`. */
export function inspectAttachment(file: { type: string; size: number } | null | undefined): AttachmentCheck {
  if (!file) return { kind: 'none' }
  if (file.size > MAX_ATTACHMENT_BYTES) return { error: 'too_large' }
  if (file.size < 1) return { error: 'unsupported' }
  if (IMAGE.has(file.type)) return { kind: 'image' }
  if (file.type === 'application/pdf') return { kind: 'pdf' }
  return { error: 'unsupported' }
}

/** Trimmed description, or null when it is empty or over the limit. */
export function inspectDescription(text: string): string | null {
  const trimmed = text.trim()
  const length = [...trimmed].length
  if (length < 1 || length > MAX_DESCRIPTION) return null
  return trimmed
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)))
  return btoa(binary)
}

/** Bytes and the declared type only. The file name is not read. */
export async function attachmentPayload(file: Blob & { type: string }): Promise<{ type: string; data: string }> {
  return { type: file.type, data: bytesToBase64(new Uint8Array(await file.arrayBuffer())) }
}

export type SupportBody = { description: string; attachment?: { type: string; data: string } }
export type SupportPost = { ok: true; id: string } | { ok: false; network: boolean; status?: number; error?: string; code?: 'unsupported' }

/** Which failure, if any, is a support_report. A 400 is `unsupported` only when the server says the attachment type is. */
export function supportFailureResult(status: number | undefined, code: unknown): 'too_large' | 'unavailable' | 'unsupported' | null {
  if (status === 413) return 'too_large'
  if (status === 503) return 'unavailable'
  if (status === 400 && code === 'unsupported') return 'unsupported'
  return null
}

/** Posts the same JSON at most twice. A thrown fetch is a network failure and is retried once. An HTTP response is not. */
export async function postSupportReport(body: SupportBody, fetchImpl: typeof fetch = fetch): Promise<SupportPost> {
  const payload = JSON.stringify(body)
  const send = () => fetchImpl('/api/support/reports', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: payload,
  })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await send()
      const json = await res.json().catch(() => ({})) as { id?: unknown; error?: unknown; code?: unknown }
      if (res.ok && typeof json.id === 'string') return { ok: true, id: json.id }
      return {
        ok: false,
        network: false,
        status: res.status,
        error: typeof json.error === 'string' ? json.error : undefined,
        code: json.code === 'unsupported' ? 'unsupported' : undefined,
      }
    } catch { /* the same payload is sent once more */ }
  }
  return { ok: false, network: true }
}
