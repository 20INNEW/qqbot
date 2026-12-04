import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SqlDb, SqlStatement, SqlValue } from './sql.js';

export const STAGING_DATABASE = 'qqbot-database-staging';
export const PRODUCTION_DATABASE = 'qqbot-database';

/** The staging binding declared in wrangler. Full-line comments are dropped; string values are left intact. */
export function stagingDatabaseName(jsonc: string): string {
  const json = JSON.parse(jsonc.split('\n').filter(line => !/^\s*\/\//.test(line)).join('\n'));
  const name = json?.env?.staging?.d1_databases?.[0]?.database_name;
  if (typeof name !== 'string' || !name) throw new Error('staging 的 wrangler 没有 D1 库名');
  return name;
}

/** 正式环境的库名，取自 wrangler 顶层（不是 env.staging）。 */
export function productionDatabaseName(jsonc: string): string {
  const json = JSON.parse(jsonc.split('\n').filter(line => !/^\s*\/\//.test(line)).join('\n'));
  const name = json?.d1_databases?.[0]?.database_name;
  if (typeof name !== 'string' || !name) throw new Error('正式环境的 wrangler 没有 D1 库名');
  return name;
}

/** Refuses every name other than the production database. */
export function assertProductionDatabase(name: string): void {
  if (name !== PRODUCTION_DATABASE) throw new Error(`只允许写入 ${PRODUCTION_DATABASE}，已拒绝其他库名。`);
}

/** Refuses every name other than the staging database. */
export function assertStagingDatabase(name: string): void {
  if (name !== STAGING_DATABASE) throw new Error(`只允许写入 ${STAGING_DATABASE}，已拒绝其他库名。`);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function mergeJson(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? mergeJson(out[k] as Record<string, unknown>, v) : v;
  }
  return out;
}

/** Reads `config.json` (or `config.example.json` fallback) and merges optional `config.override.json` (matching the repo config layout). */
export function loadRepoConfig(repoRoot = path.resolve(import.meta.dirname, '..', '..')): Record<string, any> {
  const realPath = path.join(repoRoot, 'config.json');
  const examplePath = path.join(repoRoot, 'config.example.json');
  const basePath = fs.existsSync(realPath) ? realPath : (fs.existsSync(examplePath) ? examplePath : '');
  const base = basePath ? (JSON.parse(fs.readFileSync(basePath, 'utf8')) as Record<string, unknown>) : {};
  const overridePath = path.join(repoRoot, 'config.override.json');
  if (!fs.existsSync(overridePath)) return base;
  const override = JSON.parse(fs.readFileSync(overridePath, 'utf8')) as Record<string, unknown>;
  return isPlainObject(override) ? mergeJson(base, override) : base;
}

function sqlLiteral(v: SqlValue): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('non-finite number');
    return String(v);
  }
  return `'${String(v).replaceAll("'", "''")}'`;
}

function renderSql(query: string, params: readonly SqlValue[]): string {
  let idx = 0;
  return query.replace(/\?/g, () => sqlLiteral(params[idx++] ?? null));
}

function parseWranglerResults(out: string): Record<string, unknown>[] {
  const start = out.indexOf('[');
  if (start < 0) return [];
  const parsed = JSON.parse(out.slice(start)) as Array<{ results?: Record<string, unknown>[] }>;
  return parsed[0]?.results ?? [];
}

/** Minimal `SqlDb` backed by `npx wrangler d1 execute --remote` for ops scripts. */
export function createWranglerSql(
  db: string,
  opts: { root?: string; configPath?: string } = {},
): SqlDb {
  const root = opts.root ?? path.resolve(import.meta.dirname, '..', '..');
  const configPath = opts.configPath ?? 'gateway/wrangler.jsonc';

  const runWrangler = (args: string[]): string => {
    const r = spawnSync('npx', ['wrangler', ...args], {
      cwd: root,
      encoding: 'utf8',
      shell: process.platform === 'win32',
      maxBuffer: 16 * 1024 * 1024,
    });
    if (r.status !== 0) {
      const msg = (r.stderr || r.stdout || '').replace(/\x1b\[[0-9;]*m/g, '').trim().slice(0, 300);
      throw new Error(`wrangler d1 execute 失败（检查 wrangler 登录和权限）：${msg}`);
    }
    return r.stdout ?? '';
  };

  const execCommand = (sqlText: string): Record<string, unknown>[] => {
    const command = process.platform === 'win32' ? `"${sqlText}"` : sqlText;
    return parseWranglerResults(
      runWrangler(['d1', 'execute', db, '--remote', '--json', '--command', command, '--config', configPath]),
    );
  };

  const parts = new WeakMap<SqlStatement, { sql: string; params: SqlValue[] }>();

  const makeStmt = (sql: string, params: SqlValue[] = []): SqlStatement => {
    const stmt: SqlStatement = {
      bind(...values: SqlValue[]) {
        return makeStmt(sql, values);
      },
      async first<T = Record<string, SqlValue>>() {
        const rows = execCommand(renderSql(sql, params));
        return (rows[0] as T | undefined) ?? null;
      },
      async all<T = Record<string, SqlValue>>() {
        return execCommand(renderSql(sql, params)) as T[];
      },
      async run() {
        execCommand(renderSql(sql, params));
        return { changes: 0 };
      },
    };
    parts.set(stmt, { sql, params });
    return stmt;
  };

  return {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch(statements: SqlStatement[]) {
      if (!statements.length) return [];
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrangler-sql-'));
      const file = path.join(dir, 'batch.sql');
      const body = statements.map(s => {
        const p = parts.get(s);
        if (!p) throw new Error('foreign SqlStatement passed to wrangler batch');
        return `${renderSql(p.sql, p.params).replace(/;\s*$/, '')};`;
      }).join('\n');
      fs.writeFileSync(file, body, { mode: 0o600 });
      try {
        runWrangler(['d1', 'execute', db, '--remote', '--yes', '--file', file, '--config', configPath]);
        return statements.map(() => ({ changes: 0 }));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
