// Admin list for support reports (#537). Only the fields an admin may see.
// A file name, an object key, an email address or a QQ number is not one of them.

export const SUPPORT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'] as const
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024

export type SupportFile = { id: string; contentType: (typeof SUPPORT_TYPES)[number]; size: number }
export type SupportItem = { id: string; createdAt: string; description: string; userId: string; attachments: SupportFile[] }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The list the admin page may render. Anything else is refused, including a single bad row. */
export function supportItems(value: unknown): SupportItem[] | null {
  if (!isRecord(value) || !Array.isArray(value.items)) return null
  const items: SupportItem[] = []
  for (const raw of value.items) {
    if (!isRecord(raw)) return null
    if (typeof raw.id !== 'string' || !UUID.test(raw.id)) return null
    if (typeof raw.createdAt !== 'string' || raw.createdAt.length > 40) return null
    if (typeof raw.description !== 'string') return null
    const length = [...raw.description].length
    if (length < 1 || length > 2000) return null
    if (typeof raw.userId !== 'string' || !UUID.test(raw.userId)) return null
    if (!Array.isArray(raw.attachments)) return null
    const attachments: SupportFile[] = []
    for (const file of raw.attachments) {
      if (!isRecord(file)) return null
      if (typeof file.id !== 'string' || !UUID.test(file.id)) return null
      if (typeof file.contentType !== 'string' || !(SUPPORT_TYPES as readonly string[]).includes(file.contentType)) return null
      if (typeof file.size !== 'number' || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_ATTACHMENT_BYTES) return null
      attachments.push({ id: file.id, contentType: file.contentType as SupportFile['contentType'], size: file.size })
    }
    items.push({ id: raw.id, createdAt: raw.createdAt, description: raw.description, userId: raw.userId, attachments })
  }
  return items
}

export const isSupportList = (value: unknown): value is { items: SupportItem[] } => supportItems(value) !== null

/** Same-origin signed path for this attachment, or nothing. */
export function attachmentHref(id: string, value: unknown): string | null {
  if (!isRecord(value) || typeof value.href !== 'string') return null
  if (!value.href.startsWith(`/api/support/attachments/${id}?`)) return null
  try {
    const url = new URL(value.href, 'https://dashboard.local')
    if (url.origin !== 'https://dashboard.local' || url.pathname !== `/api/support/attachments/${id}`) return null
  } catch { return null }
  return value.href
}
