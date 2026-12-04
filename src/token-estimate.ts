/**
 * Conservative token estimates for the pre-flight budget check before a model call (#70).
 * They only need the right order of magnitude and must err on the high side; the provider
 * enforces the real limit. Previously UTF-8 bytes were compared with a token window (3x too
 * high for Chinese) and images counted as width x height x 4 bytes plus their base64 length,
 * so any phone screenshot looked like ~10M "tokens".
 */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]/u;

/** CJK characters count as one token each; other text as one token per 3 characters. */
export function estimateTextTokens(text: string): number {
  let cjk = 0, other = 0;
  for (const ch of text) CJK.test(ch) ? cjk++ : other++;
  return cjk + Math.ceil(other / 3);
}

/** The longest prefix (whole code points) whose estimateTextTokens is at most `tokens`. */
export function textWithinTokens(text: string, tokens: number): string {
  let cjk = 0, other = 0, end = 0;
  for (const ch of text) {
    CJK.test(ch) ? cjk++ : other++;
    if (cjk + Math.ceil(other / 3) > tokens) break;
    end += ch.length;
  }
  return text.slice(0, end);
}

/** Providers downscale images before tokenizing: fit the long side to 2048 px, then about one
 * token per 750 pixels (a common vision-model rate). The scaling bounds any image at ~5.7k. */
export function estimateImageTokens(width: number, height: number): number {
  if (!(width > 0 && height > 0)) return Number.POSITIVE_INFINITY;
  const scale = Math.min(1, 2048 / Math.max(width, height));
  return Math.ceil((width * scale) * (height * scale) / 750) + 85;
}
