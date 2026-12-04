/**
 * Shared site search (#563, #567, #1670).
 *
 * A query matches as a whole phrase first, ignoring case and whitespace, so
 * “grokbot” hits “Grok Bot”. Only when that finds nothing do we split the query
 * and search again. Splits are spaces, punctuation, and the boundary between
 * Han text and Latin or digits. Question fillers (是怎样的, 该怎么, 是什么,
 * 怎么, 如何) are removed before the split; longer fillers go first so 该怎么
 * is not left as 该.
 *
 * One Han run of 4–6 characters without 的 is every split into parts of 2 or 3
 * (#1670). When that run is the whole query, a
 * text that contains every part of one split matches, in any order, with other
 * characters between the parts. If no text contains a whole split, texts that
 * contain some parts stay, ranked by how many. When the run sits beside other
 * words, those parts join the usual all-or-any rule instead of 4-character
 * windows. A longer Han run is matched by its 4-character windows, skipping any
 * window that contains 的. A 3-character Han word is matched by its two
 * bigrams, so 做项目 can hit 项目.
 *
 * A short query made of those pieces (pa记忆) must contain every piece when any
 * text does. If none does, texts that contain some pieces stay, ranked by how
 * many, and a Han piece is still required when the query has one. A question
 * that had a filler, or a Han run that was windowed, matches any piece, with
 * the same Han requirement — so 多agent编排该怎么编排 hits 编排 and not a page
 * that only says agent. Ties keep the incoming order (newest first).
 * Pagination slices that order.
 */

const STOP_PHRASES = ['是怎样的', '该怎么', '是什么', '怎么', '如何'].sort((a, b) => b.length - a.length);

const HAN = /^\p{Script=Han}+$/u;

/** Lower case, compatibility fold, and no whitespace. */
let foldCalls = 0;
/** How many times `foldSearch` has run since the last take. Tests use it to see a second full pass (#1657). */
export function takeFoldCalls(): number {
  const n = foldCalls;
  foldCalls = 0;
  return n;
}
export function foldSearch(text: string): string {
  foldCalls += 1;
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
}

export interface PreparedSearch {
  whole: string;
  tokens: string[];
  /** `all`: every token must occur. `any`: one is enough, ranked by how many occur. */
  mode: 'all' | 'any';
  /**
   * Every split of one 4–6 character Han run into parts of 2 or 3 (#1670).
   * A text that contains one whole split is a strict hit.
   */
  covers?: string[][];
}

/** Splits of a 4–6 character Han run. Order inside a split follows the query; matching does not. */
function hanCovers(chars: readonly string[]): string[][] {
  const found: string[][] = [];
  const walk = (start: number, acc: string[]) => {
    if (start === chars.length) {
      found.push(acc);
      return;
    }
    for (const len of [2, 3]) {
      if (start + len <= chars.length) walk(start + len, acc.concat(chars.slice(start, start + len).join('')));
    }
  };
  walk(0, []);
  return found;
}

export function prepareSearch(query: string): PreparedSearch {
  const normalized = query.normalize('NFKC');
  const hadStop = STOP_PHRASES.some(stop => normalized.includes(stop));
  let stripped = normalized;
  for (const stop of STOP_PHRASES) stripped = stripped.split(stop).join(' ');
  const segments: string[] = [];
  for (const match of stripped.matchAll(/[\p{Script=Han}]+|[a-z0-9+#]+/giu)) {
    const bit = match[0].toLowerCase();
    if ([...bit].length >= 2) segments.push(bit);
  }
  // 4–6 字的中文连写按 2/3 字切分，没有整套命中再按命中段数放宽。不能改回只留四字窗口。七个字及以上仍用四字窗口（#563）。
  const only = segments.length === 1 ? segments[0] : undefined;
  const onlyChars = only && HAN.test(only) && !only.includes('的') ? [...only] : undefined;
  if (onlyChars && onlyChars.length >= 4 && onlyChars.length <= 6) {
    const covers = hanCovers(onlyChars);
    return { whole: foldSearch(query), tokens: [...new Set(covers.flat())], mode: 'any', covers };
  }
  const expanded = segments.some(seg => HAN.test(seg) && [...seg].length >= 3);
  const tokens: string[] = [];
  for (const seg of segments) {
    const chars = [...seg];
    if (HAN.test(seg) && chars.length >= 4 && chars.length <= 6 && !seg.includes('的')) {
      for (const part of hanCovers(chars).flat()) tokens.push(part);
    } else if (HAN.test(seg) && chars.length >= 4) {
      for (let i = 0; i + 4 <= chars.length; i++) {
        const gram = chars.slice(i, i + 4).join('');
        if (!gram.includes('的')) tokens.push(gram);
      }
    } else if (HAN.test(seg) && chars.length === 3) {
      tokens.push(chars[0] + chars[1], chars[1] + chars[2]);
    } else {
      tokens.push(seg);
    }
  }
  return { whole: foldSearch(query), tokens: [...new Set(tokens)], mode: hadStop || expanded ? 'any' : 'all' };
}

function hanOk(hit: readonly string[], tokens: readonly string[]): boolean {
  const han = tokens.filter(token => HAN.test(token));
  return !han.length || hit.some(token => HAN.test(token));
}

/** `strict` means every required piece is present. A miss is `undefined`, not a zero score. */
function matchScore(blob: string, prepared: PreparedSearch): { strict: boolean; hits: number } | undefined {
  const hit = prepared.tokens.filter(token => blob.includes(token));
  if (!hit.length || !hanOk(hit, prepared.tokens)) return undefined;
  if (prepared.covers?.length) return { strict: prepared.covers.some(cover => cover.every(part => blob.includes(part))), hits: hit.length };
  if (prepared.mode === 'all') return { strict: hit.length === prepared.tokens.length, hits: hit.length };
  return { strict: false, hits: hit.length };
}

/**
 * Items whose text matches `query`. Blank queries keep every item, in order.
 * A phrase hit anywhere suppresses the token fallback. Token matches that are
 * tied stay in the original order.
 *
 * Each field is folded once. A miss used to fold the corpus again for the token
 * fallback; a single token equal to the folded query cannot match if the phrase
 * did not, so that second pass is skipped (#1657). Partial matches of a compound
 * or of several keywords use that same folded text (#1670). `foldedOf` supplies
 * text already passed through `foldSearch` (the projection cache); undefined
 * falls back to `textOf`.
 */
export function filterBySearch<T>(items: readonly T[], query: string, textOf: (item: T) => readonly string[], foldedOf?: (item: T) => readonly string[] | undefined): T[] {
  const trimmed = query.trim();
  if (!trimmed) return [...items];
  const prepared = prepareSearch(trimmed);
  const folded = items.map(item => foldedOf?.(item) ?? textOf(item).map(foldSearch));
  const phrase = prepared.whole ? items.filter((_, i) => folded[i].some(part => part.includes(prepared.whole))) : [];
  if (phrase.length || !prepared.tokens.length) return phrase;
  if (prepared.tokens.length === 1 && prepared.tokens[0] === prepared.whole) return phrase;
  const rows = items.flatMap((item, index) => {
    const scored = matchScore(folded[index].join('\n'), prepared);
    return scored ? [{ item, index, ...scored }] : [];
  });
  const strict = rows.filter(row => row.strict);
  // A full hit stays exhaustive: near misses stay out (#563). Ranking starts when nothing has every piece (#1670).
  if (!prepared.covers && prepared.mode === 'all' && strict.length) return strict.map(row => row.item);
  const chosen = strict.length ? strict : rows;
  return [...chosen].sort((a, b) => b.hits - a.hits || a.index - b.index).map(row => row.item);
}
