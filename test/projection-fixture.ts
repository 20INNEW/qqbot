// Synthetic projection at the size of the staging copy (#335). No real rows: every name, nickname
// and sentence is generated here. Sizes follow the staging counts of 2026-10-15:
// public_messages 1710 (about 1.0 MB of text), public_turns 826, public_knowledge 895,
// review_candidates 2659 (about 1.7 MB of payload), topic_labels 1135, dashboard_pseudonyms and member_nicks 103.
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { D1Like, D1StatementLike } from '../src/db/sql.js';

export const SIZES = { messages: 1710, turns: 826, knowledge: 895, reviews: 2659, assignments: 1135, members: 103, entries: 300, reports: 40, topics: 8 };

const hex = (n: number, width = 24) => n.toString(16).padStart(width, '0');
export const messageId = (n: number) => createHash('sha256').update(`synthetic-message-${n}`).digest('hex').slice(0, 24);

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}

const WORDS = ['缓存', '上下文', '模型', '工具调用', '向量库', '检索', '评测', '提示词', '回退', '队列', '延迟', '并发', '日志', '部署', '权限', '流式输出', '超时', '重试', '分片', '索引', '代理', '会话', '记忆', '摘要'];
const LATIN = ['agent', 'prompt', 'token', 'cache', 'worker', 'eval', 'retry', 'stream'];
const NICK_HAN = ['青柠', '白桃', '山竹', '橘子', '芒果', '樱桃', '荔枝', '杨梅', '柚子', '蓝莓', '石榴', '椰子', '菠萝'];

function sentence(r: () => number, chars: number, nicks: string[]): string {
  let out = '';
  while ([...out].length < chars) {
    const roll = r();
    if (roll < 0.04 && nicks.length) out += `${nicks[Math.floor(r() * nicks.length)]}说`;
    else if (roll < 0.12) out += ` ${LATIN[Math.floor(r() * LATIN.length)]} `;
    else out += WORDS[Math.floor(r() * WORDS.length)];
    out += r() < 0.15 ? '，' : r() < 0.05 ? '。' : '';
  }
  return out;
}

export interface Seeded { questionIds: string[]; standaloneIds: string[]; codes: Map<string, string>; knowledgeIds: string[]; topics: string[]; entryIds: string[] }

/** Seeds every projection table (plus entries, kv_state projection meta, topic_nodes/topic_labels) at the staging size. Deterministic. */
export function seedProjection(raw: DatabaseSync, sizes = SIZES): Seeded {
  const r = rng(335);
  raw.exec('BEGIN');
  const nicks: string[] = [];
  const insertPseudonym = raw.prepare('INSERT INTO dashboard_pseudonyms(hash, seq, nick) VALUES (?,?,?)');
  for (let i = 1; i <= sizes.members; i++) {
    const nick = i % 9 === 0 ? `${LATIN[i % LATIN.length]}${i}` : `${NICK_HAN[i % NICK_HAN.length]}${NICK_HAN[(i * 7) % NICK_HAN.length]}${i % 3 === 0 ? '酱' : ''}`;
    nicks.push(nick);
    insertPseudonym.run(hex(i, 16), i, nick);
  }
  const meta = raw.prepare("INSERT INTO kv_state(namespace, key, value, updated_at) VALUES ('projection',?,?,?)");
  const metaAt = '2026-10-01T00:00:00.000Z';
  meta.run('public_enabled', '1', metaAt);
  meta.run('entries_visitor_scope', 'featured', metaAt);
  meta.run('admin_label', '群友1', metaAt);
  meta.run('join', JSON.stringify({ text: '合成的加群说明' }), metaAt);

  const insertMessage = raw.prepare('INSERT INTO public_messages(id, t, role, speaker, text) VALUES (?,?,?,?,?)');
  const insertDashboard = raw.prepare('INSERT INTO dashboard_messages(id, t, role, speaker, text, group_id, qa_code) VALUES (?,?,?,?,?,1,?)');
  const insertTurn = raw.prepare('INSERT INTO public_turns(question_id, answer_id, linked_by, context_ids) VALUES (?,?,?,?)');
  const setCode = raw.prepare('UPDATE dashboard_messages SET qa_code = ? WHERE id = ?');
  const base = Date.parse('2026-06-01T00:00:00.000Z');
  const questionIds: string[] = [];
  const standaloneIds: string[] = [];
  const codes = new Map<string, string>();
  let n = 0;
  let clock = base;
  const message = (role: 'user' | 'bot', chars: number) => {
    const id = messageId(n++);
    clock += Math.floor(r() * 3_600_000) + 60_000;
    const speaker = role === 'bot' ? 'bot' : `群友${1 + Math.floor(r() * sizes.members)}`;
    const t = new Date(clock).toISOString();
    const text = sentence(r, chars, nicks);
    insertMessage.run(id, t, role, speaker, text);
    insertDashboard.run(id, t, role, speaker, text, null);
    return id;
  };
  // A pair per turn. Short questions, long answers: about 1.0 MB in all.
  for (let i = 0; i < sizes.turns; i++) {
    const q = message('user', 60 + Math.floor(r() * 60));
    const a = message('bot', 220 + Math.floor(r() * 160));
    const context = i > 0 && i % 25 === 0 ? [questionIds[questionIds.length - 1]] : [];
    insertTurn.run(q, a, i % 10 === 0 ? 'legacy' : 'recorded', JSON.stringify(context));
    let code = q.slice(0, 8);
    while ([...codes.values()].includes(code)) code = q.slice(0, code.length + 1);
    setCode.run(code, q);
    codes.set(q, code);
    questionIds.push(q);
  }
  while (n < sizes.messages) standaloneIds.push(message('user', 80 + Math.floor(r() * 80)));

  const insertKnowledge = raw.prepare('INSERT INTO public_knowledge(id, created_at, kind, topic, summary, confidence, source_ids) VALUES (?,?,?,?,?,?,?)');
  const knowledgeIds: string[] = [];
  for (let i = 0; i < sizes.knowledge; i++) {
    const id = `k-${hex(i, 6)}`;
    const q = questionIds[i % questionIds.length];
    const created = new Date(base + i * 7_200_000).toISOString();
    insertKnowledge.run(id, created, ['qa', 'discussion', 'reference'][i % 3], sentence(r, 14, nicks), sentence(r, 90, nicks), i % 4 ? 'high' : 'low', JSON.stringify([q]));
    knowledgeIds.push(id);
  }

  const topics: string[] = [];
  const nodeTime = '2026-10-01T00:00:00.000Z';
  const insertNode = raw.prepare('INSERT INTO topic_nodes(id, name, intro, parent_id, position, created_at, updated_at) VALUES (?,?,?,?,?,?,?)');
  for (let i = 0; i < sizes.topics; i++) {
    const id = `topic-${i}`;
    topics.push(id);
    insertNode.run(id, `合成话题${i}`, '合成简介', null, i, nodeTime, nodeTime);
    insertNode.run(`${id}-a`, '入门', '', id, 0, nodeTime, nodeTime);
    insertNode.run(`${id}-b`, '进阶', '', id, 1, nodeTime, nodeTime);
  }
  const insertLabel = raw.prepare(`INSERT INTO topic_labels(kind, content_id, topic_id, sub_id, tags, status, source, model, confidence, locked, updated_at)
    VALUES (?,?,?,?,'[]','applied','human',NULL,NULL,1,?)`);
  for (let i = 0; i < sizes.assignments; i++) {
    const qa = i < questionIds.length * 0.8;
    const content = qa ? questionIds[i] : knowledgeIds[i - Math.floor(questionIds.length * 0.8)];
    const topic = topics[i % topics.length];
    insertLabel.run(qa ? 'qa' : 'knowledge', content, topic, i % 3 === 0 ? null : `${topic}-${i % 2 ? 'a' : 'b'}`, nodeTime);
  }

  const insertReport = raw.prepare('INSERT INTO public_reports(id, kind, date, body) VALUES (?,?,?,?)');
  for (let i = 0; i < sizes.reports; i++) {
    const id = hex(i + 1, 64);
    const kind = i % 4 === 0 ? 'weekly' : 'daily';
    const date = new Date(base + i * 86_400_000).toISOString().slice(0, 10);
    insertReport.run(id, kind, date, JSON.stringify({ id, kind, date, from: date, to: date, content: sentence(r, 300, nicks), publicId: `${kind}-${date}`, sourceIds: [questionIds[i]], generatedSummary: true }));
  }

  const insertReview = raw.prepare('INSERT INTO review_candidates(kind, id, payload, approved) VALUES (?,?,?,?)');
  const messageReviews = sizes.reviews - sizes.knowledge;
  for (let i = 0; i < messageReviews; i++) {
    const id = i < sizes.messages ? messageId(i) : messageId(100000 + i);
    const role = i < sizes.messages ? (raw.prepare('SELECT role FROM public_messages WHERE id = ?').get(id) as { role: string }).role : 'user';
    insertReview.run('message', id, JSON.stringify({ id, t: new Date(base + i * 60_000).toISOString(), role, speaker: role === 'bot' ? 'bot' : `群友${1 + (i % sizes.members)}`, text: sentence(r, 200, nicks) }), i < sizes.messages ? 1 : 0);
  }
  for (let i = 0; i < sizes.knowledge; i++) {
    const id = knowledgeIds[i];
    insertReview.run('knowledge', id, JSON.stringify({ id, createdAt: new Date(base + i * 7_200_000).toISOString(), kind: 'qa', topic: sentence(r, 14, nicks), summary: sentence(r, 120, nicks), confidence: 'high', sourceIds: [questionIds[i % questionIds.length]] }), 1);
  }
  const insertAudit = raw.prepare('INSERT INTO review_audit(at, action, unit_id, detail) VALUES (?,?,?,?)');
  for (let i = 0; i < 400; i++) insertAudit.run(new Date(base + i * 60_000).toISOString(), 'approve', `message:${messageId(i)}`, '');

  const insertEntry = raw.prepare(`INSERT INTO entries(id, title, conclusion, points, type, discussion, topic_id, step, as_of, may_expire, status, featured, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insertEntrySource = raw.prepare('INSERT INTO entry_sources(entry_id, source_id) VALUES (?, ?)');
  const insertRevision = raw.prepare('INSERT INTO entry_revisions(entry_id, at, summary) VALUES (?,?,?)');
  const entryIds: string[] = [];
  for (let i = 0; i < sizes.entries; i++) {
    const id = `entry-${i}`;
    const at = new Date(base + i * 3_600_000).toISOString();
    insertEntry.run(id, sentence(r, 16, nicks), sentence(r, 80, nicks), JSON.stringify([sentence(r, 40, nicks), sentence(r, 40, nicks)]), 'method', null, topics[i % topics.length], i % 2, at.slice(0, 10), 0, i % 5 ? 'published' : 'draft', i % 3 ? 1 : 0, at, at);
    insertEntrySource.run(id, questionIds[i % questionIds.length]);
    insertRevision.run(id, at, '初稿');
    entryIds.push(id);
  }
  raw.exec('COMMIT');
  return { questionIds, standaloneIds, codes, knowledgeIds, topics, entryIds };
}

export interface D1Counter { queries: number; rowsReturned: number; rowsScanned: number; reset(): void }

/**
 * Wraps a D1 stand-in and counts statements and rows. `rowsScanned` adds the row count of every
 * table a statement scans without an index (EXPLAIN QUERY PLAN "SCAN <table>"), which is what D1
 * bills as rows read; an indexed lookup counts the rows it returns.
 */
export function countingD1(db: D1Like, raw: DatabaseSync): { db: D1Like; counter: D1Counter } {
  const plans = new Map<string, string[]>();
  const scanned = (sql: string, values: unknown[]) => {
    if (!/^\s*select\b/i.test(sql)) return 0;
    let tables = plans.get(sql);
    if (!tables) {
      const plan = raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(values.map(() => null))) as { detail: string }[];
      tables = plan.map(row => /^SCAN (\w+)( USING (?:COVERING )?INDEX)?/.exec(row.detail)).filter(m => m && !m[2]).map(m => m![1]);
      plans.set(sql, tables);
    }
    return tables.reduce((sum, table) => sum + Number((raw.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n), 0);
  };
  const counter: D1Counter = { queries: 0, rowsReturned: 0, rowsScanned: 0, reset() { this.queries = 0; this.rowsReturned = 0; this.rowsScanned = 0; } };
  const wrap = (sql: string, inner: D1StatementLike, values: unknown[] = []): D1StatementLike => ({
    bind: (...v) => wrap(sql, inner.bind(...v), v),
    async first<T>() { counter.queries++; const row = await inner.first<T>(); counter.rowsReturned += row ? 1 : 0; counter.rowsScanned += scanned(sql, values); return row; },
    async all<T>() { counter.queries++; const out = await inner.all<T>(); counter.rowsReturned += out.results.length; counter.rowsScanned += scanned(sql, values); return out; },
    async run() { counter.queries++; return inner.run(); },
    // batch hands the wrapped statement back to the inner binding.
    ...({ inner } as object),
  });
  return {
    counter,
    db: {
      prepare: sql => wrap(sql, db.prepare(sql)),
      batch: statements => { counter.queries++; return db.batch(statements.map(s => (s as unknown as { inner: D1StatementLike }).inner)); },
    },
  };
}
