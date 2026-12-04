import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { cliFlag } from '../src/server/env.js';
import { FsR2Bucket, type R2HttpMetadata } from '../src/server/fs-r2.js';
import { applyMigrations, openNodeSqlite } from '../src/server/sqlite.js';

const execFileAsync = promisify(execFile);

const GROUP_MESSAGES_FTS_TRIGGERS_CREATE = [
  `CREATE TRIGGER group_messages_fts_i AFTER INSERT ON group_messages WHEN new.private_knowledge = 0 AND new.audit_only = 0 AND new.jev = 0 BEGIN INSERT INTO group_messages_fts(rowid, text) VALUES (new.seq, new.text); END;`,
  `CREATE TRIGGER group_messages_fts_d AFTER DELETE ON group_messages BEGIN DELETE FROM group_messages_fts WHERE rowid = old.seq; END;`,
  `CREATE TRIGGER group_messages_fts_u AFTER UPDATE OF text, private_knowledge, audit_only, jev ON group_messages BEGIN DELETE FROM group_messages_fts WHERE rowid = old.seq; INSERT INTO group_messages_fts(rowid, text) SELECT new.seq, new.text WHERE new.private_knowledge = 0 AND new.audit_only = 0 AND new.jev = 0; END;`,
];

const FTS_SKIP_SHADOW_SUFFIXES = ['_config', '_data', '_idx', '_docsize'] as const;
const FTS_CONTENT_COLUMNS: Record<string, readonly string[]> = {
  entries_fts: ['rowid', 'entry_id', 'body'],
  public_qa_fts: ['rowid', 'qa_id', 'body'],
  group_file_fts: ['rowid', 'text', 'row_id', 'group_id', 'idx'],
  group_messages_fts: ['rowid', 'text'],
};
const FTS_VIRTUAL_TABLES = ['entries_fts', 'public_qa_fts', 'group_file_fts', 'group_messages_fts'] as const;

/**
 * Split a SQL script into individual top-level semicolon-delimited statements while preserving
 * multi-line string literals (`'...'`), quoted identifiers (`"..."`), and `--` line comments.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let buf = '';
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!;
    const next = sql[i + 1];

    if (inLineComment) {
      buf += ch;
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inSingle) {
      buf += ch;
      if (ch === "'" && next === "'") {
        buf += next;
        i++;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      buf += ch;
      if (ch === '"' && next === '"') {
        buf += next;
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      buf += ch;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      buf += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      buf += ch;
      continue;
    }
    if (ch === ';') {
      const trimmed = buf.trim();
      if (trimmed) statements.push(`${trimmed};`);
      buf = '';
      continue;
    }
    buf += ch;
  }

  const tail = buf.trim();
  if (tail) statements.push(tail.endsWith(';') ? tail : `${tail};`);
  return statements;
}

function isSkippableFtsShadowTable(tableName: string): boolean {
  return FTS_VIRTUAL_TABLES.some(base =>
    FTS_SKIP_SHADOW_SUFFIXES.some(suffix => tableName === `${base}${suffix}`),
  );
}

function ftsBaseForContentTable(tableName: string): string | undefined {
  return FTS_VIRTUAL_TABLES.find(base => tableName === `${base}_content`);
}

function extractInsertTable(stmt: string): { prefix: string; table: string; rest: string } | null {
  const m = stmt.match(/^\s*(INSERT(?:\s+OR\s+(?:REPLACE|IGNORE))?\s+INTO\s+)(?:"([^"]+)"|`([^`]+)`|([A-Za-z0-9_]+))([\s\S]*)$/i);
  if (!m) return null;
  const table = m[2] ?? m[3] ?? m[4] ?? '';
  return { prefix: m[1]!, table, rest: m[5]! };
}

function leadingUncommented(stmt: string): string {
  return stmt
    .split('\n')
    .filter(line => !line.trimStart().startsWith('--'))
    .join('\n')
    .trimStart();
}

export interface FilterD1Result {
  sql: string;
  keptStatements: number;
  skippedStatements: number;
  rewrittenStatements: number;
}

/**
 * Filter and rewrite a `wrangler d1 export --no-schema` dump so it loads cleanly into a
 * freshly-migrated Node SQLite database while preserving all FTS5 indexes, foreign keys,
 * `projection_revision`, and `sqlite_sequence` state.
 */
export function filterD1ExportSql(rawSql: string): FilterD1Result {
  const rawStatements = splitSqlStatements(rawSql);
  const body: string[] = [];
  let keptStatements = 0;
  let skippedStatements = 0;
  let rewrittenStatements = 0;

  for (const stmt of rawStatements) {
    const head = leadingUncommented(stmt);
    if (!head) continue;

    if (/^(PRAGMA\s+defer_foreign_keys|BEGIN(?:\s+(?:TRANSACTION|DEFERRED|IMMEDIATE|EXCLUSIVE))?|COMMIT|END(?:\s+TRANSACTION)?)\b/i.test(head)) {
      skippedStatements++;
      continue;
    }

    const insert = extractInsertTable(head);
    if (insert) {
      const tbl = insert.table;
      if (tbl === '_cf_KV' || tbl === 'd1_migrations' || tbl === 'sqlite_stat1' || tbl === 'sqlite_stat4' || isSkippableFtsShadowTable(tbl)) {
        skippedStatements++;
        continue;
      }
      const ftsBase = ftsBaseForContentTable(tbl);
      if (ftsBase) {
        const cols = FTS_CONTENT_COLUMNS[ftsBase]!.join(', ');
        const valuesTail = insert.rest.replace(/^\s*\([^)]*\)(?=\s*VALUES\b)/i, '');
        const quotedFts = `"${ftsBase.replace(/"/g, '""')}"`;
        body.push(`INSERT OR IGNORE INTO ${quotedFts}(${cols})${valuesTail}`);
        keptStatements++;
        rewrittenStatements++;
        continue;
      }
      if (tbl in FTS_CONTENT_COLUMNS) {
        const quotedFts = `"${tbl.replace(/"/g, '""')}"`;
        body.push(`INSERT OR IGNORE INTO ${quotedFts}${insert.rest}`);
        keptStatements++;
        rewrittenStatements++;
        continue;
      }
      if (tbl === 'sqlite_sequence' || tbl === 'projection_revisions' || tbl === 'projection_revision') {
        const quoted = `"${tbl.replace(/"/g, '""')}"`;
        body.push(`INSERT OR REPLACE INTO ${quoted}${insert.rest}`);
        keptStatements++;
        rewrittenStatements++;
        continue;
      }
    }

    body.push(stmt);
    keptStatements++;
  }

  const lines = [
    'PRAGMA foreign_keys=OFF;',
    'BEGIN IMMEDIATE;',
    'DROP TRIGGER IF EXISTS group_messages_fts_i;',
    'DROP TRIGGER IF EXISTS group_messages_fts_d;',
    'DROP TRIGGER IF EXISTS group_messages_fts_u;',
    ...body,
    ...GROUP_MESSAGES_FTS_TRIGGERS_CREATE,
    'COMMIT;',
    'PRAGMA foreign_keys=ON;',
  ];

  return {
    sql: `${lines.join('\n')}\n`,
    keptStatements,
    skippedStatements,
    rewrittenStatements,
  };
}

export interface D1ImportOptions {
  database?: string;
  dumpFile?: string;
  outPath: string;
  migrationsDir?: string;
  remote?: boolean;
  reconcileExtraMigrations?: string[];
}

export interface VerifyReport {
  sqlitePath: string;
  integrityCheck: string;
  foreignKeyViolations: number;
  migrationsCount: number;
  tableCounts: Record<string, number>;
  ftsCounts: Record<string, number>;
}

const KEY_TABLES = [
  'entries',
  'group_messages',
  'public_qa',
  'group_files',
  'kv_state',
  'projection_revisions',
] as const;

export function verifySqliteFile(sqlitePath: string): VerifyReport {
  const db = openNodeSqlite(sqlitePath);
  try {
    const integrityRow = db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
    const integrityCheck = integrityRow?.integrity_check ?? 'unknown';
    const fkRows = db.prepare('PRAGMA foreign_key_check').all();
    const migRow = db.prepare('SELECT COUNT(*) AS n FROM d1_migrations').get() as { n: number };

    const existingTables = new Set(
      (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map(r => r.name),
    );
    const tableCounts: Record<string, number> = {};
    for (const table of KEY_TABLES) {
      if (existingTables.has(table)) {
        const row = db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number };
        tableCounts[table] = Number(row.n ?? 0);
      }
    }
    const ftsCounts: Record<string, number> = {};
    for (const fts of FTS_VIRTUAL_TABLES) {
      if (existingTables.has(fts)) {
        const row = db.prepare(`SELECT COUNT(*) AS n FROM "${fts}"`).get() as { n: number };
        ftsCounts[fts] = Number(row.n ?? 0);
      }
    }

    return {
      sqlitePath,
      integrityCheck,
      foreignKeyViolations: fkRows.length,
      migrationsCount: Number(migRow.n ?? 0),
      tableCounts,
      ftsCounts,
    };
  } finally {
    db.close();
  }
}

export async function importD1ToSqlite(opts: D1ImportOptions): Promise<{
  filterResult: FilterD1Result;
  verify: VerifyReport;
}> {
  const migrationsDir = path.resolve(opts.migrationsDir ?? path.join(process.cwd(), 'gateway/migrations'));
  const outPath = path.resolve(opts.outPath);
  await fsp.mkdir(path.dirname(outPath), { recursive: true, mode: 0o700 });

  let rawSql: string;
  let tempDumpPath: string | null = null;

  if (opts.dumpFile) {
    rawSql = await fsp.readFile(path.resolve(opts.dumpFile), 'utf8');
  } else {
    if (!opts.database) {
      throw new Error('Either --dump-file or --database must be provided');
    }
    tempDumpPath = `${outPath}.cf-export-${process.pid}.sql`;
    const wranglerArgs = ['wrangler', 'd1', 'export', opts.database, '--no-schema', '--output', tempDumpPath];
    if (opts.remote !== false) wranglerArgs.push('--remote');
    await execFileAsync('pnpm', ['exec', ...wranglerArgs], { maxBuffer: 64 * 1024 * 1024 });
    rawSql = await fsp.readFile(tempDumpPath, 'utf8');
  }

  const filterResult = filterD1ExportSql(rawSql);
  const tmpSqlite = `${outPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    for (const suffix of ['', '-wal', '-shm']) {
      await fsp.rm(`${tmpSqlite}${suffix}`, { force: true });
    }
    const db = openNodeSqlite(tmpSqlite);
    try {
      applyMigrations(db, migrationsDir);
      db.exec(filterResult.sql);

      if (opts.reconcileExtraMigrations?.length) {
        const stmt = db.prepare('INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)');
        for (const name of opts.reconcileExtraMigrations) {
          stmt.run(name);
        }
      }

      // Trigger one WAL checkpoint before closing so the single .sqlite file is self-contained.
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } finally {
      db.close();
    }

    const verify = verifySqliteFile(tmpSqlite);
    if (verify.integrityCheck !== 'ok') {
      throw new Error(`SQLite integrity_check failed: ${verify.integrityCheck}`);
    }
    if (verify.foreignKeyViolations > 0) {
      throw new Error(`SQLite foreign_key_check found ${verify.foreignKeyViolations} violations`);
    }

    for (const suffix of ['-wal', '-shm']) {
      await fsp.rm(`${tmpSqlite}${suffix}`, { force: true });
      await fsp.rm(`${outPath}${suffix}`, { force: true });
    }
    await fsp.rename(tmpSqlite, outPath);
    return { filterResult, verify };
  } catch (err) {
    for (const suffix of ['', '-wal', '-shm']) {
      await fsp.rm(`${tmpSqlite}${suffix}`, { force: true }).catch(() => {});
    }
    throw err;
  } finally {
    if (tempDumpPath) {
      await fsp.rm(tempDumpPath, { force: true }).catch(() => {});
    }
  }
}

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
}

function sha256Hex(data: string | Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function encodeS3Path(urlPath: string): string {
  return urlPath
    .split('/')
    .map(seg => encodeURIComponent(decodeURIComponent(seg)).replace(/%2F/gi, '/'))
    .join('/');
}

/**
 * Create AWS Signature Version 4 headers for Cloudflare R2 S3-compatible GET/HEAD requests.
 */
export function signAwsV4Request(params: {
  method: 'GET' | 'HEAD';
  url: string;
  credentials: S3Credentials;
  now?: Date;
}): Record<string, string> {
  const parsed = new URL(params.url);
  const now = params.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = params.credentials.region ?? 'auto';
  const service = 's3';
  const payloadHash = sha256Hex('');

  const canonicalUri = encodeS3Path(parsed.pathname || '/');
  const queryEntries = Array.from(parsed.searchParams.entries()).sort(([aKey, aVal], [bKey, bVal]) =>
    aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey),
  );
  const canonicalQuery = queryEntries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const canonicalHeaders =
    `host:${parsed.host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${params.credentials.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return {
    Host: parsed.host,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    Authorization: `AWS4-HMAC-SHA256 Credential=${params.credentials.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export interface S3ObjectSummary {
  key: string;
  size: number;
  etag: string;
  lastModified: string;
}

export interface S3ListPage {
  objects: S3ObjectSummary[];
  isTruncated: boolean;
  nextContinuationToken?: string;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function extractXmlTag(block: string, tag: string): string | undefined {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? decodeXmlEntities(m[1]!.trim()) : undefined;
}

/**
 * Parse an S3 `ListObjectsV2` XML response without third-party XML dependencies.
 */
export function parseS3ListXml(xml: string): S3ListPage {
  const objects: S3ObjectSummary[] = [];
  const contentsRe = /<Contents>([\s\S]*?)<\/Contents>/g;
  for (const match of xml.matchAll(contentsRe)) {
    const block = match[1]!;
    const key = extractXmlTag(block, 'Key');
    if (!key) continue;
    const size = Number(extractXmlTag(block, 'Size') ?? '0');
    const etag = (extractXmlTag(block, 'ETag') ?? '').replace(/^"+|"+$/g, '');
    const lastModified = extractXmlTag(block, 'LastModified') ?? '';
    objects.push({ key, size, etag, lastModified });
  }
  const isTruncated = extractXmlTag(xml, 'IsTruncated') === 'true';
  const nextContinuationToken = extractXmlTag(xml, 'NextContinuationToken');
  return { objects, isTruncated, nextContinuationToken };
}

export async function syncR2BucketToFs(opts: {
  bucket: string;
  dir: string;
  endpoint: string;
  credentials: S3Credentials;
  prefix?: string;
  concurrency?: number;
  dryRun?: boolean;
}): Promise<{ listed: number; downloaded: number; skipped: number }> {
  const concurrency = Math.max(1, opts.concurrency ?? 24);
  const fsBucket = new FsR2Bucket(opts.dir);
  const baseEndpoint = opts.endpoint.replace(/\/+$/, '');

  const objects: S3ObjectSummary[] = [];
  let token: string | undefined;
  for (;;) {
    const url = new URL(`${baseEndpoint}/${encodeURIComponent(opts.bucket)}`);
    url.searchParams.set('list-type', '2');
    url.searchParams.set('max-keys', '1000');
    if (opts.prefix) url.searchParams.set('prefix', opts.prefix);
    if (token) url.searchParams.set('continuation-token', token);

    const headers = signAwsV4Request({ method: 'GET', url: url.toString(), credentials: opts.credentials });
    const res = await fetch(url, { headers });
    if (!res.ok) {
      throw new Error(`R2 ListObjectsV2 failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    }
    const page = parseS3ListXml(await res.text());
    objects.push(...page.objects);
    if (!page.isTruncated || !page.nextContinuationToken) break;
    token = page.nextContinuationToken;
  }

  let downloaded = 0;
  let skipped = 0;
  let cursor = 0;

  const worker = async () => {
    for (;;) {
      const idx = cursor++;
      if (idx >= objects.length) return;
      const obj = objects[idx]!;
      const existing = await fsBucket.head(obj.key);
      if (
        existing &&
        existing.size === obj.size &&
        (existing.customMetadata.cf_etag === obj.etag || existing.etag === obj.etag)
      ) {
        skipped++;
        continue;
      }
      if (opts.dryRun) {
        downloaded++;
        continue;
      }

      const encodedKey = obj.key.split('/').map(seg => encodeURIComponent(seg)).join('/');
      const getUrl = `${baseEndpoint}/${encodeURIComponent(opts.bucket)}/${encodedKey}`;
      const headers = signAwsV4Request({ method: 'GET', url: getUrl, credentials: opts.credentials });
      const res = await fetch(getUrl, { headers });
      if (!res.ok) {
        throw new Error(`R2 GetObject failed for ${obj.key} (${res.status})`);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      const httpMetadata: R2HttpMetadata = {};
      const ct = res.headers.get('content-type');
      const cc = res.headers.get('cache-control');
      const cd = res.headers.get('content-disposition');
      if (ct) httpMetadata.contentType = ct;
      if (cc) httpMetadata.cacheControl = cc;
      if (cd) httpMetadata.contentDisposition = cd;

      const customMetadata: Record<string, string> = {};
      if (obj.etag) customMetadata.cf_etag = obj.etag;
      res.headers.forEach((value, name) => {
        if (name.startsWith('x-amz-meta-')) {
          customMetadata[name.slice('x-amz-meta-'.length)] = value;
        }
      });

      await fsBucket.put(obj.key, bytes, { httpMetadata, customMetadata });
      downloaded++;
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, objects.length)) }, () => worker()));
  return { listed: objects.length, downloaded, skipped };
}

export async function copyStaticTree(srcDir: string, destDir: string): Promise<{ filesCopied: number }> {
  const src = path.resolve(srcDir);
  const dest = path.resolve(destDir);
  await fsp.mkdir(dest, { recursive: true, mode: 0o755 });
  let filesCopied = 0;

  async function walk(curSrc: string, curDest: string) {
    await fsp.mkdir(curDest, { recursive: true, mode: 0o755 });
    const entries = await fsp.readdir(curSrc, { withFileTypes: true });
    for (const entry of entries) {
      const from = path.join(curSrc, entry.name);
      const to = path.join(curDest, entry.name);
      if (entry.isDirectory()) {
        await walk(from, to);
      } else if (entry.isFile()) {
        const tmp = `${to}.tmp-${process.pid}`;
        await fsp.copyFile(from, tmp);
        await fsp.rename(tmp, to);
        filesCopied++;
      }
    }
  }

  await walk(src, dest);
  return { filesCopied };
}

export async function verifyR2Directory(dir: string, sampleSize = 50): Promise<{
  dir: string;
  objects: number;
  sidecars: number;
  danglingTempFiles: number;
  sampledMetaOk: number;
}> {
  const root = path.resolve(dir);
  let objects = 0;
  let sidecars = 0;
  let danglingTempFiles = 0;
  const metaFiles: string[] = [];

  async function walk(cur: string) {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(cur, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        if (entry.name.includes('.tmp-')) {
          danglingTempFiles++;
        } else if (entry.name.endsWith('.meta.json')) {
          sidecars++;
          if (metaFiles.length < sampleSize) metaFiles.push(full);
        } else {
          objects++;
        }
      }
    }
  }

  await walk(root);
  let sampledMetaOk = 0;
  for (const metaPath of metaFiles) {
    const parsed = JSON.parse(await fsp.readFile(metaPath, 'utf8')) as { size?: unknown };
    if (typeof parsed.size === 'number') sampledMetaOk++;
  }
  return { dir: root, objects, sidecars, danglingTempFiles, sampledMetaOk };
}

function usage(): string {
  return [
    'Usage: tsx scripts/migrate-cf-to-vps.ts <subcommand> [options]',
    '',
    'Subcommands:',
    '  d1      --out <sqlite-path> [--database <name> | --dump-file <sql-path>] [--migrations <dir>]',
    '  r2      --bucket <name> --dir <local-dir> --endpoint <url> [--prefix <p>] [--concurrency 24] [--dry-run]',
    '  static  --src <dir> --dest <dir>',
    '  verify  [--sqlite <path>] [--r2-dir <dir> ...]',
  ].join('\n');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(usage());
    return;
  }

  if (cmd === 'd1') {
    const outPath = cliFlag(argv, '--out');
    if (!outPath) throw new Error('--out <sqlite-path> is required');
    const res = await importD1ToSqlite({
      outPath,
      database: cliFlag(argv, '--database'),
      dumpFile: cliFlag(argv, '--dump-file'),
      migrationsDir: cliFlag(argv, '--migrations'),
      remote: !argv.includes('--local'),
    });
    console.log(JSON.stringify({ ok: true, cmd: 'd1', ...res }, null, 2));
    return;
  }

  if (cmd === 'r2') {
    const bucket = cliFlag(argv, '--bucket');
    const dir = cliFlag(argv, '--dir');
    const accountId = cliFlag(argv, '--account-id') ?? process.env.CF_ACCOUNT_ID;
    const endpoint = cliFlag(argv, '--endpoint') ?? (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : undefined);
    const accessKeyId = cliFlag(argv, '--access-key-id') ?? process.env.R2_ACCESS_KEY_ID;
    const secretAccessKey = cliFlag(argv, '--secret-access-key') ?? process.env.R2_SECRET_ACCESS_KEY;
    if (!bucket || !dir || !endpoint || !accessKeyId || !secretAccessKey) {
      throw new Error('--bucket, --dir, --endpoint (or --account-id), R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are required');
    }
    const res = await syncR2BucketToFs({
      bucket,
      dir,
      endpoint,
      credentials: { accessKeyId, secretAccessKey },
      prefix: cliFlag(argv, '--prefix'),
      concurrency: Number(cliFlag(argv, '--concurrency') ?? '24'),
      dryRun: argv.includes('--dry-run'),
    });
    console.log(JSON.stringify({ ok: true, cmd: 'r2', bucket, dir, ...res }, null, 2));
    return;
  }

  if (cmd === 'static') {
    const src = cliFlag(argv, '--src');
    const dest = cliFlag(argv, '--dest');
    if (!src || !dest) throw new Error('--src and --dest are required');
    const res = await copyStaticTree(src, dest);
    console.log(JSON.stringify({ ok: true, cmd: 'static', src, dest, ...res }, null, 2));
    return;
  }

  if (cmd === 'verify') {
    const sqlite = cliFlag(argv, '--sqlite');
    const r2Dirs: string[] = [];
    for (let i = 1; i < argv.length; i++) {
      if (argv[i] === '--r2-dir' && argv[i + 1]) r2Dirs.push(argv[++i]!);
    }
    const result = {
      sqlite: sqlite ? verifySqliteFile(sqlite) : undefined,
      r2: await Promise.all(r2Dirs.map(d => verifyR2Directory(d))),
    };
    console.log(JSON.stringify(result, null, 2));
    if (result.sqlite && (result.sqlite.integrityCheck !== 'ok' || result.sqlite.foreignKeyViolations > 0)) {
      process.exitCode = 1;
    }
    if (result.r2.some(r => r.danglingTempFiles > 0)) {
      process.exitCode = 1;
    }
    return;
  }

  throw new Error(`Unknown subcommand: ${cmd}\n${usage()}`);
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  main().catch(err => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
