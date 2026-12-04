/**
 * One public Q&A as a search-corpus row (#326, #730), without Node imports: the bot's corpus sync and the group
 * Worker's cloud review job (#334 第 5 项, src/dashboard/cloud-projection.ts) build rows the same way, so a row
 * written by either side has the same columns and the same trigram body.
 */
import type { Conversation } from '../dashboard/projection-core.js';
import { cleanPublicUrl } from '../dashboard/public-links.js';
import { qaPublicPath } from '../dashboard/qa-permalink.js';
import type { NicknameMaps } from '../dashboard/nicknames.js';

export interface CorpusRow {
  id: string;
  question: string;
  answer: string;
  asked_on: string;
  url: string | null;
  visitor: 0 | 1;
}

export const ftsBody = (row: CorpusRow) => `${row.question}\n${row.answer}`;

export function canonical(row: CorpusRow): string {
  return JSON.stringify([row.id, row.question, row.answer, row.asked_on, row.url, row.visitor]);
}

/** The site path of an absolute public link, or null when it cannot be one (no host, no `//`, no `@`, ≤ 200). */
export function sitePath(abs: string | undefined): string | null {
  if (!abs) return null;
  try {
    const u = new URL(abs);
    const next = u.pathname + u.search;
    if (next.startsWith('/') && next.length <= 200 && !next.includes('//') && !next.includes('@')) return next;
  } catch { /* no link is still a searchable row */ }
  return null;
}

// Only the path is kept. Any public origin will do; cleanPublicUrl hides reserved names such as .invalid or .test.
const BASE = 'https://site.example.org/';

/** digest.ts qaPublicUrl for a code already assigned, as a site path: the canonical path, else the legacy query link.
 * `maps` is the nickname table the public page presents with: the slug is the pseudonymized question (#1574). */
export function qaSitePath(id: string, code: string, title: string, maps: NicknameMaps): string | null {
  try {
    const url = new URL(qaPublicPath(code, title, maps), BASE);
    if (cleanPublicUrl(url.href) === url.href) return sitePath(url.href);
  } catch { /* the legacy link below */ }
  const legacy = new URL(BASE);
  legacy.searchParams.set('view', 'qa');
  legacy.searchParams.set('id', id);
  return sitePath(legacy.href);
}

/** A public Q&A conversation as a corpus row, or undefined when it fails the D1 checks (0006) and is left out. */
export function corpusRowOf(c: Conversation, url: string | null): CorpusRow | undefined {
  if (c.kind !== 'qa') return undefined;
  const question = [...c.question.text].slice(0, 4000).join('');
  const answer = [...c.answer.text].slice(0, 8000).join('');
  const asked = c.t.slice(0, 10);
  if (c.id.length < 8 || c.id.length > 64 || !question || !answer || !/^\d{4}-\d{2}-\d{2}$/.test(asked)) return undefined;
  return { id: c.id, question, answer, asked_on: asked, url, visitor: 1 };
}
