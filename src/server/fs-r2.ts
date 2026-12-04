import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

export interface R2HttpMetadata {
  contentType?: string;
  contentLanguage?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  cacheControl?: string;
  cacheExpiry?: Date;
}

export interface R2PutOptions {
  httpMetadata?: R2HttpMetadata;
  customMetadata?: Record<string, string>;
  onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string } | Headers;
}

export interface R2ListOptions {
  prefix?: string;
  cursor?: string;
  limit?: number;
  startAfter?: string;
  include?: readonly ('httpMetadata' | 'customMetadata')[];
}

export interface R2ObjectMeta {
  key: string;
  size: number;
  etag: string;
  httpEtag: string;
  uploaded: Date;
  httpMetadata: R2HttpMetadata;
  customMetadata: Record<string, string>;
}

export interface R2ObjectBody extends R2ObjectMeta {
  body: ReadableStream<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
  bytes(): Promise<Uint8Array>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

interface StoredMeta {
  size: number;
  etag: string;
  uploaded: string;
  httpMetadata?: R2HttpMetadata;
  customMetadata?: Record<string, string>;
}

function assertSafeKey(key: string): string {
  if (typeof key !== 'string' || !key || key.startsWith('/') || key.includes('\0') || key.includes('\\')) {
    throw new Error(`invalid object key: ${String(key)}`);
  }
  const parts = key.split('/');
  if (parts.some(p => p === '' || p === '.' || p === '..')) {
    throw new Error(`unsafe object key: ${key}`);
  }
  return key;
}

async function toBuffer(value: string | ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array> | Blob | null): Promise<Buffer> {
  if (value === null) return Buffer.alloc(0);
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (typeof Blob !== 'undefined' && value instanceof Blob) return Buffer.from(await value.arrayBuffer());
  if (typeof (value as ReadableStream<Uint8Array>).getReader === 'function') {
    const reader = (value as ReadableStream<Uint8Array>).getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      if (chunk) chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  throw new TypeError('unsupported R2 put body type');
}

function parseOnlyIf(onlyIf: R2PutOptions['onlyIf']): { ifNoneMatch?: string; ifMatch?: string } {
  if (!onlyIf) return {};
  if (onlyIf instanceof Headers) {
    return {
      ...(onlyIf.get('if-none-match') ? { ifNoneMatch: onlyIf.get('if-none-match')! } : {}),
      ...(onlyIf.get('if-match') ? { ifMatch: onlyIf.get('if-match')! } : {}),
    };
  }
  return {
    ...(onlyIf.etagDoesNotMatch !== undefined ? { ifNoneMatch: onlyIf.etagDoesNotMatch } : {}),
    ...(onlyIf.etagMatches !== undefined ? { ifMatch: onlyIf.etagMatches } : {}),
  };
}

const stripQuotes = (s: string) => s.replace(/^"+|"+$/g, '');

/**
 * Local filesystem implementation of the Cloudflare R2 bucket binding subset used across qqbot.
 * Stores object bytes at `<root>/<key>` and metadata sidecar at `<root>/<key>.meta.json` using atomic rename.
 */
export class FsR2Bucket {
  readonly root: string;

  constructor(rootDir: string) {
    this.root = path.resolve(rootDir);
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
  }

  private paths(key: string): { dataPath: string; metaPath: string } {
    const safe = assertSafeKey(key);
    const dataPath = path.resolve(this.root, safe);
    const rel = path.relative(this.root, dataPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`key escapes root: ${key}`);
    }
    return { dataPath, metaPath: `${dataPath}.meta.json` };
  }

  private async readMeta(key: string, dataPath: string, metaPath: string): Promise<R2ObjectMeta | null> {
    let stat: fs.Stats;
    try {
      stat = await fsp.stat(dataPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    if (!stat.isFile()) return null;
    let stored: Partial<StoredMeta> = {};
    try {
      stored = JSON.parse(await fsp.readFile(metaPath, 'utf8')) as Partial<StoredMeta>;
    } catch {}
    const etag = typeof stored.etag === 'string' && stored.etag ? stored.etag : `${stat.size}-${Math.floor(stat.mtimeMs)}`;
    const uploaded = stored.uploaded ? new Date(stored.uploaded) : stat.mtime;
    return {
      key,
      size: typeof stored.size === 'number' ? stored.size : stat.size,
      etag,
      httpEtag: `"${stripQuotes(etag)}"`,
      uploaded,
      httpMetadata: stored.httpMetadata ?? {},
      customMetadata: stored.customMetadata ?? {},
    };
  }

  async head(key: string): Promise<R2ObjectMeta | null> {
    const { dataPath, metaPath } = this.paths(key);
    return this.readMeta(key, dataPath, metaPath);
  }

  async get(key: string): Promise<R2ObjectBody | null> {
    const { dataPath, metaPath } = this.paths(key);
    const meta = await this.readMeta(key, dataPath, metaPath);
    if (!meta) return null;
    let bytesCache: Promise<Buffer> | undefined;
    const loadBytes = () => (bytesCache ??= fsp.readFile(dataPath));
    return {
      ...meta,
      get body() {
        return Readable.toWeb(fs.createReadStream(dataPath)) as ReadableStream<Uint8Array>;
      },
      async arrayBuffer(): Promise<ArrayBuffer> {
        const buf = await loadBytes();
        const copy = new Uint8Array(buf.byteLength);
        copy.set(buf);
        return copy.buffer;
      },
      async bytes() {
        return new Uint8Array(await loadBytes());
      },
      async text() {
        return (await loadBytes()).toString('utf8');
      },
      async json<T = unknown>() {
        return JSON.parse((await loadBytes()).toString('utf8')) as T;
      },
    };
  }

  async put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array> | Blob | null,
    options: R2PutOptions = {},
  ): Promise<R2ObjectMeta | null> {
    const { dataPath, metaPath } = this.paths(key);
    const cond = parseOnlyIf(options.onlyIf);
    if (cond.ifNoneMatch !== undefined || cond.ifMatch !== undefined) {
      const existing = await this.readMeta(key, dataPath, metaPath);
      if (cond.ifNoneMatch === '*' && existing) return null;
      if (cond.ifNoneMatch && cond.ifNoneMatch !== '*' && existing && stripQuotes(existing.etag) === stripQuotes(cond.ifNoneMatch)) return null;
      if (cond.ifMatch !== undefined) {
        if (!existing) return null;
        if (cond.ifMatch !== '*' && stripQuotes(existing.etag) !== stripQuotes(cond.ifMatch)) return null;
      }
    }
    const buf = await toBuffer(value);
    const dir = path.dirname(dataPath);
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const etag = crypto.createHash('sha256').update(buf).digest('hex');
    const uploaded = new Date().toISOString();
    const meta: StoredMeta = {
      size: buf.byteLength,
      etag,
      uploaded,
      ...(options.httpMetadata ? { httpMetadata: options.httpMetadata } : {}),
      ...(options.customMetadata ? { customMetadata: options.customMetadata } : {}),
    };
    const tmpData = `${dataPath}.tmp.${crypto.randomUUID()}`;
    const tmpMeta = `${metaPath}.tmp.${crypto.randomUUID()}`;
    try {
      await fsp.writeFile(tmpData, buf);
      await fsp.writeFile(tmpMeta, JSON.stringify(meta));
      await fsp.rename(tmpData, dataPath);
      await fsp.rename(tmpMeta, metaPath);
    } catch (err) {
      await fsp.rm(tmpData, { force: true }).catch(() => {});
      await fsp.rm(tmpMeta, { force: true }).catch(() => {});
      throw err;
    }
    return {
      key,
      size: buf.byteLength,
      etag,
      httpEtag: `"${etag}"`,
      uploaded: new Date(uploaded),
      httpMetadata: options.httpMetadata ?? {},
      customMetadata: options.customMetadata ?? {},
    };
  }

  async delete(keys: string | readonly string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const key of list) {
      const { dataPath, metaPath } = this.paths(key);
      await fsp.rm(dataPath, { force: true });
      await fsp.rm(metaPath, { force: true });
    }
  }

  async list(options: R2ListOptions = {}): Promise<{ objects: R2ObjectMeta[]; truncated: boolean; cursor?: string }> {
    const prefix = options.prefix ?? '';
    const limit = Math.max(1, Math.min(1000, options.limit ?? 1000));
    const after = options.cursor ?? options.startAfter;
    const include = new Set(options.include ?? []);
    const allKeys: string[] = [];

    const walk = async (dir: string, relDir: string): Promise<void> => {
      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw err;
      }
      for (const entry of entries) {
        const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          // Prune directories that cannot match prefix.
          if (prefix && !rel.startsWith(prefix) && !prefix.startsWith(`${rel}/`)) continue;
          await walk(path.join(dir, entry.name), rel);
        } else if (entry.isFile()) {
          if (entry.name.endsWith('.meta.json') || /\.tmp\.[0-9a-f-]+$/i.test(entry.name)) continue;
          if (prefix && !rel.startsWith(prefix)) continue;
          allKeys.push(rel);
        }
      }
    };

    await walk(this.root, '');
    allKeys.sort();
    const filtered = after !== undefined ? allKeys.filter(k => k > after) : allKeys;
    const pageKeys = filtered.slice(0, limit);
    const truncated = filtered.length > limit;
    const objects: R2ObjectMeta[] = [];
    for (const key of pageKeys) {
      const { dataPath, metaPath } = this.paths(key);
      const meta = await this.readMeta(key, dataPath, metaPath);
      if (!meta) continue;
      objects.push({
        ...meta,
        httpMetadata: include.has('httpMetadata') ? meta.httpMetadata : {},
        customMetadata: include.has('customMetadata') ? meta.customMetadata : {},
      });
    }
    return {
      objects,
      truncated,
      ...(truncated && pageKeys.length ? { cursor: pageKeys.at(-1) } : {}),
    };
  }
}
