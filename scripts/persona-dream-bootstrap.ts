/**
 * Sync repo `corpus/*.md` + configured `BLOG_ORIGIN` blog/notes into remote D1 `group_corpus`, and optionally run an
 * `xhigh` Bootstrap Dreaming pass over recent `group_messages` episodes (#1718).
 *
 *   pnpm exec tsx scripts/persona-dream-bootstrap.ts [--production] [--sync-only] [--from YYYY-MM-DD] [--to YYYY-MM-DD]
 *
 * Uses `npx wrangler d1 execute` for D1 reads/writes and calls Gemini 4 Hydrogen on Google AI Studio with `xhigh`
 * thinking, key from the private file `~/.config/qqbot/google-ai-studio-key`. Never prints QQ numbers or secrets.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SqlDb, SqlStatement, SqlValue } from "../src/db/sql.js";
import { syncBlogToCorpus } from "../src/dream/blog-sync.js";
import { runDreamCycle } from "../src/dream/engine.js";
import { GEMINI4_HYDROGEN_LIMITS, GEMINI4_HYDROGEN_MODEL, GOOGLE_AI_STUDIO_BASE_URL, GOOGLE_AI_STUDIO_PROVIDER } from "../src/google-ai-studio.js";
import { geminiStream } from "../src/google-ai-studio-stream.js";
import { normalizeContext } from "@earendil-works/pi-ai";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function sqlLiteral(v: SqlValue): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("non-finite number");
    return String(v);
  }
  return `'${String(v).replaceAll("'", "''")}'`;
}

function renderSql(query: string, params: readonly SqlValue[]): string {
  let idx = 0;
  return query.replace(/\?/g, () => sqlLiteral(params[idx++] ?? null));
}

function parseWranglerJson(out: string): Record<string, unknown>[] {
  const start = out.indexOf("[");
  if (start < 0) return [];
  const parsed = JSON.parse(out.slice(start)) as Array<{
    results?: Record<string, unknown>[] | { columns?: string[]; rows?: unknown[][] };
  }>;
  const rows: Record<string, unknown>[] = [];
  for (const part of parsed) {
    if (Array.isArray(part.results)) {
      rows.push(...part.results);
    } else if (part.results && Array.isArray(part.results.columns) && Array.isArray(part.results.rows)) {
      const cols = part.results.columns;
      for (const r of part.results.rows) {
        rows.push(Object.fromEntries(cols.map((c, i) => [c, r[i]])));
      }
    }
  }
  return rows;
}

function createWranglerSql(production: boolean): SqlDb {
  const dbName = production ? "qqbot-database" : "qqbot-database-staging";
  const extraArgs = production ? [] : ["--env", "staging"];

  const execCommand = (sqlText: string): Record<string, unknown>[] => {
    const out = execFileSync(
      "npx",
      ["wrangler", "d1", "execute", dbName, "--remote", "--json", "--config", path.join(ROOT, "gateway/wrangler.jsonc"), ...extraArgs, "--command", sqlText],
      { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
    );
    return parseWranglerJson(out);
  };

  const execFileSql = (sqlText: string): Record<string, unknown>[] => {
    const tmp = path.join(os.tmpdir(), `qqbot-d1-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.sql`);
    fs.writeFileSync(tmp, sqlText, { mode: 0o600 });
    try {
      const out = execFileSync(
        "npx",
        ["wrangler", "d1", "execute", dbName, "--remote", "--json", "--config", path.join(ROOT, "gateway/wrangler.jsonc"), ...extraArgs, "--file", tmp],
        { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
      );
      return parseWranglerJson(out);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  };

  const execAny = (sqlText: string): Record<string, unknown>[] =>
    Buffer.byteLength(sqlText, "utf8") <= 32_000 && !sqlText.includes(";\n") ? execCommand(sqlText) : execFileSql(sqlText);

  const makeStmt = (query: string, bound: SqlValue[] = []): SqlStatement & { __sql: () => string } => ({
    __sql: () => renderSql(query, bound),
    bind: (...values: SqlValue[]) => makeStmt(query, values),
    async first<T = Record<string, SqlValue>>(col?: string): Promise<T | null> {
      const rows = execAny(renderSql(query, bound));
      if (!rows.length) return null;
      return (col ? rows[0]![col] : rows[0]) as T;
    },
    async all<T = Record<string, SqlValue>>(): Promise<T[]> {
      return execAny(renderSql(query, bound)) as T[];
    },
    async run(): Promise<{ changes: number }> {
      execAny(renderSql(query, bound));
      return { changes: 1 };
    },
  });

  return {
    prepare: (query: string) => makeStmt(query),
    async batch(statements: SqlStatement[]): Promise<{ changes: number }[]> {
      if (!statements.length) return [];
      const joined = statements.map((s) => (s as SqlStatement & { __sql: () => string }).__sql() + ";").join("\n");
      execFileSql(joined);
      return statements.map(() => ({ changes: 1 }));
    },
  };
}

async function syncRepoAboutFiles(sql: SqlDb): Promise<number> {
  const dir = path.join(ROOT, "corpus");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
  const nowIso = new Date().toISOString();
  let written = 0;
  for (const name of files) {
    const value = fs.readFileSync(path.join(dir, name), "utf8");
    const hash = createHash("sha256").update(value).digest("hex");
    const key = `file:${name}`;
    const cur = await sql.prepare("SELECT hash FROM group_corpus WHERE key = ?").bind(key).first<{ hash: string }>();
    if (cur?.hash === hash) continue;
    await sql
      .prepare("INSERT INTO group_corpus(key, value, hash, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, hash = excluded.hash, updated_at = excluded.updated_at")
      .bind(key, value, hash, nowIso)
      .run();
    written++;
  }
  return written;
}

async function callHydrogenXhigh(system: string, user: string): Promise<{ text: string; model: string }> {
  const keyPath = path.join(os.homedir(), ".config/qqbot/google-ai-studio-key");
  if (!fs.existsSync(keyPath)) throw new Error("缺少 ~/.config/qqbot/google-ai-studio-key");
  const apiKey = fs.readFileSync(keyPath, "utf8").trim();
  const model = {
    id: GEMINI4_HYDROGEN_MODEL, name: "Gemini 4 Hydrogen", api: "google-generative-ai" as const, provider: GOOGLE_AI_STUDIO_PROVIDER,
    baseUrl: GOOGLE_AI_STUDIO_BASE_URL, reasoning: true, input: ["text" as const], ...GEMINI4_HYDROGEN_LIMITS,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const context = normalizeContext({ systemPrompt: system, messages: [{ role: "user", content: user, timestamp: Date.now() }] });
  const result = await geminiStream(model, context, {
    apiKey, reasoning: "xhigh", maxTokens: 32768, signal: AbortSignal.timeout(300_000),
  }).result();
  if (result.stopReason === "error" || result.stopReason === "aborted") throw new Error(`Gemini: ${(result.errorMessage ?? result.stopReason).slice(0, 300)}`);
  const content = result.content.filter(block => block.type === "text").map(block => block.text).join("").trim();
  if (!content) throw new Error("Gemini returned empty content");
  return { text: content, model: `${GOOGLE_AI_STUDIO_PROVIDER}/${GEMINI4_HYDROGEN_MODEL}` };
}

async function main() {
  const argv = process.argv.slice(2);
  const production = argv.includes("--production");
  const syncOnly = argv.includes("--sync-only");
  const argOf = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const fromDay = argOf("--from") ?? "2026-10-20";
  const toDay = argOf("--to") ?? new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

  const sql = createWranglerSql(production);
  const aboutWritten = await syncRepoAboutFiles(sql);
  const blogResult = await syncBlogToCorpus(sql, { maxFetches: 60 });
  console.log(JSON.stringify({ env: production ? "production" : "staging", aboutWritten, blogChecked: blogResult.checked, blogFetched: blogResult.fetched, blogWritten: blogResult.written }));

  if (syncOnly) return;

  const groupRows = await sql.prepare("SELECT DISTINCT group_id FROM group_messages").all<{ group_id: number }>();
  const groups = groupRows.map((r) => Number(r.group_id)).filter((n) => Number.isSafeInteger(n) && n > 0);
  const outcome = await runDreamCycle({
    sql,
    groups,
    generate: ({ system, user }: { system: string; user: string }) => callHydrogenXhigh(system, user),
    log: (event: string, data: Record<string, unknown>) => console.log(JSON.stringify({ event, ...data })),
  }, { kind: "bootstrap", fromDay, toDay, skipBlogSync: true, force: true });

  console.log(JSON.stringify({ bootstrap: "done", ...outcome }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
