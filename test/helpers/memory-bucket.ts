import { SessionObjectError, sha256Hex, type SegmentBucket } from '../../src/sessions/r2-segments.js';

export class MemorySegmentBucket implements SegmentBucket {
  readonly objects = new Map<string, { bytes: Uint8Array; sha256: string }>();

  async head(key: string) {
    const obj = this.objects.get(key);
    return obj ? { sha256: obj.sha256, size: obj.bytes.byteLength } : null;
  }

  async putIfAbsent(key: string, bytes: Uint8Array, sha256: string): Promise<'stored' | 'exists'> {
    if (this.objects.has(key)) return 'exists';
    const actual = await sha256Hex(bytes);
    if (actual !== sha256) throw new SessionObjectError('checksum mismatch', 'checksum-mismatch');
    this.objects.set(key, { bytes: new Uint8Array(bytes), sha256 });
    return 'stored';
  }

  async get(key: string) {
    const obj = this.objects.get(key);
    return obj ? new Uint8Array(obj.bytes) : null;
  }

  async list(prefix: string) {
    return [...this.objects.keys()].filter(k => k.startsWith(prefix)).sort();
  }

  plant(key: string, bytes: Uint8Array, sha256: string) {
    this.objects.set(key, { bytes: new Uint8Array(bytes), sha256 });
  }
}
