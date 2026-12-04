import crypto from 'node:crypto';
import type { SqlDb } from '../db/sql.js';
import type { InFlightTracker } from './http-adapter.js';

const NAMESPACE = 'report_workflow';

interface StepRetryConfig {
  limit?: number;
  delay?: string | number;
  backoff?: string;
}

interface StepOptions {
  retries?: StepRetryConfig;
  timeout?: string | number;
}

export interface WorkflowStepContext {
  do<T>(name: string, fn: () => Promise<T>): Promise<T>;
  do<T>(name: string, options: StepOptions, fn: () => Promise<T>): Promise<T>;
  sleep(name: string, duration: string | number): Promise<void>;
  sleepUntil(name: string, timestamp: Date | number): Promise<void>;
}

interface StoredRun {
  id: string;
  params: unknown;
  status: 'running' | 'complete' | 'errored';
  output?: unknown;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

function kvKey(prefix: string, id: string, name?: string): string {
  const raw = name === undefined ? `${prefix}:${id}` : `${prefix}:${id}:${name}`;
  if (raw.length <= 128) return raw;
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
  return `${prefix}:${id.slice(0, 48)}:${hash}`;
}

export function parseDurationMs(value: string | number | undefined): number {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.max(0, value) : 0;
  if (typeof value !== 'string') return 0;
  const match = /^\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|seconds?|m|min|minutes?|h|hr|hours?|d|days?)\s*$/i.exec(value);
  if (!match) return 0;
  const n = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  if (unit.startsWith('ms')) return n;
  if (unit.startsWith('s')) return n * 1_000;
  if (unit.startsWith('m')) return n * 60_000;
  if (unit.startsWith('h')) return n * 3_600_000;
  if (unit.startsWith('d')) return n * 86_400_000;
  return 0;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(new Error('workflow_aborted'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('workflow_aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export type WorkflowExecuteFn<P = unknown, R = unknown> = (params: P, step: WorkflowStepContext) => Promise<R>;

/**
 * Durable in-process replacement for Cloudflare Workflows (`REPORT_WORKFLOW`), persisting step state in
 * existing `kv_state` (namespace `report_workflow`, 0 new D1 tables).
 */
export class SqliteWorkflowRunner<P = unknown, R = unknown> {
  private readonly controller = new AbortController();
  private readonly active = new Map<string, Promise<void>>();

  constructor(
    private readonly sql: SqlDb,
    private readonly execute: WorkflowExecuteFn<P, R>,
    private readonly options: {
      tracker?: InFlightTracker;
      now?: () => number;
      sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
      log?: (event: string, data: Record<string, unknown>) => void;
    } = {},
  ) {}

  private nowIso(): string {
    return new Date((this.options.now ?? Date.now)()).toISOString();
  }

  private async getKv<T>(key: string): Promise<T | undefined> {
    const row = await this.sql.prepare('SELECT value FROM kv_state WHERE namespace = ? AND key = ?').bind(NAMESPACE, key).first<{ value: string }>();
    if (!row) return undefined;
    try { return JSON.parse(row.value) as T; } catch { return undefined; }
  }

  private async setKv(key: string, value: unknown): Promise<void> {
    await this.sql.prepare(
      'INSERT INTO kv_state (namespace, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    ).bind(NAMESPACE, key, JSON.stringify(value), this.nowIso()).run();
  }

  async create({ id, params }: { id: string; params: P }): Promise<{ id: string }> {
    const key = kvKey('run', id);
    const now = this.nowIso();
    const initial: StoredRun = { id, params, status: 'running', createdAt: now, updatedAt: now };
    const { changes } = await this.sql.prepare(
      'INSERT OR IGNORE INTO kv_state (namespace, key, value, updated_at) VALUES (?, ?, ?, ?)',
    ).bind(NAMESPACE, key, JSON.stringify(initial), now).run();
    if (changes !== 1) {
      throw Object.assign(new Error(`workflow instance ${id} already exists`), { code: 'instance_already_exists' });
    }
    this.launch(id, params);
    return { id };
  }

  async get(id: string): Promise<{ status: string; output?: unknown; error?: string } | null> {
    const run = await this.getKv<StoredRun>(kvKey('run', id));
    if (!run) return null;
    return { status: run.status, ...(run.output !== undefined ? { output: run.output } : {}), ...(run.error ? { error: run.error } : {}) };
  }

  async resumePending(): Promise<string[]> {
    const rows = await this.sql.prepare("SELECT key, value FROM kv_state WHERE namespace = ? AND key LIKE 'run:%'").bind(NAMESPACE).all<{ key: string; value: string }>();
    const resumed: string[] = [];
    for (const row of rows) {
      let parsed: StoredRun;
      try { parsed = JSON.parse(row.value) as StoredRun; } catch { continue; }
      if (parsed.status === 'running' && !this.active.has(parsed.id)) {
        this.launch(parsed.id, parsed.params as P);
        resumed.push(parsed.id);
      }
    }
    return resumed;
  }

  /** Waits for a specific running instance to settle (helpful in tests). */
  async waitFor(id: string): Promise<void> {
    await this.active.get(id);
  }

  private launch(id: string, params: P): void {
    const task = this.runInstance(id, params)
      .catch(error => {
        this.options.log?.('workflow_instance_failed', {
          id,
          error: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200),
        });
      })
      .finally(() => {
        this.active.delete(id);
      });
    this.active.set(id, task);
    this.options.tracker?.waitUntil(task);
  }

  private async runInstance(id: string, params: P): Promise<void> {
    const sleepFn = this.options.sleep ?? sleepAbortable;
    const step: WorkflowStepContext = {
      do: async <T>(name: string, optsOrFn: StepOptions | (() => Promise<T>), maybeFn?: () => Promise<T>): Promise<T> => {
        const opts: StepOptions = typeof optsOrFn === 'function' ? {} : optsOrFn;
        const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn!;
        const cacheKey = kvKey('step', id, name);
        const cached = await this.getKv<{ done: true; value: T }>(cacheKey);
        if (cached?.done) return cached.value;

        const maxRetries = Math.max(0, opts.retries?.limit ?? 0);
        const baseDelay = parseDurationMs(opts.retries?.delay);
        const backoff = opts.retries?.backoff ?? 'constant';
        let lastError: unknown;
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          if (this.controller.signal.aborted) throw new Error('workflow_aborted');
          if (attempt > 0 && baseDelay > 0) {
            const mult = backoff === 'exponential' ? 2 ** (attempt - 1) : backoff === 'linear' ? attempt : 1;
            await sleepFn(baseDelay * mult, this.controller.signal);
          }
          try {
            const value = await fn();
            await this.setKv(cacheKey, { done: true, value });
            return value;
          } catch (error) {
            lastError = error;
            if (attempt >= maxRetries) break;
          }
        }
        throw lastError;
      },
      sleep: async (name: string, duration: string | number): Promise<void> => {
        const ms = parseDurationMs(duration);
        const targetMs = (this.options.now ?? Date.now)() + ms;
        await step.sleepUntil(name, targetMs);
      },
      sleepUntil: async (name: string, timestamp: Date | number): Promise<void> => {
        const wakeKey = kvKey('wake', id, name);
        const existing = await this.getKv<{ wakeAt: number; done?: boolean }>(wakeKey);
        if (existing?.done) return;
        const target = typeof timestamp === 'number' ? timestamp : timestamp.getTime();
        const wakeAt = existing?.wakeAt ?? target;
        if (!existing) await this.setKv(wakeKey, { wakeAt, done: false });
        const remaining = wakeAt - (this.options.now ?? Date.now)();
        if (remaining > 0) await sleepFn(remaining, this.controller.signal);
        await this.setKv(wakeKey, { wakeAt, done: true });
      },
    };

    const runKey = kvKey('run', id);
    try {
      const output = await this.execute(params, step);
      const prev = await this.getKv<StoredRun>(runKey);
      await this.setKv(runKey, {
        id,
        params,
        status: 'complete',
        output,
        createdAt: prev?.createdAt ?? this.nowIso(),
        updatedAt: this.nowIso(),
      } satisfies StoredRun);
    } catch (error) {
      if (this.controller.signal.aborted) return;
      const prev = await this.getKv<StoredRun>(runKey);
      await this.setKv(runKey, {
        id,
        params,
        status: 'errored',
        error: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
        createdAt: prev?.createdAt ?? this.nowIso(),
        updatedAt: this.nowIso(),
      } satisfies StoredRun);
      throw error;
    }
  }

  close(): void {
    this.controller.abort();
  }
}
