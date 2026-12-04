// Unique prefix of a public id (#1676). Short codes in qa_codes stay exact lookups.
// A prefix scan is a primary-key range (`id >= prefix AND id < upper`), never LIKE:
// D1 bills every row a LIKE reads.

const HEX = "0123456789abcdef";
// '-' sorts before digits. Entry ids are UUIDs, so a short link may include the dash (#1676).
const ENTRY_PREFIX = `-${HEX}`;

/** Exclusive upper bound for ids that start with `prefix`. Undefined when `prefix` is empty or not hex. */
export function hexPrefixUpper(prefix) {
  const p = String(prefix ?? "").toLowerCase();
  if (!p || [...p].some((ch) => !HEX.includes(ch))) return undefined;
  const last = HEX.indexOf(p.at(-1));
  // 'g' sorts after every hex digit, so a prefix of all f still bounds the range.
  return p.slice(0, -1) + (last < 15 ? HEX[last + 1] : "g");
}

/**
 * Exclusive upper bound for an entry-id prefix: 8–35 of hex or '-'.
 * Undefined otherwise, so a non-prefix id never becomes a range scan.
 * 'g' sorts after '-' and every hex digit.
 */
export function entryPrefixUpper(prefix) {
  const p = String(prefix ?? "").toLowerCase();
  if (p.length < 8 || p.length > 35 || [...p].some((ch) => !ENTRY_PREFIX.includes(ch))) return undefined;
  const last = ENTRY_PREFIX.indexOf(p.at(-1));
  const next = last + 1 < ENTRY_PREFIX.length ? ENTRY_PREFIX[last + 1] : "g";
  return p.slice(0, -1) + next;
}

/**
 * The one id in `ids` that is strictly longer than `prefix` and starts with it.
 * `prefix` is 8–35 characters of hex or a UUID fragment (`d8fe5421` or `d8fe5421-1111`).
 * Zero or two matches return undefined: an ambiguous short link stays unresolved.
 */
export function uniquePrefixedId(ids, prefix) {
  const p = String(prefix ?? "").toLowerCase();
  if (p.length < 8 || p.length > 35 || !/^[0-9a-f-]+$/.test(p)) return undefined;
  let hit;
  for (const id of ids) {
    const n = String(id ?? "").toLowerCase();
    if (n.startsWith(p) && n.length > p.length) {
      if (hit) return undefined;
      hit = n;
    }
  }
  return hit;
}
