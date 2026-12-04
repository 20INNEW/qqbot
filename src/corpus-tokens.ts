/** Keyword tokens for the corpus, history and memory lookups: latin words plus CJK bigrams. No Node imports; the group Worker uses it too. */
export function tokenize(text: string): string[] {
  const t = text.toLowerCase();
  const out: string[] = [];
  // latin / 数字词
  for (const m of t.matchAll(/[a-z0-9][a-z0-9_+.]{1,20}/g)) out.push(m[0]);
  // CJK bigram
  const cjk = t.match(/[\u4e00-\u9fff]{2,}/g) || [];
  for (const seg of cjk) {
    for (let i = 0; i < seg.length - 1; i++) out.push(seg.slice(i, i + 2));
  }
  return out;
}
