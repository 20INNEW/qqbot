/**
 * Read access to the self-hosted Langfuse for eval code. Langfuse runs in v4 events_only
 * mode, where the v1 traces/observations/scores/sessions endpoints answer 404: traces are read as observations
 * (`GET /api/public/v2/observations`, one row per span, the root has `isRootObservation`), scores with
 * `GET /api/public/v3/scores`. Both page with a cursor. No dependencies: plain fetch with Basic Auth.
 */
export interface LangfuseAuth {
  /** e.g. https://<LANGFUSE_HOST> (no trailing slash). */
  baseUrl: string;
  publicKey: string;
  secretKey: string;
}

/** LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY, as the official SDKs read them. */
export function langfuseFromEnv(env: Record<string, string | undefined> = process.env): LangfuseAuth {
  const baseUrl = env.LANGFUSE_BASE_URL?.trim().replace(/\/+$/, "");
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim(), secretKey = env.LANGFUSE_SECRET_KEY?.trim();
  if (!baseUrl || !publicKey || !secretKey) throw new Error("set LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY");
  return { baseUrl, publicKey, secretKey };
}

/** One observation (span) as the v2 API returns it; which fields are present depends on `fields`. */
export interface Observation {
  id: string;
  traceId: string;
  parentObservationId: string | null;
  type: "AGENT" | "CHAIN" | "SPAN" | "GENERATION" | "TOOL" | "EVENT" | string;
  name: string;
  startTime: string;
  endTime: string | null;
  level?: string;
  statusMessage?: string;
  environment?: string;
  traceName?: string;
  userId?: string | null;
  sessionId?: string | null;
  tags?: string[];
  isRootObservation?: boolean;
  /** Raw strings: JSON for our spans, parse with `json()`. */
  input?: string | null;
  output?: string | null;
  metadata?: Record<string, unknown>;
  model?: string | null;
  usageDetails?: Record<string, number>;
  costDetails?: Record<string, number>;
  totalCost?: number | null;
  latency?: number | null;
  timeToFirstToken?: number | null;
  [key: string]: unknown;
}

export interface Score {
  id: string;
  name: string;
  value: string | number | boolean;
  dataType: string;
  source: string;
  timestamp: string;
  environment: string;
  comment?: string | null;
  metadata?: Record<string, unknown> | null;
  /** With fields=subject: what the score is on. */
  subject?: { kind: "trace" | "observation" | "session" | "experiment"; id: string; traceId?: string };
  [key: string]: unknown;
}

/** One v2 filter condition (see the `filter` parameter in `<host>/api/docs`). */
export interface Condition {
  type: "datetime" | "string" | "number" | "stringOptions" | "arrayOptions" | "stringObject" | "numberObject" | "boolean" | "null";
  column: string;
  operator: string;
  value?: unknown;
  key?: string;
}

export type Query = Record<string, string | number | boolean | undefined>;

/** Every field group of an observation: identity, timing, input/output, metadata, model, usage, cost, trace context. */
export const ALL_FIELDS = "core,basic,time,io,metadata,model,usage,metrics,trace_context";

type Fetch = typeof fetch;

export class LangfuseReader {
  private readonly fetchImpl: Fetch;
  private readonly authorization: string;

  constructor(private readonly auth: LangfuseAuth, options: { fetch?: Fetch } = {}) {
    this.fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.authorization = `Basic ${btoa(`${auth.publicKey}:${auth.secretKey}`)}`;
  }

  /** GET one page; throws with the status and the start of the body on anything but 2xx. */
  async get<T>(path: string, query: Query = {}): Promise<T> {
    const url = new URL(`${this.auth.baseUrl}/api/public/${path}`);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
    const response = await this.fetchImpl(url, { headers: { authorization: this.authorization } });
    const text = await response.text();
    if (!response.ok) throw new Error(`GET ${url.pathname} ${response.status}: ${text.slice(0, 300)}`);
    return JSON.parse(text) as T;
  }

  /** Every page of a cursor-paged endpoint, one row at a time. */
  async *pages<T>(path: string, query: Query): AsyncGenerator<T> {
    let cursor: string | undefined;
    do {
      const page = await this.get<{ data: T[]; meta?: { cursor?: string | null } }>(path, { ...query, ...(cursor ? { cursor } : {}) });
      yield* page.data;
      cursor = page.meta?.cursor ?? undefined;
    } while (cursor);
  }

  /** Observations matching `query` (name, type, traceId, sessionId, userId, environment, fromStartTime, …) and `filter`. */
  observations(query: Query & { fields?: string }, filter?: Condition[]): AsyncGenerator<Observation> {
    return this.pages<Observation>("v2/observations", { limit: 100, ...query, ...(filter?.length ? { filter: JSON.stringify(filter) } : {}) });
  }

  /** Scores (v3): name, dataType, value (needs dataType), environment, traceId, sessionId, fromTimestamp, …; subject is always included. */
  scores(query: Query): AsyncGenerator<Score> {
    const fields = String(query.fields ?? "").split(",").filter(Boolean);
    return this.pages<Score>("v3/scores", { limit: 100, ...query, fields: [...new Set([...fields, "subject", "details"])].join(",") });
  }

  /** Every span of one trace with all fields, in start order; the root first. */
  async trace(traceId: string): Promise<Observation[]> {
    const all: Observation[] = [];
    for await (const observation of this.observations({ traceId, fields: ALL_FIELDS })) all.push(observation);
    return all.sort((a, b) => Number(!a.isRootObservation) - Number(!b.isRootObservation) || a.startTime.localeCompare(b.startTime));
  }
}

/** Our spans carry JSON in input/output; anything else is returned as it is. */
export function json(value: string | null | undefined): unknown {
  if (value == null) return value;
  try { return JSON.parse(value); } catch { return value; }
}
