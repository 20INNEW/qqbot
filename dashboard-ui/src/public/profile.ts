// 我的画像 (#1167) on the owner API of #1157 (gateway/worker/profile-route.js). Pure rules, so they are
// unit-tested; the page is ProfilePage.tsx.
import { beijingDay } from './entries.ts'

export const PROFILE_PATH = '/api/workspace/profile'
export const PROFILE_PAGE = '/home/profile'
/** Same limit as TEXT_MAX in src/profiles/facts.ts; the server checks it again with the banned list. */
export const PROFILE_TEXT_MAX = 80

export type ProfileBasis = { at: string; question: string }
export type ProfileFact = {
  id: string; category: string; label: string; text: string; origin: 'model' | 'user'
  observedAt: string; eventAt: string | null; updatedAt: string; expired: boolean; basis: ProfileBasis[]
}
/** `key` is an opaque hash for a group (no group number) and "web" for the web account. */
export type ProfileScope = { kind: 'group' | 'web'; key: string; paused: boolean; facts: ProfileFact[] }
export type Profile = { scopes: ProfileScope[] }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => typeof v === 'string'
const isFact = (v: unknown): v is ProfileFact => isRecord(v) && str(v.id) && str(v.label) && str(v.text) && str(v.observedAt)
  && (v.eventAt === null || str(v.eventAt)) && typeof v.expired === 'boolean' && Array.isArray(v.basis) && v.basis.every(b => isRecord(b) && str(b.at) && str(b.question))
const isScope = (v: unknown): v is ProfileScope => isRecord(v) && (v.kind === 'group' || v.kind === 'web') && str(v.key) && Array.isArray(v.facts) && v.facts.every(isFact)
/** The GET and POST answer: `{scopes: [...]}`, every fact with the fields the page shows. */
export const isProfile = (v: unknown): v is Profile => isRecord(v) && Array.isArray(v.scopes) && v.scopes.every(isScope)

export type ScopeView = ProfileScope & { title: string }
/**
 * Groups first, numbered by key so the names stay put when an edit reorders the answer; the web last.
 * One group is just 「QQ 群」. Empty scopes are dropped (a scope whose last fact was deleted).
 */
export function scopeViews(profile: Profile): ScopeView[] {
  const groups = profile.scopes.filter(s => s.kind === 'group' && s.facts.length).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  const web = profile.scopes.filter(s => s.kind === 'web' && s.facts.length)
  return [
    ...groups.map((s, i) => ({ ...s, title: groups.length > 1 ? `QQ 群 ${i + 1}` : 'QQ 群' })),
    ...web.map(s => ({ ...s, title: '网页' })),
  ]
}
export const factCount = (profile: Profile) => profile.scopes.reduce((n, s) => n + s.facts.length, 0)
/** Facts 夹夹 still uses: not expired, in a group that is not paused. */
export const liveCount = (profile: Profile) => profile.scopes.reduce((n, s) => n + (s.paused ? 0 : s.facts.filter(f => !f.expired).length), 0)

const day = (t: string) => { try { return beijingDay(t) } catch { return '' } }
/** 「2026-10-12 记下」 (Beijing day of the newest source turn), plus the event's own date when it has one. */
export function factDates(f: Pick<ProfileFact, 'observedAt' | 'eventAt'>): string[] {
  return [day(f.observedAt) && `${day(f.observedAt)} 记下`, f.eventAt && `事情在 ${f.eventAt}`].filter((x): x is string => !!x)
}
export const basisDay = (b: ProfileBasis) => day(b.at)

/** One line, whitespace folded, as the server stores it (cleanFactText). */
export const cleanDraft = (text: string) => text.replace(/\s+/gu, ' ').trim()
/** The length check the page can make before sending; the banned list stays on the server. */
export function draftProblem(text: string): string | null {
  const n = [...cleanDraft(text)].length
  if (n < 2) return '至少写 2 个字'
  if (n > PROFILE_TEXT_MAX) return `最多 ${PROFILE_TEXT_MAX} 个字`
  return null
}

const mapFacts = (p: Profile, fn: (f: ProfileFact) => ProfileFact | null): Profile =>
  ({ scopes: p.scopes.map(s => ({ ...s, facts: s.facts.flatMap(f => fn(f) ?? []) })) })
/** The optimistic edit: what the server does on success (the fact becomes the owner's and is live again). */
export const withEdit = (p: Profile, id: string, text: string, now = new Date().toISOString()): Profile =>
  mapFacts(p, f => f.id === id ? { ...f, text, origin: 'user', expired: false, updatedAt: now } : f)
export const withoutFact = (p: Profile, id: string): Profile => mapFacts(p, f => f.id === id ? null : f)
/** Undo one optimistic change: put the old fact back where it was, leaving other changes alone. */
export function withFact(p: Profile, scopeKey: string, index: number, fact: ProfileFact): Profile {
  return {
    scopes: p.scopes.map(s => {
      if (s.key !== scopeKey) return s
      const rest = s.facts.filter(f => f.id !== fact.id)
      return { ...s, facts: [...rest.slice(0, index), fact, ...rest.slice(index)] }
    }),
  }
}
/** Where a fact sits, for undo. */
export function locate(p: Profile, id: string): { scopeKey: string; index: number; fact: ProfileFact } | null {
  for (const s of p.scopes) {
    const index = s.facts.findIndex(f => f.id === id)
    if (index >= 0) return { scopeKey: s.key, index, fact: s.facts[index] }
  }
  return null
}

const CATEGORY_TONE: Record<string, string> = {
  level: 'bg-chip-method text-chip-method-ink', learning: 'bg-chip-read text-chip-read-ink', goal: 'bg-chip-career text-chip-career-ink',
  preference: 'bg-chip-concept text-chip-concept-ink', status: 'bg-chip-company text-chip-company-ink',
}
/** The chip tint for `level:<领域>` and the four plain categories; anything newer stays grey. */
export const categoryTone = (category: string) => CATEGORY_TONE[category.split(':')[0]] ?? 'bg-secondary text-foreground'

/** The workspace line (#1167): how many facts, or that nothing is kept yet. */
export const summaryNote = (p: Profile) => {
  const n = factCount(p)
  return n ? `夹夹记了 ${n} 条关于你的背景，用来调整回答的深浅` : '夹夹还没记下关于你的背景'
}
