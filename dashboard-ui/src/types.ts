// Shapes returned by the dashboard API (public and admin).
export type Message = { id: string; t: string; role: 'user' | 'bot'; speaker: string; text: string; approved?: boolean; /** #741: the speaker's level, unless hidden. */ level?: Level }
/** #741: a contributor level as public pages show it. */
export type Level = { rank: 1 | 2 | 3 | 4; name: string; months: number }
export type Knowledge = { id: string; topic: string; summary: string; kind: string; confidence: string; sourceIds?: string[]; sourceRefs?: { id: string }[]; approved?: boolean }
export type ContentTopic = { id: string; slug: string; name: string }
export type Conversation = { kind: 'qa'; id: string; code?: string; path?: string; lowInfo?: true; /** Date and answer opening when the question title would not tell two rows apart (#1710). */ listSubtitle?: string; t: string; question: Message; answer: Message; linkedBy: 'recorded' | 'legacy'; context?: Message[]; topic?: ContentTopic } | { kind: 'standalone'; id: string; t: string; message: Message; topic?: ContentTopic }
export type PageData<T> = { items: T[]; total: number; page: number; pageSize: number; topicCounts?: Record<string, number>; knowledge?: Knowledge[]; knowledgeTotal?: number; knowledgePage?: number; knowledgePageSize?: number; qaCount?: number; otherCount?: number; index?: number }
export type Stats = { totalUser: number; totalBot: number; activeSpeakers: number; dailyTrend: { date: string; user: number; bot: number }[]; from?: string; to?: string; latestDay?: string | null; rollup?: 'ok' | 'empty' | 'unproduced' }
export type GroupReport = { id: string; kind: 'daily' | 'weekly'; date: string; from: string; to: string; content: string; sourceIds: string[]; publicId?: string; detailUrl?: string; digest?: { version: 1; overview: string; items: { sourceId: string; title: string; reason: string; discussionUrl: string; originalUrls: string[] }[] }; citedMost?: CitedMost[]; levelUps?: LevelUps }
/** #741: 本周升级的人, named only with attribution on. */
export type LevelUps = { named: { name: string; profile: string; rank: number; level: string }[]; others: number }
/** #734: the week's most cited messages, by people who turned attribution on. */
export type CitedMost = { name: string; profile: string; kind: 'qa' | 'standalone'; id: string; path?: string; text: string; count: number }
export type Meta = { automation?: { enabled: boolean; lastUpdate: string | null; lastIngestedAt?: string | null; lastPublishedAt?: string | null; state: string; schedule: string };  enabled: boolean; historyStartDate: string | null; description: string; limitations: string; deletionNotice: string; join?: JoinInfo | null; environment?: string; mcpEnabled?: boolean }
/** How to join (#223), from the maintainer's `dashboard.join`; absent until filled in. */
export type JoinInfo = { text: string; url?: string; label?: string }
export type Interview = { id: string; title: string; company: string; role: string; round: string; date: string; questions: string[]; reverseQuestions: string[]; experience: string[] }
// `related` is on the detail only: knowledge-base entries per question index (#224).
export type InterviewResults = { items: Interview[]; total: number; companies?: string[]; roles?: string[]; rounds?: string[]; related?: Record<string, EntryRef[]> }
export type EntryRef = { id: string; title: string; type: EntryType }
/** `/api/public/interviews?view=recurring`: questions asked in several interviews. */
export type RecurringQuestion = { text: string; count: number; entry: EntryRef | null }

// Entries and topics (#218). Field names follow src/entries/public.ts.
export type EntryType = 'method' | 'concept' | 'comparison' | 'link' | 'career' | 'industry' | 'discussion'
export type PublicEntry = {
  /** `/a/<id>-<slug>` (#794). Absent from an origin that predates it. */
  id: string; path?: string; title: string; conclusion: string; points: string[]; type: EntryType
  discussion: { sides: { label: string; reasons: string[] }[]; consensus: string } | null
  topic: { id: string; name: string } | null; step: number | null; stepName: string | null
  asOf: string; mayExpire: boolean; featured: boolean; sourceIds: string[]; relatedIds: string[]; createdAt: string; updatedAt: string
}
/** #734: who an entry came from, as this viewer sees them. `profile` only for people who turned attribution on: /u/<profile>. */
export type Contributor = { name: string; profile?: string; level?: Level }
export type PublicEntryDetail = PublicEntry & { revisions: { at: string; summary: string }[]; contributors?: Contributor[] }
/** #734: a contributor page. */
export type ContributorProfile = { name: string; link: string | null; entries: PublicEntry[]; total: number; level?: Level }
/** #734: the workspace setting. */
/** #741: my level in the workspace. */
export type WorkspaceLevel = { hidden: boolean; level: (Level & { score: number; items: { label: string; count: number; points: number }[]; next: { rank: number; name: string; need: number } | null; perks: string[] }) | null; levelUp: { rank: number; name: string } | null }
export type AttributionSetting = { canEnable: boolean; attribution: { enabled: boolean; name: string; link: string | null; updatedAt: string } | null }
/** Folders count answers only (`entryCount`, #905, #906). */
/** `/api/public/topics`: folders plus `unclassifiedCount` are `total` (#1334). Both are absent from older responses. */
export type TopicList = { items: TopicSummary[]; total?: number; unclassifiedCount?: number }
export type TopicSummary = { id: string; slug: string; name: string; intro: string; steps: { index: number; name: string; slug?: string; count: number }[]; entryCount: number }
export type TopicDetail = { id: string; name: string; intro: string; steps: { index: number; name: string; slug?: string; entries: PublicEntry[] }[]; unstepped: PublicEntry[] }
export type EntryStats = { total: number; newThisWeek: number; updatedThisWeek: number; hotTopics: { id: string; name: string; count: number }[] }

/** #1208: one public week of picks. `path` of an item is a public Q&A or answer address. */
export type WeeklyPickItem = { title: string; summary: string; path: string; date?: string }
export type WeeklyPicks = { week: string; weekEnd: string; title: string; intro: string; generatedAt?: string; items: WeeklyPickItem[] }
export type WeeklyPicksRow = { week: string; weekEnd: string; title: string; intro: string; count: number; path: string }
