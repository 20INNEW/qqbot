/**
 * One-off backfill of what happened before the trace export went live.
 * Runs on the VPS, as the user whose `cf` CLI is logged in, from a checkout with dependencies installed:
 *
 *   pnpm exec tsx scripts/backfill-observability.ts --env-file /path/to/langfuse/.env --db <D1 id> \
 *     --before-group <ISO> --before-web <ISO> --before-archive <ISO> [--only traces,web,scores,archive,images]
 *     [--web-skip <n>: resume after the first n web logs] [--dry-run]
 *
 * Reads production D1 and R2 through `cf` (read only) and writes with the same exporter the Workers use:
 * - group-turn traces: every row of conversation_turns (the delivered Q&A, since 2026-09) before --before-group; the
 *   full request tree from group_agent_traces where D1 still has it (30 days), the turn row's facts from
 *   group_agent_turns (180 days), else question and answer only (tag backfill-partial, trace name group-turn-history:
 *   its latency is unknown);
 * - web-turn traces: every web-agent/ log in R2 qqbot-agent-logs before --before-web (full TurnLog);
 * - user_feedback scores from answer_feedback;
 * - the group message archive from D1 group_messages before --before-archive (source "backfill");
 * - archive images still in R2 qqbot-media (group_message_images keeps 7 days).
 * Trace ids are the live formula, so a turn sent live and backfilled is one trace. Every backfilled trace is tagged
 * `backfill`. Nothing is deleted or changed in D1 or R2.
 */
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { TraceExporter, flushTraces, traceConfig } from "../src/observability/exporter.js";
import type { CallTrace } from "../src/observability/llm-trace.js";
import { localDay } from "../src/observability/llm-trace.js";
import type { LogRecord } from "../src/observability/otlp.js";
import { groupTurnTrace } from "../src/group-agent/turn-trace.js";
import type { GroupTurnLog } from "../src/group-agent/turn-log.js";
import { webTurnTrace } from "../src/web-agent/turn-trace.js";
import type { TurnLog } from "../src/web-agent/turn-log.js";
import { sniffImage } from "../src/group-agent/message-archive.js";

const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const envFile = flag("--env-file"), db = flag("--db");
const beforeGroup = flag("--before-group"), beforeWeb = flag("--before-web"), beforeArchive = flag("--before-archive");
const only = new Set((flag("--only") ?? "traces,web,scores,archive,images").split(","));
const dryRun = args.includes("--dry-run");
if (!envFile || !db || !beforeGroup || !beforeWeb || !beforeArchive) throw new Error("--env-file, --db, --before-group, --before-web and --before-archive are required");

const dotenv = Object.fromEntries(fs.readFileSync(envFile, "utf8").split("\n").flatMap(line => {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
  return m ? [[m[1]!, m[2]!]] : [];
}));
const host = dotenv.LANGFUSE_HOST!;
const config = traceConfig({
  OTLP_ENDPOINT: `https://${host}/otlp`, OTLP_TOKEN: dotenv.OTLP_TOKEN_PRODUCTION, TRACE_ENVIRONMENT: "production",
  LANGFUSE_BASE_URL: `https://${host}`, LANGFUSE_PUBLIC_KEY: dotenv.LANGFUSE_INIT_PROJECT_PUBLIC_KEY, LANGFUSE_SECRET_KEY: dotenv.LANGFUSE_INIT_PROJECT_SECRET_KEY,
  ARCHIVE_S3_ENDPOINT: `https://media.${host}`, ARCHIVE_S3_ACCESS_KEY: dotenv.ARCHIVE_S3_ACCESS_KEY, ARCHIVE_S3_SECRET_KEY: dotenv.ARCHIVE_S3_SECRET_KEY,
}, "qqbot-backfill")!;
const failures: string[] = [];
const exporter = new TraceExporter(config, { log: (event, data) => { failures.push(`${event} ${JSON.stringify(data)}`); } });

const cf = (argv: string[]) => execFileSync("cf", argv, { maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "pipe"] });
function query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
  const out = JSON.parse(cf(["d1", "query", db!, "--sql", sql, ...(params.length ? ["--params", ...params.map(String)] : [])]).toString("utf8"));
  const result = out.result ?? out;
  return ((Array.isArray(result) ? result[0] : result)?.results ?? []) as T[];
}
/** All rows of `sql` (which must end in ORDER BY <key>) in pages, keyed on `key` > the last value. */
function* paged<T extends Record<string, unknown>>(sql: (after: string) => string, key: string, size = 500): Generator<T[]> {
  let after = "";
  for (;;) {
    const rows = query<T>(`${sql(after)} LIMIT ${size}`);
    if (!rows.length) return;
    yield rows;
    after = String(rows.at(-1)![key]);
    if (rows.length < size) return;
  }
}
const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
function r2List(bucket: string, prefix: string): string[] {
  const keys: string[] = [];
  let startAfter: string | undefined;
  for (;;) {
    const page = JSON.parse(cf(["r2", "objects", "list", "--bucket-name", bucket, "--prefix", prefix, "--per-page", "1000", ...(startAfter ? ["--start-after", startAfter] : [])]).toString("utf8")) as { key: string }[];
    keys.push(...page.map(o => o.key));
    if (page.length < 1000) return keys;
    startAfter = page.at(-1)!.key;
  }
}
/** `cf` gives up on a slow object now and then: three tries, then undefined (counted, the run goes on). */
function r2Get(bucket: string, key: string): Buffer | undefined {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return cf(["r2", "objects", "get", key, "--bucket-name", bucket]); } catch {}
  }
  count(`r2 read failed (${bucket})`);
  return undefined;
}

const counts: Record<string, number> = {};
const count = (what: string, n = 1) => { counts[what] = (counts[what] ?? 0) + n; };
const backfillTags = (trace: CallTrace, partial: boolean): CallTrace => ({ ...trace, tags: [...(trace.tags ?? []), "backfill", ...(partial ? ["backfill-partial"] : [])] });

/** D1 traces keep "[N base64 chars]" where image bytes were: shown as a note, never uploaded. */
function withoutImageBytes(messages: unknown[]): unknown[] {
  return messages.map(message => {
    const content = (message as { content?: unknown })?.content;
    if (!Array.isArray(content)) return message;
    return { ...(message as object), content: content.map((block: { type?: string; data?: unknown; mimeType?: string }) => block?.type === "image" && typeof block.data === "string" && block.data.startsWith("[") ? { type: "text", text: `[image ${block.mimeType ?? "unknown"}, ${block.data.slice(1, -1)}]` } : block) };
  });
}

async function sendTrace(trace: CallTrace): Promise<void> {
  if (dryRun) return;
  await exporter.call(trace);
}

async function groupTraces(): Promise<void> {
  type Conv = { scope: string; id: string; time: string; question: string; answer: string; delivery: string | null; outcome: string | null };
  for (const rows of paged<Conv & { k: string }>(after => `SELECT scope, id, time, question, answer, delivery, outcome, time || '|' || scope || '|' || id AS k FROM conversation_turns WHERE time < ${quote(beforeGroup!)} AND scope LIKE 'group:%' AND (time || '|' || scope || '|' || id) > ${quote(after)} ORDER BY k`, "k", 200)) {
    const ids = rows.map(r => quote(r.id)).join(",");
    const metas = new Map(query<Record<string, unknown>>(`SELECT * FROM group_agent_turns WHERE turn_id IN (${ids})`).map(r => [String(r.turn_id), r]));
    const logs = new Map(query<{ turn_id: string; trace: string }>(`SELECT turn_id, trace FROM group_agent_traces WHERE turn_id IN (${ids})`).map(r => [r.turn_id, r.trace]));
    for (const row of rows) {
      const m = /^group:(\d+):user:(\d+)$/.exec(row.scope);
      if (!m) continue;
      const [, groupId, userId] = m as unknown as [string, string, string];
      const meta = metas.get(row.id);
      const raw = logs.get(row.id);
      const log = raw ? JSON.parse(raw) as GroupTurnLog : undefined;
      const started = Date.parse(log?.at ?? String(meta?.at ?? row.time));
      if (log) {
        const trace = groupTurnTrace(
          { groupId, turnId: row.id, question: log.question || row.question, userId, at: log.at } as never,
          { answer: row.answer, provider: log.provider, model: log.model, fallback: log.fallback, tools: log.tools ?? [], failure: log.failure, delivery: log.delivery ?? row.delivery ?? undefined },
          { system: log.system?.text, prompt: log.prompt, attempts: log.attempts.map(a => ({ ...a, messages: withoutImageBytes(a.messages) })), toolFailures: log.toolFailures, images: log.images, profile: log.profile } as never,
          { started, ms: log.ms, status: log.status, notice: log.notice, document: log.document, stopped: log.stopped, skipped: log.skipped, noAnswer: log.noAnswer, error: log.error },
        );
        await sendTrace(backfillTags(trace, false));
        count("group-turn full");
      } else {
        const ms = Number(meta?.ms ?? 0);
        const status = String(meta?.status ?? "ok");
        // Without the turn row the latency is unknown: a separate name keeps these out of group-turn's latency.
        await sendTrace(backfillTags({
          kind: "group-turn", ...(meta ? {} : { name: "group-turn-history" }), key: `${groupId}:${row.id}`, start: started, end: started + Math.max(0, ms), type: "agent",
          session: `${groupId}:${localDay(started)}`, user: userId,
          input: { question: row.question }, output: { answer: row.answer, status, ...(row.delivery ? { delivery: row.delivery } : {}) },
          metadata: { group: groupId, turn: row.id, status, provider: meta?.provider, model: meta?.model, fallback: meta?.fallback ? true : undefined, failure: meta?.failure ?? undefined, tools: meta?.tools ?? undefined, input_tokens: meta?.input_tokens, output_tokens: meta?.output_tokens, delivery: meta?.delivery ?? row.delivery ?? undefined, backfill: meta ? "turn-row" : "conversation-only" },
          tags: ["group-turn", status, ...(meta?.model ? [String(meta.model)] : [])],
          system: "", attempts: [],
        }, true));
        count(meta ? "group-turn partial (turn row)" : "group-turn partial (Q&A only)");
      }
    }
    await exporter.flush();
    console.log(`group traces so far: ${JSON.stringify(counts)}`);
  }
}

async function webTraces(): Promise<void> {
  const keys = r2List("qqbot-agent-logs", "web-agent/").filter(k => k.endsWith(".json") && !k.endsWith(".stop.json")).slice(Number(flag("--web-skip") ?? 0));
  for (const key of keys) {
    const bytes = r2Get("qqbot-agent-logs", key);
    if (!bytes) continue;
    const log = JSON.parse(bytes.toString("utf8")) as TurnLog;
    if (!(Date.parse(log.at) < Date.parse(beforeWeb!))) continue;
    await sendTrace(backfillTags(webTurnTrace(log), false));
    count("web-turn");
    if (counts["web-turn"]! % 100 === 0) { await exporter.flush(); console.log(`web traces so far: ${counts["web-turn"]}`); }
  }
  await exporter.flush();
}

async function scores(): Promise<void> {
  type Vote = { source: string; turn_id: string; voter: string; vote: string; reason: string | null; created_at: string };
  for (const v of query<Vote>("SELECT source, turn_id, voter, vote, reason, created_at FROM answer_feedback ORDER BY created_at")) {
    let traceId: string | undefined, timestamp = v.created_at;
    if (v.source === "web") {
      traceId = await exporter.traceId("web-turn", v.turn_id);
      const turn = query<{ at: string }>(`SELECT at FROM web_agent_turns WHERE id = ${quote(v.turn_id)}`)[0];
      if (turn) timestamp = turn.at;
    } else {
      const turnId = v.turn_id.split(":").at(-1)!;
      const conv = query<{ scope: string; time: string }>(`SELECT scope, time FROM conversation_turns WHERE id = ${quote(turnId)} AND scope LIKE 'group:%'`)[0];
      const groupId = conv && /^group:(\d+):/.exec(conv.scope)?.[1];
      if (!groupId) { count("score skipped (turn not found)"); continue; }
      traceId = await exporter.traceId("group-turn", `${groupId}:${turnId}`);
      timestamp = conv.time;
    }
    if (!dryRun) await exporter.score({ traceId, voter: v.voter, name: "user_feedback", value: v.vote, ...(v.reason ? { comment: v.reason } : {}), timestamp, metadata: { source: v.source, backfill: true } });
    count("score");
  }
  await exporter.flush();
}

async function archive(): Promise<void> {
  type Msg = { seq: number; group_id: number; id: string; at: string; role: string; user_id: number | null; nick: string | null; text: string; truncated: number; turn_id: string | null; reply_to: string | null; images: number | null; private_knowledge: number; audit_only: number };
  for (const rows of paged<Msg>(after => `SELECT seq, group_id, id, at, role, user_id, nick, text, truncated, turn_id, reply_to, images, private_knowledge, audit_only FROM group_messages WHERE at < ${quote(beforeArchive!)} AND seq > ${after || 0} ORDER BY seq`, "seq", 1000)) {
    const records: LogRecord[] = rows.map(r => ({
      time: Date.parse(r.at),
      body: r.text,
      attributes: {
        "qqbot.kind": "group_message",
        "qqbot.role": r.role,
        "qqbot.group": String(r.group_id),
        "qqbot.user": r.user_id != null ? String(r.user_id) : undefined,
        "qqbot.nick": r.nick ?? undefined,
        "qqbot.message_id": r.role === "user" && r.turn_id ? r.turn_id : undefined,
        "qqbot.reply_to": r.reply_to ? (JSON.parse(r.reply_to) as string[]) : r.role === "bot" && r.turn_id ? [r.turn_id] : undefined,
        "qqbot.image_count": r.images ?? undefined,
        "qqbot.truncated": r.truncated ? true : undefined,
        "qqbot.private_knowledge": r.private_knowledge ? true : undefined,
        "qqbot.audit_only": r.audit_only ? true : undefined,
        "qqbot.d1_id": r.id,
        "qqbot.source": "backfill",
      },
    }));
    if (!dryRun) await exporter.logs(records);
    count("archive message", records.length);
    console.log(`archive so far: ${counts["archive message"]}`);
  }
}

async function images(): Promise<void> {
  const rows = query<{ r2_key: string }>("SELECT DISTINCT r2_key FROM group_message_images WHERE r2_key IS NOT NULL");
  for (const { r2_key } of rows) {
    const sha256 = r2_key.split("/").at(-1)!.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha256)) { count("image skipped (key)"); continue; }
    if (dryRun) { count("image"); continue; }
    await exporter.archiveImage(sha256, async () => {
      const bytes = r2Get("qqbot-media", r2_key);
      if (!bytes) return undefined;
      const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      return { data, type: sniffImage(data) };
    });
    count("image");
  }
  await exporter.flush();
}

if (only.has("traces")) await groupTraces();
if (only.has("web")) await webTraces();
if (only.has("scores")) await scores();
if (only.has("archive")) await archive();
if (only.has("images")) await images();
await flushTraces();
console.log(JSON.stringify({ counts, failures: failures.length, firstFailures: failures.slice(0, 5) }, null, 1));
