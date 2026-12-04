import { framing, joinFragments, type ShadowFragment } from './shadow-context.js';

/**
 * Background lines for the model (recent group chat, recent bot answers). Caches keep full text;
 * only this function shortens, always with a visible marker, and it excludes the current message
 * by its turnId rather than by position. Budgets are application defaults in Unicode code points,
 * newest lines first; they are constants here so an owner decision changes one place.
 *
 * `budget` bounds the whole returned text: labels, truncation markers, separators and the omission
 * note all count. `lineMax` bounds one line's own text (before its label and marker).
 */
export const RECENT_LINE_MAX = 1200;
export const RECENT_CHAT_BUDGET = 6000;
export const RECENT_ANSWER_MAX = 1500;
export interface ContextLine { userId: number; text: string; fragment?: ShadowFragment; turnId?: string; /** Application label shown before the line (framing). */ label?: string; /** When it was said (ms), shown only by a caller that passes a clock (#1152). */ time?: number }

const points = (text: string) => Array.from(text);
const size = (text: string) => points(text).length;
export const truncationMarker = (total: number) => `…（截断，原文约 ${total} 字）`;
export const omissionNote = (count: number) => `[更早的 ${count} 条因长度未带入]`;
/** Shorter than this, a cut line says nothing useful; the line is counted as omitted instead. */
const MIN_PIECE = 40;

type Piece = { parts: ShadowFragment[]; text: string };
function fit(kept: readonly ContextLine[], budget: number, sepSize: number, lineMax: number) {
  let remaining = budget, omitted = 0;
  const pieces: Piece[] = [];
  for (let i = kept.length - 1; i >= 0; i--) {
    const row = kept[i]!, chars = points(row.text), label = row.label ?? '';
    const overhead = size(label) + (pieces.length ? sepSize : 0);
    const base = row.fragment ?? { text: row.text };
    const head = label ? [framing(label)] : [];
    if (chars.length <= lineMax && overhead + chars.length <= remaining) {
      pieces.unshift({ parts: [...head, base], text: label + row.text }); remaining -= overhead + chars.length; continue;
    }
    const marker = truncationMarker(chars.length);
    const allowed = Math.min(lineMax, remaining - overhead - size(marker));
    if (allowed < Math.min(chars.length, MIN_PIECE)) { omitted = i + 1; break; }
    const cut = chars.slice(0, allowed).join('');
    // The marker is application framing, never attributed to the quoted speaker or answer.
    pieces.unshift({ parts: [...head, { ...base, text: cut }, framing(marker)], text: label + cut + marker });
    remaining -= overhead + allowed + size(marker);
  }
  return { pieces, omitted };
}

export function assembleLines(rows: readonly ContextLine[], options: { separator: string; lineMax: number; budget: number; exclude?: string; skip?: ReadonlySet<string> }) {
  const kept = rows.filter(r => !(options.exclude && r.turnId === options.exclude) && !(r.turnId && options.skip?.has(r.turnId)));
  const sepSize = size(options.separator);
  let { pieces, omitted } = fit(kept, options.budget, sepSize, options.lineMax);
  if (omitted) {
    // Reserve room for the note (and its separator) and fit again; the count can only grow.
    const reserve = size(omissionNote(kept.length)) + sepSize;
    ({ pieces, omitted } = fit(kept, Math.max(0, options.budget - reserve), sepSize, options.lineMax));
    omitted = kept.length - pieces.length;
    const note = omissionNote(omitted);
    const used = pieces.reduce((n, p) => n + size(p.text), 0) + sepSize * Math.max(0, pieces.length - 1);
    // Fits by construction whenever the budget can hold the reserve; a tiny budget just omits it.
    if (used + size(note) + (pieces.length ? sepSize : 0) <= options.budget) pieces.unshift({ parts: [framing(note)], text: note });
  }
  return { text: pieces.map(p => p.text).join(options.separator), fragments: joinFragments(pieces.map(p => p.parts), options.separator), omitted };
}
