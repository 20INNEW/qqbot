import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APPLIED_CONFIDENCE, applyClassifyReply, buildClassifyRequest, classifyItemsFromPublic,
  type ClassifyStore, type Folder,
} from '../src/topics/classify.js';
import { TOPIC_CLASSIFIER_MODEL } from '../src/topics/model-id.js';

const qa = (n: string) => n.repeat(24);
const FOLDERS: Folder[] = [
  { id: 'agent-engineering', name: 'Agent 工程', intro: '记忆和工具', steps: ['记忆'], stepIds: ['agent-engineering-s0'] },
  { id: 'models', name: '大模型', intro: '选型', steps: [], stepIds: [] },
];

type StoredRow = { topicId: string; subId: string | null; tags: string[]; status: string; source: string; model: string | null; confidence: number | null; locked: boolean };
function memStore(): ClassifyStore & { rows: Map<string, StoredRow> } {
  const rows = new Map<string, StoredRow>();
  return {
    rows,
    getAssignment(kind, contentId) {
      return rows.get(`${kind}:${contentId}`) ?? null;
    },
    assign(input) {
      const k = `${input.kind}:${input.contentId}`;
      const existing = rows.get(k);
      if (existing?.locked && input.source !== 'human') return 'locked';
      rows.set(k, {
        topicId: input.topicId,
        subId: input.subId ?? null,
        tags: input.tags ?? [],
        status: input.status ?? (input.source === 'human' ? 'applied' : 'pending'),
        source: input.source,
        model: input.model ?? null,
        confidence: input.confidence ?? null,
        locked: input.source === 'human',
      });
      return 'saved';
    },
  };
}

function reply(rows: unknown[]): string {
  return JSON.stringify(rows);
}

test('high confidence is applied on DeepSeek V4.1 Flash; low confidence stays pending', () => {
  const store = memStore();
  const high = { kind: 'qa' as const, id: qa('a'), text: '怎么给 agent 做记忆？' };
  const low = { kind: 'qa' as const, id: qa('b'), text: '随便聊聊' };
  const child = FOLDERS[0].stepIds?.[0];
  assert.equal(child, 'agent-engineering-s0');
  const applied = applyClassifyReply(store, reply([
    { id: high.id, topicId: 'agent-engineering', subId: child, tags: ['记忆', ' bad tag', '记忆'], confidence: 0.8 },
    { id: low.id, topicId: 'models', subId: null, tags: ['选型'], confidence: 0.79 },
  ]), [high, low], FOLDERS, '2026-10-14T00:00:00.000Z');
  assert.deepEqual(applied, { saved: 1, pending: 1, locked: 0, invalid: 0 });
  const saved = store.rows.get(`qa:${high.id}`)!;
  assert.equal(saved.model, TOPIC_CLASSIFIER_MODEL);
  assert.equal(saved.status, 'applied');
  assert.equal(saved.subId, child);
  assert.deepEqual(saved.tags, ['记忆']);
  assert.equal(saved.source, 'model');
  const pending = store.rows.get(`qa:${low.id}`)!;
  assert.equal(pending.status, 'pending');
  assert.equal(pending.model, TOPIC_CLASSIFIER_MODEL);
});

test('a locked human assignment is not overwritten', () => {
  const store = memStore();
  const item = { kind: 'qa' as const, id: qa('c'), text: '已经人工改过' };
  store.assign({ kind: 'qa', contentId: item.id, topicId: 'models', source: 'human' }, '2026-10-14T00:00:00.000Z');
  const again = applyClassifyReply(store, reply([{ id: item.id, topicId: 'agent-engineering', subId: null, tags: [], confidence: 0.99 }]), [item], FOLDERS);
  assert.equal(again.locked, 1);
  const row = store.rows.get(`qa:${item.id}`)!;
  assert.equal(row.topicId, 'models');
  assert.equal(row.locked, true);
  assert.equal(row.model, null);
});

test('invalid model output writes nothing', () => {
  const store = memStore();
  const item = { kind: 'knowledge' as const, id: 'know-1', text: '摘要' };
  assert.throws(() => applyClassifyReply(store, 'not json', [item], FOLDERS), /JSON|Unexpected/);
  assert.equal(store.getAssignment('knowledge', item.id), null);
  const skipped = applyClassifyReply(store, reply([{ id: item.id, topicId: 'nope', subId: null, tags: [], confidence: 0.9 }]), [item], FOLDERS);
  assert.equal(skipped.invalid, 1);
  assert.equal(store.getAssignment('knowledge', item.id), null);
});

test('a bot post is dropped before classification; a member discussion and a Q&A pair stay', () => {
  const memberId = qa('a');
  const botId = qa('b');
  const pairId = qa('c');
  const botText = '我是夹夹，这是一段自我介绍';
  const items = classifyItemsFromPublic(
    [
      { kind: 'qa', id: pairId, question: { text: '问一句' }, answer: { text: '答一句' } },
      { kind: 'standalone', id: memberId, message: { role: 'user', text: '群友在聊招聘 JD' } },
      { kind: 'standalone', id: botId, message: { role: 'bot', text: botText } },
    ],
    [{ id: 'know-1', topic: '标题', summary: '摘要' }],
  );
  assert.equal(items.some(item => item.id === botId || item.text.includes(botText)), false);
  const member = items.find(item => item.id === memberId);
  assert.equal(member?.kind, 'qa');
  assert.equal(member?.discussion, true);
  const pair = items.find(item => item.id === pairId);
  assert.equal(pair?.discussion, undefined);
  assert.equal(pair?.text.includes('问一句'), true);
  assert.equal(pair?.text.includes('答一句'), true);
  assert.equal(items.some(item => item.kind === 'knowledge' && item.id === 'know-1'), true);
  const request = buildClassifyRequest([{ id: 'agent-engineering', name: 'Agent 工程', intro: '', steps: [] }], [member!]);
  assert.equal(request.user.includes(botText), false);
  assert.equal(APPLIED_CONFIDENCE, 0.8);
});
