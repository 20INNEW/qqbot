/**
 * Which topic folder a public answer sits in (#1065).
 * An answer's own topicId wins. With none, a migrated 精华 (`knowledge-<id>`) uses that item's
 * applied folder, then the first source whose applied Q&A folder is still in the catalog.
 * A topicId that names a missing folder stays empty: it is not replaced by a classification.
 * Pending rows are not in `placements`.
 */
export interface AppliedPlacement {
  kind: 'qa' | 'knowledge';
  contentId: string;
  topicId: string;
  subId: string | null;
}

export interface FolderTopic {
  id: string;
  name: string;
  steps: readonly string[];
  stepIds?: readonly string[];
}

export function placementKey(kind: AppliedPlacement['kind'], contentId: string): string {
  return `${kind}\0${contentId}`;
}

export function indexPlacements(rows: readonly AppliedPlacement[]): Map<string, AppliedPlacement> {
  const out = new Map<string, AppliedPlacement>();
  for (const row of rows) {
    if ((row.kind !== 'qa' && row.kind !== 'knowledge') || !row.contentId || !row.topicId) continue;
    out.set(placementKey(row.kind, row.contentId), row);
  }
  return out;
}

function fromPlacement(row: AppliedPlacement | undefined, topics: ReadonlyMap<string, FolderTopic>): { topic: FolderTopic; step: number | null } | undefined {
  if (!row) return undefined;
  const topic = topics.get(row.topicId);
  if (!topic) return undefined;
  const index = row.subId == null ? -1 : topic.stepIds?.indexOf(row.subId) ?? -1;
  return { topic, step: index >= 0 ? index : null };
}

export function answerFolder(
  entry: { id: string; topicId: string | null; step: number | null; sourceIds: readonly string[] },
  topics: readonly FolderTopic[],
  placements: ReadonlyMap<string, AppliedPlacement>,
): { topic: FolderTopic | undefined; step: number | null } {
  const byTopic = new Map(topics.map(topic => [topic.id, topic]));
  if (entry.topicId) {
    const topic = byTopic.get(entry.topicId);
    if (!topic) return { topic: undefined, step: null };
    const step = entry.step != null && entry.step < topic.steps.length ? entry.step : null;
    return { topic, step };
  }
  if (entry.id.startsWith('knowledge-')) {
    const placed = fromPlacement(placements.get(placementKey('knowledge', entry.id.slice('knowledge-'.length))), byTopic);
    if (placed) return placed;
  }
  for (const id of entry.sourceIds) {
    const placed = fromPlacement(placements.get(placementKey('qa', id)), byTopic);
    if (placed) return placed;
  }
  return { topic: undefined, step: null };
}

/**
 * #1334: the filter value for answers that sit in no folder. It is a reserved folder id (rules.ts refuses to create it),
 * so 「各文件夹 + 未归类 = 答案总数」 holds: an answer is in exactly one folder or in this bucket.
 */
export const UNCLASSIFIED_TOPIC = 'unclassified';
export const UNCLASSIFIED_NAME = '未归类';

/** One-line intros (at most 60 characters) for the folders that are public today, used only while the stored intro is empty. */
export const DEFAULT_FOLDER_INTROS: Readonly<Record<string, string>> = {
  'Agent 工程': 'Agent 的记忆、工具调用、评测和上线踩过的坑，群里问过的问题整理成答案。',
  '编程工具与选型': '编程工具、模型和框架怎么选、怎么用，各方案的对比与取舍。',
  '求职与学习': '求职面试、简历准备和学习路线方面的问答。',
};

/** The intro a visitor sees: the stored one, else the default for a known folder, else one built from the step names. A card is never blank. */
export function folderIntro(topic: { name: string; intro: string; steps: readonly string[] }): string {
  const stored = topic.intro.trim();
  if (stored) return stored;
  const known = DEFAULT_FOLDER_INTROS[topic.name];
  if (known) return known;
  const steps = topic.steps.slice(0, 3);
  return steps.length ? `${topic.name}：${steps.join('、')}等方面的答案。` : `${topic.name}方面整理好的答案。`;
}
