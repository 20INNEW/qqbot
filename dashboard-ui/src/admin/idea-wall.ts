// 后台「点子墙」(#1283): the wire shape of gateway/worker/ideas-route.js (admin side) and the pure rules the panel uses.
export const IDEA_ADMIN_PATH = '/api/admin/ideas'
export type IdeaState = 'pending' | 'published' | 'withdrawn'
export interface IdeaAdminRow { id: number; text: string; nick: string; state: IdeaState; submittedAt: string; reviewedAt?: string }
export interface IdeaAdminList { items: IdeaAdminRow[]; total?: number; next?: string }

const STATES: readonly IdeaState[] = ['pending', 'published', 'withdrawn']
export const IDEA_STATE_LABEL: Record<IdeaState, string> = { pending: '待审', published: '展示中', withdrawn: '已撤回' }
export const canShow = (row: IdeaAdminRow) => row.state !== 'published'
export const canHide = (row: IdeaAdminRow) => row.state === 'published'

export function isIdeaAdminList(value: unknown): value is IdeaAdminList {
  if (!value || typeof value !== 'object' || !Array.isArray((value as IdeaAdminList).items)) return false
  return (value as IdeaAdminList).items.every(row => !!row && typeof row === 'object' && Number.isSafeInteger(row.id)
    && typeof row.text === 'string' && typeof row.nick === 'string' && STATES.includes(row.state) && typeof row.submittedAt === 'string')
}
