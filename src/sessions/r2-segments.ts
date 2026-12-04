// Session-log objects on R2 (#541, #334). One key is written once. A retry HEADs first:
// the same checksum skips, a different checksum stops, and nothing is overwritten or deleted.

/** R2 single-upload cap. Larger day files fail; this path does not multipart. */
export const R2_SINGLE_UPLOAD_BYTES = 5 * 1024 * 1024 * 1024;
/**
 * Free and Pro request bodies stop at 100 MB before the Worker runs
 * (https://developers.cloudflare.com/workers/platform/limits/, page retrieved 2026-10-14).
 * Decimal MB, so a check here stays under that cap.
 */
export const WORKER_REQUEST_BYTES = 100_000_000;

/**
 * Keys per R2 list call. A default page of a long day prefix fails the binding call (#1018).
 */
export const LIST_PAGE = 100;

const DAY = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const SEALED = /^sessions\/(\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\.jsonl$/;
const PART = /^sessions\/(\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\/part-([1-9]\d*)-([0-9a-f]{64})\.jsonl$/;
const CLOUD_GROUP = /^[1-9][0-9]{0,18}$/;

export type SessionObjectCode = 'checksum-mismatch' | 'too-large' | 'worker-limit' | 'empty' | 'bad-key' | 'duplicate' | 'unavailable';

export class SessionObjectError extends Error {
  readonly code: SessionObjectCode;
  constructor(message: string, code: SessionObjectCode) {
    super(message);
    this.name = 'SessionObjectError';
    this.code = code;
  }
}

export interface SegmentPutOptions {
  singleMax?: number;
  requestMax?: number;
}

export interface SegmentHead {
  sha256: string;
  size: number;
}

export interface SegmentBucket {
  head(key: string): Promise<SegmentHead | null>;
  putIfAbsent(key: string, bytes: Uint8Array, sha256: string): Promise<'stored' | 'exists'>;
  get(key: string): Promise<Uint8Array | null>;
  list(prefix: string): Promise<string[]>;
}

export interface StoredObject {
  result: 'stored' | 'skipped';
  key: string;
  sha256: string;
  size: number;
}

export interface R2BindingLike {
  head(key: string): Promise<{ size: number; customMetadata?: Record<string, string> } | null>;
  put(key: string, value: Uint8Array, options?: unknown): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  list(options: { prefix: string; cursor?: string; limit?: number; startAfter?: string }): Promise<{ objects: { key: string }[]; truncated: boolean; cursor?: string }>;
}

export function sizeError(byteLength: number, opts: SegmentPutOptions = {}): SessionObjectError | null {
  const single = opts.singleMax ?? R2_SINGLE_UPLOAD_BYTES;
  const request = opts.requestMax ?? Number.POSITIVE_INFINITY;
  if (byteLength > single) return new SessionObjectError('object exceeds single-upload limit', 'too-large');
  if (byteLength > request) return new SessionObjectError('object exceeds worker request limit', 'worker-limit');
  return null;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function parseObjectKey(key: string): { kind: 'sealed'; day: string } | { kind: 'part'; day: string; seq: number; sha256: string } | null {
  const sealed = SEALED.exec(key);
  if (sealed) return { kind: 'sealed', day: sealed[1] };
  const part = PART.exec(key);
  if (!part) return null;
  const seq = Number(part[2]);
  if (!Number.isSafeInteger(seq)) return null;
  return { kind: 'part', day: part[1], seq, sha256: part[3] };
}

export function sealedKey(day: string): string {
  if (!DAY.test(day)) throw new SessionObjectError('bad key', 'bad-key');
  return `sessions/${day}.jsonl`;
}

export function partKey(day: string, seq: number, sha256: string): string {
  if (!DAY.test(day) || !Number.isSafeInteger(seq) || seq < 1 || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new SessionObjectError('bad key', 'bad-key');
  }
  return `sessions/${day}/part-${seq}-${sha256}.jsonl`;
}

export function partPrefix(day: string): string {
  if (!DAY.test(day)) throw new SessionObjectError('bad key', 'bad-key');
  return `sessions/${day}/`;
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  let len = 0;
  for (const c of chunks) len += c.byteLength;
  const out = new Uint8Array(len);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export function endsWith(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.byteLength > haystack.byteLength) return false;
  for (let i = 0; i < needle.byteLength; i++) {
    if (haystack[haystack.byteLength - needle.byteLength + i] !== needle[i]) return false;
  }
  return true;
}

/** Sealed bytes first, then parts in numeric sequence. A missing newline is inserted between chunks. */
export async function assembleDay(day: string, objects: { key: string; bytes: Uint8Array }[]): Promise<Uint8Array> {
  if (!DAY.test(day)) throw new SessionObjectError('bad key', 'bad-key');
  let sealed: Uint8Array | null = null;
  const parts: { seq: number; bytes: Uint8Array }[] = [];
  for (const obj of objects) {
    const parsed = parseObjectKey(obj.key);
    if (!parsed || parsed.day !== day) throw new SessionObjectError('bad key', 'bad-key');
    const sha = await sha256Hex(obj.bytes);
    if (parsed.kind === 'sealed') {
      if (sealed) throw new SessionObjectError('duplicate sealed object', 'duplicate');
      sealed = obj.bytes;
      continue;
    }
    if (parsed.sha256 !== sha) throw new SessionObjectError('checksum mismatch', 'checksum-mismatch');
    parts.push({ seq: parsed.seq, bytes: obj.bytes });
  }
  parts.sort((a, b) => a.seq - b.seq);
  const seen = new Set<number>();
  for (const part of parts) {
    if (seen.has(part.seq)) throw new SessionObjectError('duplicate sequence', 'duplicate');
    seen.add(part.seq);
  }
  const chunks: Uint8Array[] = [];
  const push = (bytes: Uint8Array) => {
    if (!bytes.byteLength) return;
    const prev = chunks.at(-1);
    if (prev && prev[prev.byteLength - 1] !== 0x0a) chunks.push(new Uint8Array([0x0a]));
    chunks.push(bytes);
  };
  if (sealed) push(sealed);
  for (const part of parts) push(part.bytes);
  return concat(chunks);
}

async function loadKey(bucket: SegmentBucket, key: string): Promise<{ key: string; bytes: Uint8Array } | null> {
  const head = await bucket.head(key);
  if (!head) return null;
  const bytes = await bucket.get(key);
  if (!bytes) throw new SessionObjectError('checksum mismatch', 'checksum-mismatch');
  const sha = await sha256Hex(bytes);
  if (head.sha256 !== sha) throw new SessionObjectError('checksum mismatch', 'checksum-mismatch');
  const parsed = parseObjectKey(key);
  if (parsed?.kind === 'part' && parsed.sha256 !== sha) throw new SessionObjectError('checksum mismatch', 'checksum-mismatch');
  return { key, bytes };
}

export async function readDayBytes(bucket: SegmentBucket, day: string): Promise<Uint8Array> {
  const objects: { key: string; bytes: Uint8Array }[] = [];
  const sealed = await loadKey(bucket, sealedKey(day));
  if (sealed) objects.push(sealed);
  const prefix = partPrefix(day);
  const keys = await bucket.list(prefix);
  for (const key of keys) {
    if (!parseObjectKey(key)) throw new SessionObjectError('bad key', 'bad-key');
    const loaded = await loadKey(bucket, key);
    if (!loaded) throw new SessionObjectError('checksum mismatch', 'checksum-mismatch');
    objects.push(loaded);
  }
  return assembleDay(day, objects);
}

/**
 * Write `key` only when it is absent. The same checksum is a skip. A different checksum throws
 * and leaves the stored bytes in place.
 */
export async function putNewObject(bucket: SegmentBucket, key: string, bytes: Uint8Array, opts: SegmentPutOptions = {}): Promise<StoredObject> {
  const parsed = parseObjectKey(key);
  if (!parsed) throw new SessionObjectError('bad key', 'bad-key');
  if (bytes.byteLength === 0) throw new SessionObjectError('empty object', 'empty');
  const limited = sizeError(bytes.byteLength, opts);
  if (limited) throw limited;
  const sha = await sha256Hex(bytes);
  if (parsed.kind === 'part' && parsed.sha256 !== sha) throw new SessionObjectError('checksum mismatch', 'checksum-mismatch');
  const agree = async (head: SegmentHead | null) => {
    if (!head) return false;
    if (head.sha256 === sha) return true;
    throw new SessionObjectError('checksum mismatch', 'checksum-mismatch');
  };
  if (await agree(await bucket.head(key))) return { result: 'skipped', key, sha256: sha, size: bytes.byteLength };
  const outcome = await bucket.putIfAbsent(key, bytes, sha);
  if (outcome === 'exists') {
    const again = await bucket.head(key);
    if (await agree(again)) return { result: 'skipped', key, sha256: sha, size: again!.size };
    throw new SessionObjectError('checksum mismatch', 'checksum-mismatch');
  }
  const verified = await bucket.head(key);
  if (!verified || verified.sha256 !== sha) throw new SessionObjectError('checksum mismatch', 'checksum-mismatch');
  return { result: 'stored', key, sha256: sha, size: bytes.byteLength };
}

export async function putSealed(bucket: SegmentBucket, day: string, bytes: Uint8Array, opts: SegmentPutOptions = {}): Promise<StoredObject> {
  return putNewObject(bucket, sealedKey(day), bytes, opts);
}

/** Next sequence is one past the highest part already listed. The same bytes are not written twice. */
export async function putSegment(bucket: SegmentBucket, day: string, bytes: Uint8Array, opts: SegmentPutOptions = {}): Promise<StoredObject> {
  if (bytes.byteLength === 0) throw new SessionObjectError('empty object', 'empty');
  const limited = sizeError(bytes.byteLength, opts);
  if (limited) throw limited;
  const sha = await sha256Hex(bytes);
  const keys = await bucket.list(partPrefix(day));
  let max = 0;
  for (const key of keys) {
    const parsed = parseObjectKey(key);
    if (!parsed || parsed.kind !== 'part' || parsed.day !== day) throw new SessionObjectError('bad key', 'bad-key');
    if (parsed.seq > max) max = parsed.seq;
    if (parsed.sha256 !== sha) continue;
    const head = await bucket.head(key);
    if (head?.sha256 === sha) return { result: 'skipped', key, sha256: sha, size: head.size };
    throw new SessionObjectError('checksum mismatch', 'checksum-mismatch');
  }
  return putNewObject(bucket, partKey(day, max + 1, sha), bytes, opts);
}

export function countLines(bytes: Uint8Array): number {
  let lines = 0;
  let start = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0x0a) continue;
    if (i > start) lines++;
    start = i + 1;
  }
  if (start < bytes.length) lines++;
  return lines;
}

export async function objectFingerprint(bytes: Uint8Array): Promise<{ bytes: number; lines: number; sha256: string }> {
  return { bytes: bytes.byteLength, lines: countLines(bytes), sha256: await sha256Hex(bytes) };
}

export function appendChunk(base: Uint8Array, extra: Uint8Array): Uint8Array {
  if (!extra.byteLength) return base;
  if (base.byteLength && base[base.byteLength - 1] !== 0x0a) return concat([base, new Uint8Array([0x0a]), extra]);
  return concat([base, extra]);
}

/** SegmentBucket over a Workers R2 binding. The group Worker (#334) uses this one. */
export function r2SegmentBucket(binding: R2BindingLike): SegmentBucket {
  return {
    async head(key) {
      const head = await binding.head(key);
      if (!head) return null;
      const sha = head.customMetadata?.sha256;
      return { sha256: typeof sha === 'string' ? sha : '', size: head.size };
    },
    async putIfAbsent(key, bytes, sha256) {
      const stored = await binding.put(key, bytes, {
        onlyIf: { etagDoesNotMatch: '*' },
        customMetadata: { sha256 },
        httpMetadata: { contentType: 'application/x-ndjson' },
      });
      return stored ? 'stored' : 'exists';
    },
    async get(key) {
      const obj = await binding.get(key);
      return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
    },
    async list(prefix) {
      // Small pages, and no empty cursor. A full page with no cursor continues from the last key:
      // the numeric max can sit past the first lexicographic page. See LIST_PAGE.
      const keys: string[] = [];
      let cursor: string | undefined;
      let startAfter: string | undefined;
      for (;;) {
        const page = await binding.list({
          prefix,
          limit: LIST_PAGE,
          ...(cursor ? { cursor } : {}),
          ...(startAfter ? { startAfter } : {}),
        });
        const objects = page.objects ?? [];
        for (const obj of objects) keys.push(obj.key);
        if (page.truncated && page.cursor) {
          cursor = page.cursor;
          startAfter = undefined;
          continue;
        }
        if (objects.length === LIST_PAGE) {
          const last = objects[objects.length - 1]?.key;
          if (!last || last === startAfter) break;
          startAfter = last;
          cursor = undefined;
          continue;
        }
        break;
      }
      return keys;
    },
  };
}

/** #334: the group Worker writes the raw rows of one cloud group under `cloud-groups/<groupId>/`. */
export function cloudGroupPrefix(groupId: string | number): string {
  const id = String(groupId);
  if (!CLOUD_GROUP.test(id)) throw new SessionObjectError('bad key', 'bad-key');
  return `cloud-groups/${id}/`;
}

/** The same SegmentBucket with every key under `prefix`. readDayBytes and putSegment work on it unchanged. */
export function prefixedSegmentBucket(bucket: SegmentBucket, prefix: string): SegmentBucket {
  const strip = (key: string) => {
    if (!key.startsWith(prefix)) throw new SessionObjectError('bad key', 'bad-key');
    return key.slice(prefix.length);
  };
  return {
    head: key => bucket.head(prefix + key),
    putIfAbsent: (key, bytes, sha256) => bucket.putIfAbsent(prefix + key, bytes, sha256),
    get: key => bucket.get(prefix + key),
    list: async p => (await bucket.list(prefix + p)).map(strip),
  };
}
