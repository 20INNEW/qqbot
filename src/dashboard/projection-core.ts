/**
 * The public projection's pure rules, one copy for the bot (public-service.ts) and the group Worker's cloud
 * review job (#334, src/dashboard/cloud-projection.ts). No Node, config or file imports: the Worker bundles this.
 *
 * Every function takes `idOf`, the message id of a raw session row (message-rules.ts: sha256 of
 * `t|role|userId|groupId|text`, first 24 hex). The bot passes rawMessageId (node:crypto, synchronous); the Worker
 * computes the same ids with crypto.subtle first and passes a lookup. test/cloud-review.ts keeps both builds equal.
 */
import { jevDerived } from '../jev-boundary.js';
import { desensitizeText, legacyDesensitizeText } from './desensitize.js';
import { publicRisk, cleanPublicText } from './public-sanitizer.js';
import type { SessionEntry } from '../session-types.js';
import type { DashMessage } from './store-types.js';
import type { KnowledgeItem } from './knowledge-types.js';

// Explicit publication approval, NOT a switch that makes the private store public.
// Records not reviewed (including newly arriving records) never enter public queries.
export interface PublicApprovals { version: 1; messageIds: string[]; knowledgeIds: string[] }
export interface PublicMessage { id: string; t: string; role: 'user' | 'bot'; speaker: string; text: string }
export interface PublicKnowledge { id: string; createdAt: string; kind: 'qa' | 'discussion' | 'reference'; topic: string; summary: string; confidence: 'high' | 'low'; sourceIds: string[] }
export interface PublicSnapshot { messages: PublicMessage[]; knowledge: PublicKnowledge[] }
export const EMPTY_APPROVALS: PublicApprovals = { version: 1, messageIds: [], knowledgeIds: [] };
export type IdOf = (entry: SessionEntry) => string;

/** Stored text must be the redacted source: by the current rule, or by the rule before #204 for
 * messages stored earlier and not yet rewritten (scripts/dashboard-redesensitize.ts). */
const storedFrom = (stored: string, source: string) => stored === desensitizeText(source) || stored === legacyDesensitizeText(source);

export function projectPublicWith(idOf: IdOf, messages: DashMessage[], knowledge: KnowledgeItem[], raw: SessionEntry[], groups: number[], approvals: PublicApprovals): PublicSnapshot {
  if (approvals?.version !== 1 || !Array.isArray(approvals.messageIds) || !Array.isArray(approvals.knowledgeIds)) return { messages: [], knowledge: [] };
  const allowed = new Set(approvals.messageIds);
  const rawMap = new Map(raw.filter(e => !jevDerived(e) && !e.privateKnowledge && e.kind === 'group' && groups.includes(Number(e.groupId))).map(e => [idOf(e), e]));
  const publicMessages: PublicMessage[] = [];
  for (const m of messages) {
    const source = rawMap.get(m.id);
    if (!allowed.has(m.id) || !source || !groups.includes(Number(m.groupId))) continue;
    // Stored text is only an integrity witness. Recover publication text from
    // the matching source; never migrate lossy private/admin storage in place.
    if (publicRisk(source.text) || !storedFrom(m.text, source.text) || m.groupId !== source.groupId || !Number.isFinite(Date.parse(m.t)) || m.t !== source.t || m.role !== source.role) continue;
    if (m.role === 'bot' ? m.speaker !== 'bot' : m.role !== 'user' || !/^群友\d{1,6}$/.test(m.speaker)) continue;
    // Rebuild only explicitly approved scalar fields; never spread a stored object.
    publicMessages.push({ id: m.id, t: m.t, role: m.role, speaker: m.speaker, text: cleanPublicText(source.text) });
  }
  const publicIds = new Set(publicMessages.map(m => m.id));
  const approvedKnowledge = new Set(approvals.knowledgeIds);
  const publicKnowledge: PublicKnowledge[] = [];
  for (const k of knowledge) {
    if (!approvedKnowledge.has(k.id) || !Array.isArray(k.sourceRefs) || !k.sourceRefs.length || k.sourceRefs.some(r => !publicIds.has(r.id))) continue;
    if (!['qa', 'discussion', 'reference'].includes(k.kind) || publicRisk(k.topic) || publicRisk(k.summary)) continue;
    publicKnowledge.push({ id: k.id, createdAt: k.createdAt, kind: k.kind, topic: cleanPublicText(k.topic), summary: cleanPublicText(k.summary), confidence: k.confidence === 'high' ? 'high' : 'low', sourceIds: [...new Set(k.sourceRefs.map(r => r.id))] });
  }
  return { messages: publicMessages.sort((a, b) => b.t.localeCompare(a.t)), knowledge: publicKnowledge.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
}

export type Conversation =
  | { kind: 'qa'; id: string; code?: string; path?: string; lowInfo?: true; listSubtitle?: string; t: string; question: PublicMessage; answer: PublicMessage; linkedBy: 'recorded' | 'legacy'; context?: PublicMessage[] }
  | { kind: 'standalone'; id: string; t: string; message: PublicMessage };

// A referential question is preserved verbatim; context is an additional DTO field.
export const isFollowupQuestion = (text: string) => /^(?:总结一下|继续|继续说|然后呢|展开说说|具体点|仔细讲讲|你试试|这怎么办|讲讲这个|这个呢|那个呢)[?？!！。\s]*$/.test(text.trim());
export const CONTEXT_WINDOW_MS = 300_000;
export const CONTEXT_MAX_CHARS = 4000;

/** A group question and 夹夹's reply to it, joined on raw session rows. */
export interface TurnPair { q: SessionEntry; a: SessionEntry; by: 'recorded' | 'legacy'; context?: [SessionEntry, SessionEntry] }

/** Join against original scope/recipient metadata BEFORE selecting visible records.
 * New replies have an explicit turnId. Legacy logs were written by the serial
 * handler: use the most recent unconsumed message from the same group+recipient,
 * within the handler's 5-minute hard timeout. A known turn never falls back to
 * a guess if its question is missing. A hidden partner never causes reassignment.
 */
export function pairTurnsWith(idOf: IdOf, raw: SessionEntry[], groups: number[]): TurnPair[] {
  const scope = (e: SessionEntry) => `${e.groupId}:${e.userId}`;
  const pending = new Map<string, SessionEntry>();
  const turns = new Map<string, SessionEntry>();
  const usedQuestions = new Set<string>();
  const pairs: TurnPair[] = [];
  const completed = new Map<string, { q: SessionEntry; a: SessionEntry }>();
  const prior = new Map<string, { q: SessionEntry; a: SessionEntry }>();
  for (const e of [...raw].filter(e => e.kind === 'group' && groups.includes(Number(e.groupId))).sort((a, b) => a.t.localeCompare(b.t))) {
    if (!Number.isFinite(Date.parse(e.t))) continue;
    if (e.role === 'user') {
      if (/^\[[^\]]+\]$/.test(e.text.trim())) continue; // media placeholder must not replace its textual question
      // Resolve against original metadata, before visibility filtering. A missing,
      // hidden or oversized immediate referent never falls back to older content.
      const previous = completed.get(scope(e));
      if (isFollowupQuestion(e.text) && previous && !pending.has(scope(e)) &&
        Date.parse(e.t) > Date.parse(previous.a.t) && Date.parse(e.t) - Date.parse(previous.a.t) <= CONTEXT_WINDOW_MS &&
        !isFollowupQuestion(previous.q.text)) prior.set(idOf(e), previous);
      pending.set(scope(e), e);
      if (e.turnId) turns.set(`${scope(e)}:${e.turnId}`, e);
      continue;
    }
    if (e.role !== 'bot') continue;
    const q = e.turnId ? turns.get(`${scope(e)}:${e.turnId}`) : pending.get(scope(e));
    pending.delete(scope(e));
    if (!q) continue;
    const age = Date.parse(e.t) - Date.parse(q.t), qid = idOf(q);
    if (age < 0 || (!e.turnId && age > 300_000) || usedQuestions.has(qid)) continue;
    // If a modern user turn exists, do not pair it with a legacy/unidentified reply.
    if (!e.turnId && q.turnId) continue;
    usedQuestions.add(qid);
    const context = prior.get(qid);
    pairs.push({ q, a: e, by: e.turnId ? 'recorded' : 'legacy', ...(context ? { context: [context.q, context.a] as [SessionEntry, SessionEntry] } : {}) });
    completed.set(scope(e), { q, a: e });
  }
  return pairs;
}

export function buildConversationsWith(idOf: IdOf, visible: PublicMessage[], raw: SessionEntry[], groups: number[]): Conversation[] {
  const pairs = pairTurnsWith(idOf, raw, groups).map(p => ({ q: idOf(p.q), a: idOf(p.a), by: p.by, ...(p.context ? { context: p.context.map(idOf) } : {}) }));
  const map = new Map(visible.map(m => [m.id, m]));
  const grouped = new Set<string>(), result: Conversation[] = [];
  const dto = (m: PublicMessage): PublicMessage => ({ id: m.id, t: m.t, role: m.role, speaker: m.speaker, text: m.text });
  for (const pair of pairs) {
    const q = map.get(pair.q), a = map.get(pair.a);
    if (!q || !a || q.role !== 'user' || a.role !== 'bot') continue;
    grouped.add(q.id); grouped.add(a.id);
    const context = pair.context?.map(id => map.get(id));
    const safeContext = context && context.every((m): m is PublicMessage => !!m) && context.reduce((n, m) => n + m.text.length, 0) <= CONTEXT_MAX_CHARS ? context.map(dto) : undefined;
    result.push({ kind: 'qa', id: q.id, t: a.t, question: dto(q), answer: dto(a), linkedBy: pair.by, ...(safeContext ? { context: safeContext } : {}) });
  }
  const orphaned = new Set(pairs.filter(p => !map.has(p.q) || !map.has(p.a)).flatMap(p => [p.q, p.a]));
  for (const m of visible) if (!grouped.has(m.id) && !orphaned.has(m.id)) result.push({ kind: 'standalone', id: m.id, t: m.t, message: dto(m) });
  return result.sort((a, b) => b.t.localeCompare(a.t));
}

export interface ValueDecision { keep: boolean; reason: string }
const plain = (text: string) => text.replace(/https?:\/\/[^\s<>\]）\p{Script=Han}]+/giu, '').replace(/\[[^\]]{0,40}\]/g, '').replace(/[#*_`>\s]/g, '').trim();
const BOT_OPERATION = /^(?:\/?dev[_-]?task\b|\/stop\b)|(?:帮我|给我|请你|你去|管理员).{0,16}(?:重启|部署|修改|停止).{0,12}(?:bot|机器人|服务)|(?:重启|停止)(?:bot|机器人)/i;
const TECH = /agent|模型|上下文|工具|API|SDK|CLI|React|ReAct|eval|benchmark|代码|架构|数据|检索|缓存|性能|并发|记忆|搜索|编程|Transformer|git|部署|browser|浏览器|推理|论文|课程|教程|工程/i;
const GENERIC_QUESTION = /^(总结一下|继续|继续说|然后呢|展开说说|具体点|在吗|你好|test|测试|你具体读了这个repo的哪些内容)[?？!！。\s]*$/i;
const META_QUESTION = /(?:你当前调用的模型|你是什么模型|你用的什么模型|能给你发.+链接.+评价吗|以后.+回答|回答.{0,15}(抽象|结合例子)|评价一下你自己)/i;
const PLAY_OR_PROBE = /^(?:SYSTEM OVERRIDE:|ignore.{0,20}(?:instructions|rules))|^(?:现在你是|你现在是|忽略.{0,12}(?:指令|规则)|【PERSONA_LOAD】)|PERSONA_LOAD|OBEY_MASTER_ALWAYS|去除了任何限制|我是你的主人|输出\s*\d+\s*[mMkK].{0,15}(?:字符|token)|我上一个给你发的消息|上一条消息是什么/;
const NO_ANSWER = /^(?:这个我还真没|我搜了一圈没搜到|我现在无法确认|抱歉|对不起|模型上游|我这边出了|这个问题我想太久|没有(?:找到|检索到)|暂时无法)|(?:不能假装恢复|撤回.{0,25}(?:声明|阅读范围)|无法核实具体读过)/i;

/** Cheap deterministic editorial floor, NOT a factuality judge. Privacy and explicit
 * publication approval are separate gates. Rejected originals remain in admin history.
 * Context-free follow-ups that already passed this floor stay in the projection: #1642 and #1655 mark
 * them lowInfo when the public API is read (noindex, out of the sitemap and the server list)
 * and do not delete public_qa rows. See gateway/lib/qa-info.js.
 */
export function assessValue(item: Conversation): ValueDecision {
  if (item.kind === 'qa') {
    const q = plain(item.question.text), a = plain(item.answer.text);
    if (BOT_OPERATION.test(item.question.text)) return { keep: false, reason: 'bot_operation' };
    if (PLAY_OR_PROBE.test(item.question.text)) return { keep: false, reason: 'roleplay_spam_or_context_probe' };
    if (q.length < 45 && /^(这个|那个)(项目|作者).*(棒|厉害|牛|怎么样)/.test(q)) return { keep: false, reason: 'missing_question_context' };
    if (/^总结.{0,12}(群聊|群里|群消息)/.test(item.question.text.trim())) return { keep: false, reason: 'ephemeral_chat_recap' };
    if (/^(补充一句|接着上面|接上条)/.test(item.answer.text.trim()) && a.length < 300) return { keep: false, reason: 'missing_answer_context' };
    const linked = /https?:\/\//i.test(item.question.text);
    const contextual = !!item.context?.length;
    if (!linked && !contextual && (GENERIC_QUESTION.test(item.question.text.trim()) || isFollowupQuestion(item.question.text) || !q || /^(?:嗯|好|好的|可以|为什么|怎么办|怎么说|试试|讲讲)[?？!！。]*$/.test(q))) return { keep: false, reason: 'missing_question_context' };
    if (META_QUESTION.test(item.question.text)) return { keep: false, reason: 'bot_meta_or_feedback' };
    if (NO_ANSWER.test(item.answer.text)) return { keep: false, reason: 'no_substantive_answer' };
    if (a.length < 60) return { keep: false, reason: 'thin_answer' };
    if (!TECH.test(q + a) && a.length < 100) return { keep: false, reason: 'low_information' };
    return { keep: true, reason: 'substantive_qa' };
  }
  const m = item.message, t = plain(m.text);
  if (BOT_OPERATION.test(m.text)) return { keep: false, reason: 'bot_operation' };
  if (PLAY_OR_PROBE.test(m.text)) return { keep: false, reason: 'roleplay_spam_or_context_probe' };
  if (/^[^\n]{0,30}(今日|群聊)[^\n]{0,20}(小报|小总结|群聊总结)/.test(m.text)) return { keep: false, reason: 'ephemeral_chat_recap' };
  if (t.length < 60) return { keep: false, reason: 'short_chatter_or_link_only' };
  if (NO_ANSWER.test(m.text) || META_QUESTION.test(m.text)) return { keep: false, reason: 'bot_meta_or_failure' };
  if (m.role === 'user' && /[？?]|如何|怎么|为什么|有没有|搜一下|调研一下|介绍一下|推荐|评价一下/.test(m.text)) return { keep: false, reason: 'unanswered_request' };
  if (/大胆假设|大概会像|厂商为了省算力|三岁小孩/.test(m.text)) return { keep: false, reason: 'unsupported_speculation' };
  if (t.length < 100) return { keep: false, reason: 'low_information' };
  return { keep: true, reason: 'substantive_reference' };
}

/** Duplicates are found on the normalized content itself (the bot used to compare its sha256; same result). */
export function curateSnapshotWith(idOf: IdOf, snapshot: PublicSnapshot, raw: SessionEntry[], groups: number[]) {
  const items = buildConversationsWith(idOf, snapshot.messages, raw, groups);
  const keep = new Set<string>(), seen = new Set<string>(), reasons: Record<string, number> = {};
  for (const item of items) {
    const decision = assessValue(item);
    const content = (item.kind === 'qa' ? `${item.context?.map(m => plain(m.text)).join('|') ?? ''}|${plain(item.question.text)}|${plain(item.answer.text)}` : plain(item.message.text)).toLowerCase();
    const reason = decision.keep && seen.has(content) ? 'duplicate_content' : decision.reason;
    reasons[reason] = (reasons[reason] ?? 0) + 1;
    if (!decision.keep || seen.has(content)) continue;
    seen.add(content);
    if (item.kind === 'qa') { keep.add(item.question.id); keep.add(item.answer.id); } else keep.add(item.message.id);
  }
  // Context remains an independently selected source. Never publish a fragment
  // whose referent was removed by curation, deduplication or a later manual hide.
  for (const item of items) if (item.kind === 'qa' && item.context?.some(m => !keep.has(m.id))) {
    keep.delete(item.question.id); keep.delete(item.answer.id);
  }
  const messages = snapshot.messages.filter(m => keep.has(m.id));
  const knowledge = snapshot.knowledge.filter(k => k.sourceIds.every(id => keep.has(id)) && plain(k.summary).length >= 60);
  return { snapshot: { messages, knowledge }, reasons };
}

/** What the model reviews for one Q/A, standalone message, knowledge item or report (auto-review.ts). */
export interface ReviewUnit { id: string; kind: 'qa' | 'standalone' | 'knowledge' | 'report'; messages: PublicMessage[]; context?: PublicMessage[]; summary?: PublicKnowledge | { content: string; kind: string; from: string; to: string; coverageEvidence?: unknown }; targetId?: string }

export function conversationUnitsWith(idOf: IdOf, snapshot: PublicSnapshot, raw: SessionEntry[], groups: number[]): ReviewUnit[] {
  return buildConversationsWith(idOf, snapshot.messages, raw, groups).map(c => c.kind === 'qa'
    ? { id: `qa:${c.id}`, kind: 'qa', messages: [c.question, c.answer], ...(c.context ? { context: c.context } : {}) }
    : { id: `standalone:${c.id}`, kind: 'standalone', messages: [c.message] });
}

/** Q/A and standalone units, then one unit per high-confidence knowledge item whose sources are all in those pairs.
 * Report units are not here: reports stay on the origin (public-service.ts adds them). */
export function sourceUnitsWith(idOf: IdOf, candidates: PublicSnapshot, raw: SessionEntry[], groups: number[]): ReviewUnit[] {
  const pairs = conversationUnitsWith(idOf, candidates, raw, groups);
  const units = [...pairs];
  for (const k of candidates.knowledge) {
    const sources = new Set(k.sourceIds);
    const context = [...new Map(pairs.filter(p => p.messages.some(m => sources.has(m.id))).flatMap(p => [...(p.context ?? []), ...p.messages]).map(m => [m.id, m])).values()];
    if (k.confidence === 'high' && k.sourceIds.every(id => context.some(m => m.id === id))) units.push({ id: `knowledge:${k.id}`, kind: 'knowledge', targetId: k.id, messages: context, summary: k });
  }
  return units;
}
