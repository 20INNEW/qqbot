/**
 * `GET /api/public/interviews` as data (#540). The origin dashboard and, once the `public-forms` route group is on,
 * the Worker both call this. Entry links are whatever the caller could load; a failure there is an
 * empty list, and the interviews still answer.
 */
import { relatedByQuestion, recurringQuestions } from '../dashboard/interview-insights.js';
import { filterBySearch } from '../dashboard/search-query.js';
import type { PublicInterview } from './interview-shape.js';

type Matchable = { id: string; title: string; conclusion: string; points: string[]; type: string };

export function interviewParamsInvalid(p: URLSearchParams): boolean {
  return [...p.keys()].some(k => !['id','q','company','role','round','page','view'].includes(k) || p.getAll(k).length !== 1)
    || [...p.values()].some(v => v.length > 160)
    || (p.has('id') && !/^[a-f0-9-]{36}$/.test(p.get('id')!))
    || (p.has('page') && !/^[1-9][0-9]{0,5}$/.test(p.get('page')!))
    || (p.has('view') && (p.get('view') !== 'recurring' || [...p.keys()].length !== 1));
}

export function presentInterviews(p: URLSearchParams, all: PublicInterview[], entries: () => Matchable[]): { status: number; body: unknown } {
  if (interviewParamsInvalid(p)) return { status: 400, body: { error: '参数无效' } };
  if (p.has('view')) return { status: 200, body: { items: recurringQuestions(all, entries() as never) } };
  if (p.has('id')) {
    const item = all.find(i => i.id === p.get('id'));
    return item
      ? { status: 200, body: { items: [item], total: 1, related: relatedByQuestion(item.questions, entries() as never) } }
      : { status: 404, body: { error: '面经不存在或已撤回' } };
  }
  const narrowed = all.filter(i => (!p.get('company') || i.company === p.get('company')) && (!p.get('role') || i.role === p.get('role')) && (!p.get('round') || i.round === p.get('round')));
  const filtered = filterBySearch(narrowed, p.get('q') ?? '', i => [i.title, i.company, i.role, i.round, i.date, ...i.questions, ...i.reverseQuestions, ...i.experience]);
  const page = Number(p.get('page') ?? 1);
  const facet = (key: 'company' | 'role' | 'round') => [...new Set(all.map(i => i[key]).filter(Boolean))].sort();
  return { status: 200, body: { items: filtered.slice((page - 1) * 15, page * 15), total: filtered.length, page, companies: facet('company'), roles: facet('role'), rounds: facet('round') } };
}
