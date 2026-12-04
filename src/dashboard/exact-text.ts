/**
 * Exact replacement of strings already identified elsewhere (#1072).
 * This does not search prose for “something that looks like a name or a number”.
 * An empty find is ignored: a zero-width match would insert text instead of replacing it.
 */
export interface ExactPiece {
  find: string;
  put: string;
  /** digit: not part of a longer number. latin: a whole token, so "-race" is not "race". none: the exact substring. */
  boundary: 'digit' | 'latin' | 'none';
  /** Latin personal nicks match any ASCII case. The find length is unchanged. */
  ignoreCase?: boolean;
}

function codeAt(text: string, index: number): number {
  return index >= 0 && index < text.length ? text.charCodeAt(index) : -1;
}

function isDigit(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 0xff10 && code <= 0xff19);
}

/** Letter, digit, underscore, or a mark that stays inside a flag, path or version. */
function isLatinTokenChar(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
    || code === 95 || code === 46 || code === 47 || code === 43 || code === 45;
}

function boundaryOk(text: string, index: number, length: number, boundary: ExactPiece['boundary']): boolean {
  if (boundary === 'none') return true;
  const before = codeAt(text, index - 1);
  const after = codeAt(text, index + length);
  if (boundary === 'digit') return !isDigit(before) && !isDigit(after);
  // "@名字" is still that name. A following "@" belongs to the token, as in an address.
  return !isLatinTokenChar(before) && after !== 64 && !isLatinTokenChar(after);
}

function sameCase(code: number): number {
  return code >= 65 && code <= 90 ? code + 32 : code;
}

function matchesAt(text: string, index: number, piece: ExactPiece): boolean {
  if (!piece.ignoreCase) return text.startsWith(piece.find, index);
  if (index + piece.find.length > text.length) return false;
  for (let k = 0; k < piece.find.length; k++) {
    if (sameCase(text.charCodeAt(index + k)) !== sameCase(piece.find.charCodeAt(k))) return false;
  }
  return true;
}

/** Longest match at each index wins. The replacement is copied through and not searched again. */
export function applyExact(text: string, pieces: readonly ExactPiece[]): string {
  if (!text || pieces.length === 0) return text;
  const ordered = pieces.filter(piece => piece.find.length > 0)
    .sort((a, b) => b.find.length - a.find.length || (a.find < b.find ? -1 : a.find > b.find ? 1 : 0));
  if (ordered.length === 0) return text;
  const byFirst = new Map<string, ExactPiece[]>();
  const add = (key: string, piece: ExactPiece) => {
    const bucket = byFirst.get(key);
    if (bucket) bucket.push(piece);
    else byFirst.set(key, [piece]);
  };
  for (const piece of ordered) {
    add(piece.find[0]!, piece);
    if (piece.ignoreCase) {
      const lower = piece.find[0]!.toLowerCase();
      const upper = piece.find[0]!.toUpperCase();
      if (lower !== piece.find[0]) add(lower, piece);
      if (upper !== piece.find[0]) add(upper, piece);
    }
  }
  let out = '';
  for (let i = 0; i < text.length;) {
    const bucket = byFirst.get(text[i]!);
    let hit: ExactPiece | undefined;
    if (bucket) {
      for (const piece of bucket) {
        if (matchesAt(text, i, piece) && boundaryOk(text, i, piece.find.length, piece.boundary)) {
          hit = piece;
          break;
        }
      }
    }
    if (hit) {
      out += hit.put;
      i += hit.find.length;
    } else {
      out += text[i];
      i += 1;
    }
  }
  return out;
}
