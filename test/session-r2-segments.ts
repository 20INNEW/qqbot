import assert from 'node:assert/strict';
import test from 'node:test';

const DAY = '2026-01-02';
const enc = new TextEncoder();
const dec = new TextDecoder();

const segments = await import('../src/sessions/r2-segments.js');
const { MemorySegmentBucket } = await import('./helpers/memory-bucket.js');

function bucket() {
  return new MemorySegmentBucket();
}

test('two segments concatenate in sequence order', async () => {
  const store = bucket();
  const first = await segments.putSegment(store, DAY, enc.encode('alpha\n'));
  const second = await segments.putSegment(store, DAY, enc.encode('beta\n'));
  assert.equal(first.result, 'stored');
  assert.equal(second.result, 'stored');
  assert.match(first.key, /^sessions\/2026-01-02\/part-1-[0-9a-f]{64}\.jsonl$/);
  assert.match(second.key, /^sessions\/2026-01-02\/part-2-[0-9a-f]{64}\.jsonl$/);
  assert.equal(dec.decode(await segments.readDayBytes(store, DAY)), 'alpha\nbeta\n');
});

test('a sealed day is read before later parts', async () => {
  const store = bucket();
  await segments.putSealed(store, DAY, enc.encode('old\n'));
  await segments.putSegment(store, DAY, enc.encode('new\n'));
  assert.equal(dec.decode(await segments.readDayBytes(store, DAY)), 'old\nnew\n');
});

test('parts are ordered by sequence number, including gaps', async () => {
  const first = enc.encode('A\n');
  const second = enc.encode('B\n');
  const third = enc.encode('C\n');
  const sha = async (bytes: Uint8Array) => segments.sha256Hex(bytes);
  const objects = [
    { key: segments.partKey(DAY, 10, await sha(third)), bytes: third },
    { key: segments.partKey(DAY, 2, await sha(second)), bytes: second },
    { key: segments.partKey(DAY, 1, await sha(first)), bytes: first },
  ];
  assert.equal(dec.decode(await segments.assembleDay(DAY, objects)), 'A\nB\nC\n');
});

test('a sealed object without a trailing newline is joined to the next part with one newline', async () => {
  const sealed = enc.encode('{"a":1}');
  const part = enc.encode('{"b":2}\n');
  const joined = await segments.assembleDay(DAY, [
    { key: segments.sealedKey(DAY), bytes: sealed },
    { key: segments.partKey(DAY, 1, await segments.sha256Hex(part)), bytes: part },
  ]);
  assert.equal(dec.decode(joined), '{"a":1}\n{"b":2}\n');
  const already = enc.encode('{"a":1}\n');
  const once = await segments.assembleDay(DAY, [
    { key: segments.sealedKey(DAY), bytes: already },
    { key: segments.partKey(DAY, 1, await segments.sha256Hex(part)), bytes: part },
  ]);
  assert.equal(dec.decode(once), '{"a":1}\n{"b":2}\n');
});

test('the same bytes are stored once', async () => {
  const store = bucket();
  const bytes = enc.encode('same\n');
  assert.equal((await segments.putSegment(store, DAY, bytes)).result, 'stored');
  assert.equal((await segments.putSegment(store, DAY, bytes)).result, 'skipped');
  assert.equal((await segments.putSealed(store, DAY, bytes)).result, 'stored');
  assert.equal((await segments.putSealed(store, DAY, bytes)).result, 'skipped');
  assert.equal(store.objects.size, 2);
});

test('a checksum mismatch stops and leaves the stored bytes in place', async () => {
  const store = bucket();
  await segments.putSealed(store, DAY, enc.encode('keep\n'));
  await assert.rejects(segments.putSealed(store, DAY, enc.encode('replace\n')), (error: any) => error.code === 'checksum-mismatch');
  assert.equal(dec.decode((await store.get(segments.sealedKey(DAY)))!), 'keep\n');
  const body = enc.encode('body\n');
  const key = segments.partKey(DAY, 1, await segments.sha256Hex(body));
  store.plant(key, body, '0'.repeat(64));
  await assert.rejects(segments.readDayBytes(store, DAY), (error: any) => error.code === 'checksum-mismatch');
  assert.equal(store.objects.has(key), true);
  assert.equal(store.objects.has(segments.sealedKey(DAY)), true);
});

test('duplicate sequence and a bad key stop without deleting objects', async () => {
  const store = bucket();
  const a = enc.encode('a\n');
  const b = enc.encode('b\n');
  const shaA = await segments.sha256Hex(a);
  const shaB = await segments.sha256Hex(b);
  store.plant(segments.partKey(DAY, 1, shaA), a, shaA);
  store.plant(segments.partKey(DAY, 1, shaB), b, shaB);
  await assert.rejects(segments.readDayBytes(store, DAY), (error: any) => error.code === 'duplicate');
  assert.equal(store.objects.size, 2);
  store.plant('sessions/2026-01-02/notes.txt', enc.encode('x'), 'ab');
  await assert.rejects(segments.readDayBytes(store, DAY), (error: any) => error.code === 'bad-key' || error.code === 'duplicate');
  assert.equal(store.objects.has('sessions/2026-01-02/notes.txt'), true);
});

test('empty, oversized, and badly named objects are refused before a write', async () => {
  const store = bucket();
  await assert.rejects(segments.putSegment(store, DAY, new Uint8Array()), (error: any) => error.code === 'empty');
  await assert.rejects(segments.putSegment(store, DAY, enc.encode('12345'), { singleMax: 4 }), (error: any) => error.code === 'too-large');
  await assert.rejects(segments.putSealed(store, '2026-13-40', enc.encode('x\n')), (error: any) => error.code === 'bad-key');
  assert.equal(store.objects.size, 0);
  assert.equal(segments.sizeError(5, { requestMax: 4, singleMax: 100 })?.code, 'worker-limit');
  assert.equal(segments.sizeError(80, { requestMax: 100, singleMax: 50 })?.code, 'too-large');
});

/** Binding whose unlimited list throws once the prefix is larger than one safe page (#1018). */
function pagingBinding(opts: { silentFullPage?: boolean } = {}) {
  const objects = new Map<string, { bytes: Uint8Array; sha256: string }>();
  const calls: { prefix: string; limit?: number; cursor?: string; startAfter?: string }[] = [];
  return {
    objects,
    calls,
    async head(key: string) {
      const found = objects.get(key);
      return found ? { size: found.bytes.byteLength, customMetadata: { sha256: found.sha256 } } : null;
    },
    async get(key: string) {
      const found = objects.get(key);
      return found ? { arrayBuffer: async () => found.bytes.buffer.slice(found.bytes.byteOffset, found.bytes.byteOffset + found.bytes.byteLength) } : null;
    },
    async put(key: string, body: Uint8Array, putOpts: { onlyIf?: { etagDoesNotMatch?: string }; customMetadata?: { sha256?: string } }) {
      if (putOpts.onlyIf?.etagDoesNotMatch === '*' && objects.has(key)) return null;
      objects.set(key, { bytes: Uint8Array.from(body), sha256: putOpts.customMetadata?.sha256 ?? '' });
      return { key };
    },
    async list(options: { prefix: string; limit?: number; cursor?: string; startAfter?: string }) {
      calls.push(options);
      const keys = [...objects.keys()].filter((key) => key.startsWith(options.prefix)).sort();
      const unlimited = options.limit == null || options.limit > segments.LIST_PAGE;
      if (unlimited && keys.length > segments.LIST_PAGE) throw new Error('list response too large');
      const limit = options.limit ?? 1000;
      let start = 0;
      if (options.cursor) start = Number(options.cursor);
      else if (options.startAfter) {
        const at = keys.indexOf(options.startAfter);
        start = at < 0 ? keys.length : at + 1;
      }
      const page = keys.slice(start, start + limit);
      const more = start + limit < keys.length;
      if (opts.silentFullPage) {
        return { objects: page.map((key) => ({ key })), truncated: false };
      }
      return { objects: page.map((key) => ({ key })), truncated: more, ...(more ? { cursor: String(start + limit) } : {}) };
    },
  };
}

function seedParts(binding: ReturnType<typeof pagingBinding>, day: string, count: number) {
  const sha = 'ab'.repeat(32);
  const bytes = enc.encode('seed\n');
  for (let seq = 1; seq <= count; seq++) {
    binding.objects.set(segments.partKey(day, seq, sha), { bytes, sha256: sha });
  }
}

test('a day prefix larger than one list page still allocates the next part (#1018)', async () => {
  const day = '2026-10-21';
  const binding = pagingBinding();
  seedParts(binding, day, 928);
  const stored = await segments.putSegment(segments.r2SegmentBucket(binding), day, enc.encode('after the full day\n'));
  assert.equal(stored.result, 'stored');
  assert.match(stored.key, /\/part-929-[0-9a-f]{64}\.jsonl$/);
  assert.ok(binding.calls.length > 1, 'the day is not asked for in one page');
  for (const call of binding.calls) {
    assert.equal(call.limit, segments.LIST_PAGE);
    assert.equal(call.cursor === undefined || call.cursor.length > 0, true);
    assert.equal(Object.prototype.hasOwnProperty.call(call, 'cursor') && call.cursor == null, false);
  }
});

test('a full page without a cursor is continued, and the next seq is the numeric max (#1018)', async () => {
  const day = '2026-10-21';
  const binding = pagingBinding({ silentFullPage: true });
  seedParts(binding, day, 250);
  const listed = [...binding.objects.keys()].filter((key) => key.includes(`/sessions/${day}/`)).sort();
  const firstPageMax = Math.max(...listed.slice(0, segments.LIST_PAGE).map((key) => segments.parseObjectKey(key)!.seq!));
  assert.ok(firstPageMax < 250, 'the highest seq is not on the first lexicographic page');
  const stored = await segments.putSegment(segments.r2SegmentBucket(binding), day, enc.encode('later page\n'));
  assert.equal(stored.result, 'stored');
  assert.match(stored.key, /\/part-251-[0-9a-f]{64}\.jsonl$/);
  assert.ok(binding.calls.some((call) => call.startAfter), 'continuation uses startAfter when the page is full and untruncated');
});

test('a list that repeats the same full page stops (#1018)', async () => {
  const day = '2026-10-21';
  const objects = new Map<string, { bytes: Uint8Array; sha256: string }>();
  const sha = 'cd'.repeat(32);
  const bytes = enc.encode('seed\n');
  for (let seq = 1; seq <= segments.LIST_PAGE; seq++) objects.set(segments.partKey(day, seq, sha), { bytes, sha256: sha });
  let calls = 0;
  const binding = {
    async head(key: string) {
      const found = objects.get(key);
      return found ? { size: found.bytes.byteLength, customMetadata: { sha256: found.sha256 } } : null;
    },
    async put(key: string, body: Uint8Array, putOpts: { onlyIf?: { etagDoesNotMatch?: string }; customMetadata?: { sha256?: string } }) {
      if (putOpts.onlyIf?.etagDoesNotMatch === '*' && objects.has(key)) return null;
      objects.set(key, { bytes: Uint8Array.from(body), sha256: putOpts.customMetadata?.sha256 ?? '' });
      return { key };
    },
    async get() { return null; },
    async list(options: { prefix: string; limit?: number }) {
      if (++calls > 5) throw new Error('list did not stop');
      const keys = [...objects.keys()].filter((key) => key.startsWith(options.prefix)).sort().slice(0, options.limit ?? 1000);
      return { objects: keys.map((key) => ({ key })), truncated: false };
    },
  };
  const stored = await segments.putSegment(segments.r2SegmentBucket(binding), day, enc.encode('stops\n'));
  assert.equal(stored.result, 'stored');
  assert.match(stored.key, new RegExp(`/part-${segments.LIST_PAGE + 1}-`));
  assert.ok(calls <= 3);
});
