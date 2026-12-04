/**
 * Pulls traces out of Langfuse as JSONL, the raw material for eval suites.
 *
 *   pnpm exec tsx eval/langfuse-pull.ts feedback [--value down|up] [--env production] [--out file.jsonl]
 *   pnpm exec tsx eval/langfuse-pull.ts trace <traceId> [--out file.json]
 *
 * `feedback`: one line per trace that got a user_feedback vote: the vote(s), the root's input/output/metadata and
 * every generation and tool call with its input and output. Reads LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY and
 * LANGFUSE_SECRET_KEY. Writes nothing back to Langfuse.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LangfuseReader, json, langfuseFromEnv, type Observation, type Score } from "./langfuse.js";

export interface PulledTrace {
  traceId: string;
  traceName?: string;
  environment?: string;
  sessionId?: string | null;
  userId?: string | null;
  tags?: string[];
  start: string;
  votes: { value: Score["value"]; comment?: string | null; timestamp: string; source?: unknown }[];
  input: unknown;
  output: unknown;
  metadata?: Record<string, unknown>;
  generations: { name: string; model?: string | null; input: unknown; output: unknown; usage?: Record<string, number>; cost?: number | null; latency?: number | null }[];
  tools: { name: string; input: unknown; output: unknown; level?: string; latency?: number | null }[];
}

/** One voted trace as a line: its root, generations and tool calls, newest vote last. */
export function pulled(spans: Observation[], votes: Score[]): PulledTrace {
  const root = spans.find(s => s.isRootObservation) ?? spans[0]!;
  return {
    traceId: root.traceId,
    traceName: root.traceName,
    environment: root.environment,
    sessionId: root.sessionId,
    userId: root.userId,
    tags: root.tags,
    start: root.startTime,
    votes: votes.sort((a, b) => a.timestamp.localeCompare(b.timestamp)).map(v => ({ value: v.value, comment: v.comment, timestamp: v.timestamp, source: v.metadata?.source })),
    input: json(root.input),
    output: json(root.output),
    metadata: root.metadata,
    generations: spans.filter(s => s.type === "GENERATION").map(s => ({ name: s.name, model: s.model, input: json(s.input), output: json(s.output), usage: s.usageDetails, cost: s.totalCost, latency: s.latency })),
    tools: spans.filter(s => s.type === "TOOL").map(s => ({ name: s.name, input: json(s.input), output: json(s.output), level: s.level, latency: s.latency })),
  };
}

/** Every trace with a user_feedback vote (optionally only `value`), pulled in full. */
export async function* feedback(reader: LangfuseReader, options: { value?: "up" | "down"; environment?: string } = {}): AsyncGenerator<PulledTrace> {
  const byTrace = new Map<string, Score[]>();
  for await (const score of reader.scores({ name: "user_feedback", dataType: "CATEGORICAL", environment: options.environment ?? "production", ...(options.value ? { value: options.value } : {}) })) {
    const traceId = score.subject?.kind === "trace" ? score.subject.id : score.subject?.traceId;
    if (traceId) byTrace.set(traceId, [...(byTrace.get(traceId) ?? []), score]);
  }
  for (const [traceId, votes] of byTrace) {
    const spans = await reader.trace(traceId);
    if (spans.length) yield pulled(spans, votes);
  }
}

async function main(argv: string[]): Promise<void> {
  const flag = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const reader = new LangfuseReader(langfuseFromEnv());
  const out = flag("--out");
  const write = (text: string) => out ? fs.appendFileSync(out, text) : process.stdout.write(text);
  if (out) fs.writeFileSync(out, "");
  if (argv[0] === "feedback") {
    const value = flag("--value");
    if (value && value !== "up" && value !== "down") throw new Error("--value is up or down");
    let n = 0;
    for await (const line of feedback(reader, { value: value as "up" | "down" | undefined, environment: flag("--env") })) { write(JSON.stringify(line) + "\n"); n++; }
    console.error(`${n} traces`);
  } else if (argv[0] === "trace" && argv[1]) {
    write(JSON.stringify(pulled(await reader.trace(argv[1]), []), null, 2) + "\n");
  } else {
    throw new Error("usage: langfuse-pull.ts feedback [--value down|up] [--env production] [--out file] | trace <traceId> [--out file]");
  }
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entry && entry === path.resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch(error => { console.error(String(error?.message ?? error)); process.exit(1); });
}
