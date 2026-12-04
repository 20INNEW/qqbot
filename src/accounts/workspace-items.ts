/**
 * The group part of a member's "我的问答" object (#735), one copy for the origin's sync
 * (src/accounts/workspace.ts, rawMessageId) and the group Worker's cloud writer (#334 第 7 项,
 * src/accounts/cloud-workspace.ts, ids from crypto.subtle). Same rows, same ids, same items:
 * test/cloud-workspace.ts keeps both builds equal. No Node or config imports: the Worker bundles this file.
 */
import { jevDerived } from '../jev-boundary.js';
import { pairTurnsWith, type IdOf } from '../dashboard/projection-core.js';
import type { SessionEntry } from '../session-types.js';
import { ANSWER_MAX, INDEX_LIMITS, INDEX_VERSION, QUESTION_MAX, cut, type IndexItem, type MemberIndex } from './workspace-index.js';

/**
 * The members' group messages in `groups` (#348: the bot logs every group message as context, so plain chat is not a
 * question), each with 夹夹's answer when it was paired like the public Q&A. Log order. `keep` drops rows before
 * anything else looks at them (the origin's cut-off for cloud groups, #334 第 7 项); pairing still sees every row.
 */
export function groupItemsWith(idOf: IdOf, entries: SessionEntry[], qqIds: Iterable<number>, groups: number[], keep: (e: SessionEntry) => boolean = () => true): Map<number, IndexItem[]> {
  const wanted = new Set(qqIds), out = new Map<number, IndexItem[]>();
  const answers = new Map(pairTurnsWith(idOf, entries, groups).map(p => [idOf(p.q), p.a.text]));
  for (const e of entries) {
    const qq = Number(e.userId);
    if (e.kind !== 'group' || e.role !== 'user' || !wanted.has(qq) || !groups.includes(Number(e.groupId)) || jevDerived(e) || typeof e.text !== 'string' || !e.text.trim() || !keep(e)) continue;
    const id = idOf(e), answer = answers.get(id);
    const list = out.get(qq) ?? [];
    list.push({ id, t: e.t, question: cut(e.text, QUESTION_MAX), ...(answer !== undefined ? { answer: cut(answer, ANSWER_MAX) } : {}) });
    out.set(qq, list);
  }
  return out;
}

/** Newest first, then by id; at most INDEX_LIMITS.group. The order both writers store and the reader expects. */
export function sortGroupItems(items: IndexItem[]): IndexItem[] {
  return [...items].sort((a, b) => b.t.localeCompare(a.t) || a.id.localeCompare(b.id)).slice(0, INDEX_LIMITS.group);
}

export function buildMemberIndex(qq: string, group: IndexItem[], own: IndexItem[], at: string): MemberIndex {
  return { v: INDEX_VERSION, qq, at, group: sortGroupItems(group), private: own.slice(0, INDEX_LIMITS.private) };
}
