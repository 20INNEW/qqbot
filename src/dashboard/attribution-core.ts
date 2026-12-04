import type { Conversation, PublicMessage } from './projection-core.js';
import type { PublicEntry, PublicEntryDetail } from '../entries/public-types.js';
import { accountLike, presentSpeaker, type NicknameMaps } from './nicknames.js';

/**
 * How opt-in attribution (#734) changes a public response, shared by the origin (attributions.ts) and the
 * Worker (gateway/worker/contributors.js, #815). No Node or config imports: the Worker bundles this file, and
 * the calendar day comes in as a function so each side keeps its own report time zone.
 */
export interface Attributed { name: string; link: string | null }
/** internal pseudonym → chosen name */
export type AttributionMap = ReadonlyMap<string, Attributed>;
export const NO_ATTRIBUTIONS: AttributionMap = new Map();

/** The display maps with chosen names in place of the default ones, as speaker, in text and as a nickname replacement. */
export function withAttributions(maps: NicknameMaps, attr: AttributionMap): NicknameMaps {
  if (!attr.size) return maps;
  const display = new Map(maps.display), renamed = new Map<string, string>();
  for (const [internal, a] of attr) {
    if (accountLike(a.name)) continue;
    const before = display.get(internal);
    if (before) renamed.set(before, a.name);
    display.set(internal, a.name);
  }
  // alias stays the numbered 群友 X. Reply prefixes read it; speaker and body use display (#1641).
  return { ...maps, display, alias: maps.alias ?? maps.display, toDisplay: maps.toDisplay.map(([nick, shown]): [string, string] => [nick, renamed.get(shown) ?? shown]) };
}

/** Who spoke in a source: the asker (and the asker's earlier turn) of a Q&A, or the speaker of a single message. 夹夹 is not a contributor. */
function sourceIndex(conversations: readonly Conversation[]): Map<string, PublicMessage[]> {
  const out = new Map<string, PublicMessage[]>();
  for (const c of conversations) {
    const said = c.kind === 'qa' ? [...(c.context ?? []), c.question] : [c.message];
    out.set(c.id, said.filter(m => m.role === 'user'));
  }
  return out;
}

/** Internal pseudonyms of an entry's contributors: most source messages first, then in order of first appearance. */
export function entryContributors(sourceIds: readonly string[], conversations: readonly Conversation[], index = sourceIndex(conversations)): string[] {
  const count = new Map<string, number>();
  for (const id of sourceIds) for (const m of index.get(id) ?? []) count.set(m.speaker, (count.get(m.speaker) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1]).map(([speaker]) => speaker);
}

export interface Contributor { name: string; /** Only for people who turned attribution on: their public page /u/<profile>. */ profile?: string }
export function presentContributors(internal: readonly string[], maps: NicknameMaps, original: boolean, attr: AttributionMap): Contributor[] {
  return internal.map(speaker => {
    const a = attr.get(speaker);
    return { name: presentSpeaker({ role: 'user', speaker }, maps, original), ...(a && !accountLike(a.name) ? { profile: a.name } : {}) };
  });
}

/** GET /api/public/contributors?name=: only for a name that is on right now; anyone else (or off) is 404. */
export function contributorPage(params: URLSearchParams, attr: AttributionMap, entries: readonly PublicEntryDetail[], conversations: readonly Conversation[]) {
  const name = params.get('name') ?? '';
  if ([...params.keys()].some(k => k !== 'name') || params.getAll('name').length !== 1 || !name || [...name].length > 20) return { status: 400, body: { error: '参数无效' } };
  if (accountLike(name)) return { status: 404, body: { error: '没有这位贡献者' } };
  const found = [...attr].find(([, a]) => a.name === name);
  if (!found) return { status: 404, body: { error: '没有这位贡献者' } };
  const [internal, a] = found, index = sourceIndex(conversations);
  const mine = entries.filter(e => entryContributors(e.sourceIds, conversations, index).includes(internal))
    .sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
  const items = mine.map(({ revisions: _r, ...e }): PublicEntry => e);
  return { status: 200, body: { name: a.name, link: a.link, entries: items, total: items.length } };
}

export interface CitedMost { name: string; profile: string; kind: Conversation['kind']; id: string; path?: string; text: string; count: number }
/**
 * 周报「本周被引用最多的发言」: the week's source messages (by the report's own dates) cited by the most
 * visible entries, naming only people who turned attribution on. At most `limit`, most cited first.
 */
export function citedMostBy(day: (t: string) => string, report: { from: string; to: string }, entries: readonly Pick<PublicEntry, 'sourceIds'>[], conversations: readonly Conversation[], attr: AttributionMap,
  /** How this viewer sees a conversation (its text and permalink); speakers are matched on the stored one. */
  show: (c: Conversation) => Conversation = c => c, limit = 3): CitedMost[] {
  if (!attr.size) return [];
  const cited = new Map<string, number>();
  for (const e of entries) for (const id of new Set(e.sourceIds)) cited.set(id, (cited.get(id) ?? 0) + 1);
  const out: (CitedMost & { t: string })[] = [];
  for (const c of conversations) {
    const count = cited.get(c.id);
    const m = c.kind === 'qa' ? c.question : c.message;
    const a = m.role === 'user' ? attr.get(m.speaker) : undefined;
    const d = day(m.t);
    if (!count || !a || accountLike(a.name) || d < report.from || d > report.to) continue;
    const shown = show(c), text = [...(shown.kind === 'qa' ? shown.question : shown.message).text.trim()];
    out.push({ name: a.name, profile: a.name, kind: c.kind, id: c.id, ...(shown.kind === 'qa' && shown.path ? { path: shown.path } : {}), text: text.length > 60 ? `${text.slice(0, 60).join('')}…` : text.join(''), count, t: m.t });
  }
  return out.sort((x, y) => y.count - x.count || x.t.localeCompare(y.t)).slice(0, limit).map(({ t: _t, ...rest }) => rest);
}
