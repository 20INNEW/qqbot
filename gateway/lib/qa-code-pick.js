// Choosing a new Q&A short code (#1688). A code already stored in qa_codes is never passed through here.

const HEX24 = /^[a-f0-9]{24}$/;

/** How many question ids share each 8–23 hex prefix. */
export function questionPrefixCounts(questionIds) {
  const counts = new Map();
  const seen = new Set();
  for (const raw of questionIds) {
    const id = String(raw ?? "").toLowerCase();
    if (!HEX24.test(id) || seen.has(id)) continue;
    seen.add(id);
    for (let n = 8; n <= 23; n++) {
      const prefix = id.slice(0, n);
      counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * The first candidate that is not already used and is not a prefix of another question id.
 * `counts` is questionPrefixCounts of the questions assigned together. A prefix this id
 * shares with another id has a count above 1, so neither question is given that prefix.
 */
export function pickQaCode(messageId, candidates, used, counts) {
  const self = String(messageId ?? "").toLowerCase();
  for (const code of candidates) {
    if (used.has(code)) continue;
    const shared = counts.get(code) ?? 0;
    const mine = self.startsWith(code) ? 1 : 0;
    if (shared > mine) continue;
    return code;
  }
  return undefined;
}
