/**
 * Group file rows and search hits, shared by the bot's archive (src/group-files.ts), the R2 + D1 store
 * and the group Worker (#882). No Node imports: the Worker bundles this file.
 */
import { normalizeGroupFileText } from './normalize.js';

export type FileStatus = 'pending' | 'stored' | 'oversize' | 'failed' | 'recalled' | 'deleted';
export type ParseStatus = 'none' | 'parsed' | 'unsupported' | 'failed';
export interface FileRef { groupId: number; uploader: number; messageId: string; fileId: string; name: string; size: number }
export interface GroupFileRow extends FileRef {
  id: string; sha256: string | null; status: FileStatus; parse: ParseStatus; error: string | null; uploadedAt: string; storedAt: string | null;
}

const SAFE_NAME = /^[^\x00-\x1f\x7f/\\:]{1,1024}$/;
const SAFE_FILE_ID = /^[^\x00-\x20\x7f]{1,512}$/;

/** Shared by the local archiver and the R2 archiver. A bad group id is not a row. */
export function fileRef(input: { groupId: number; uploader: number; messageId: string; fileId: unknown; name: unknown; size: unknown }): FileRef | undefined {
  const size = typeof input.size === 'string' && /^\d{1,15}$/.test(input.size) ? Number(input.size) : input.size;
  if (!Number.isSafeInteger(input.groupId) || input.groupId <= 0 || !Number.isSafeInteger(input.uploader) || input.uploader <= 0 ||
    typeof input.name !== 'string' || !SAFE_NAME.test(input.name) || typeof input.fileId !== 'string' || !SAFE_FILE_ID.test(input.fileId) ||
    /^(?:file|https?|data):/i.test(input.fileId) || typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 ||
    !/^-?\d{1,24}$/.test(input.messageId)) return;
  return { groupId: input.groupId, uploader: input.uploader, messageId: input.messageId, fileId: input.fileId, name: input.name, size };
}

export interface GroupFileHit { row: GroupFileRow; hit?: { idx: number; text: string } }

/** About 80 characters around the first occurrence. Display only; the match itself is the FTS query. */
export function snippet(raw: string, rawTerm: string): string {
  const text = normalizeGroupFileText(raw), term = normalizeGroupFileText(rawTerm);
  const at = Math.max(0, text.toLowerCase().indexOf(term.toLowerCase()));
  const start = Math.max(0, at - 40), end = Math.min(text.length, at + term.length + 40);
  return text.slice(start, end);
}

/** ASCII-only folding, the same as SQLite's lower() in groupFileNameSql. */
const fold = (text: string) => text.replace(/[A-Z]+/g, s => s.toLowerCase());

/**
 * MATCH hits per file, best first. `nameTerms` (two-character terms, #965) must each appear in the file
 * name or in one of that file's matched texts; a file that misses one is dropped.
 */
export function groupFileHits(rows: GroupFileRow[], found: { id: string; idx: number; text: string }[], terms: readonly string[], limit: number, nameTerms: readonly string[] = []): GroupFileHit[] {
  const byId = new Map(rows.map(row => [row.id, row]));
  const chosen = new Map<string, { idx: number; text: string }>();
  const texts = new Map<string, string[]>();
  const order: string[] = [];
  for (const hit of found) {
    const row = byId.get(hit.id);
    if (!row || row.status !== 'stored') continue;
    const prev = chosen.get(hit.id);
    if (!prev) { chosen.set(hit.id, hit); order.push(hit.id); texts.set(hit.id, [fold(normalizeGroupFileText(row.name))]); }
    else if (prev.idx < 0 && hit.idx >= 0) chosen.set(hit.id, hit);
    texts.get(hit.id)!.push(fold(normalizeGroupFileText(hit.text)));
  }
  const names = nameTerms.map(t => fold(normalizeGroupFileText(t)));
  const kept = order.filter(id => names.every(term => texts.get(id)!.some(text => text.includes(term))));
  const needles = [...terms, ...nameTerms].map(t => normalizeGroupFileText(t).trim()).filter(Boolean);
  return kept.slice(0, limit).map(id => {
    const hit = chosen.get(id)!;
    const text = normalizeGroupFileText(hit.text);
    const term = needles.find(t => text.toLowerCase().includes(t.toLowerCase())) ?? needles[0] ?? '';
    return { row: byId.get(id)!, hit: { idx: hit.idx, text: snippet(hit.text, term) } };
  });
}

/** Rows from groupFileNameSql: a name hit for two-character terms, no hit for the newest-files listing (#965). */
export function groupFileNameHits(rows: GroupFileRow[], nameTerms: readonly string[]): GroupFileHit[] {
  return rows.map(row => nameTerms.length ? { row, hit: { idx: -1, text: snippet(row.name, nameTerms[0]) } } : { row });
}

export type Parser =(name: string, bytes: Buffer, signal: AbortSignal) => Promise<{ parse: 'parsed' | 'unsupported'; pages?: string[] }>;
