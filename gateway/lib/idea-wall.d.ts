export const IDEA_STATUSES: readonly string[]
export const PUBLIC_STATUS: string
export const TEXT_MAX: number
export const NICK_MAX: number
export const ANONYMOUS: string
export const IDEA_LIST_PATH: string
export function cleanIdea(input: unknown): { text: string; nick: string; error?: undefined } | { error: string }
export function ideaView(row: unknown): { id: number; text: string; nick: string; date?: string } | undefined
export function rescanIdea(item: unknown): { id: number; text: string; nick: string; date?: string } | undefined
export function ideaAdminRow(row: Record<string, unknown>): Record<string, unknown>
