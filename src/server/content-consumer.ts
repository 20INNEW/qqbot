import crypto from 'node:crypto';
import type { SqlDb } from '../db/sql.js';
import type { QueueMessageLike } from '../group-agent/content-queue.js';
import type { InFlightTracker } from './http-adapter.js';

const NAMESPACE = 'content_queue';
const MAX_RETRIES = 20;

interface QueueItem {
  id: string;
  body: string;
  attempts: number;
  dueAt: number;
  createdAt: number;
}

/**
 * Durable single-concurrency in-process queue replacing Cloudflare Queues (`CONTENT_EVENTS`),
 * storing pending deliveries in existing `kv_state` (namespace `content_queue`, 0 new tables).
 */
export class ContentQueueBridge {
  private chain: Promise<void> = Promise.resolve();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private stopped = false;

  constructor(
    private readonly sql: SqlDb,
    private readonly consumer: (messages: readonly QueueMessageLike[]) => Promise<void>,
    private readonly options: {
      tracker?: InFlightTracker;
      now?: () => number;
      log?: (event: string, data: Record<string, unknown>) => void;
    } = {},
  ) {}

  async send(body: string, _opts?: unknown): Promise<void> {
    if (typeof body !== 'string') throw new TypeError('content queue body must be string');
    const now = (this.options.now ?? Date.now)();
    const id = `${now}-${crypto.randomUUID().slice(0, 12)}`;
    const item: QueueItem = { id, body, attempts: 0, dueAt: now, createdAt: now };
    await this.sql.prepare(
      'INSERT INTO kv_state (namespace, key, value, updated_at) VALUES (?, ?, ?, ?)',
    ).bind(NAMESPACE, id, JSON.stringify(item), new Date(now).toISOString()).run();
    this.scheduleDrain(0);
  }

  async resumePending(): Promise<number> {
    const rows = await this.sql.prepare('SELECT key, value FROM kv_state WHERE namespace = ? ORDER BY key').bind(NAMESPACE).all<{ key: string; value: string }>();
    const now = (this.options.now ?? Date.now)();
    let minDelay = Infinity;
    for (const row of rows) {
      try {
        const item = JSON.parse(row.value) as QueueItem;
        minDelay = Math.min(minDelay, Math.max(0, item.dueAt - now));
      } catch {}
    }
    if (rows.length > 0 && Number.isFinite(minDelay)) {
      this.scheduleDrain(minDelay);
    }
    return rows.length;
  }

  /** Triggers one immediate drain pass (serialised with any in-flight pass). */
  drainNow(): Promise<void> {
    const run = this.chain.then(() => this.drainOnce());
    this.chain = run.catch(() => {});
    this.options.tracker?.waitUntil(run);
    return run;
  }

  private scheduleDrain(delayMs: number): void {
    if (this.stopped) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.stopped) void this.drainNow();
    }, Math.max(0, delayMs));
    timer.unref?.();
    this.timers.add(timer);
  }

  private async drainOnce(): Promise<void> {
    if (this.stopped) return;
    const rows = await this.sql.prepare('SELECT key, value FROM kv_state WHERE namespace = ? ORDER BY key').bind(NAMESPACE).all<{ key: string; value: string }>();
    const now = (this.options.now ?? Date.now)();
    let nextWaitMs = Infinity;

    for (const row of rows) {
      if (this.stopped) break;
      let item: QueueItem;
      try {
        item = JSON.parse(row.value) as QueueItem;
      } catch {
        await this.sql.prepare('DELETE FROM kv_state WHERE namespace = ? AND key = ?').bind(NAMESPACE, row.key).run();
        continue;
      }
      if (item.dueAt > now) {
        nextWaitMs = Math.min(nextWaitMs, item.dueAt - now);
        continue;
      }

      let acked = false;
      let retryDelaySec: number | undefined;
      const msg: QueueMessageLike = {
        body: item.body,
        ack() { acked = true; },
        retry(opts) { retryDelaySec = Math.max(1, Number(opts?.delaySeconds) || 15); },
      };
      try {
        await this.consumer([msg]);
      } catch (error) {
        this.options.log?.('content_queue_consumer_error', {
          id: item.id,
          error: error instanceof Error ? error.message.slice(0, 120) : 'unknown',
        });
        retryDelaySec = 15;
      }

      if (acked || retryDelaySec === undefined) {
        await this.sql.prepare('DELETE FROM kv_state WHERE namespace = ? AND key = ?').bind(NAMESPACE, row.key).run();
      } else {
        const nextAttempts = item.attempts + 1;
        if (nextAttempts > MAX_RETRIES) {
          this.options.log?.('content_queue_dead_letter', { id: item.id, attempts: nextAttempts });
          await this.sql.prepare('DELETE FROM kv_state WHERE namespace = ? AND key = ?').bind(NAMESPACE, row.key).run();
        } else {
          const updated: QueueItem = { ...item, attempts: nextAttempts, dueAt: (this.options.now ?? Date.now)() + retryDelaySec * 1000 };
          await this.sql.prepare('UPDATE kv_state SET value = ?, updated_at = ? WHERE namespace = ? AND key = ?')
            .bind(JSON.stringify(updated), new Date((this.options.now ?? Date.now)()).toISOString(), NAMESPACE, row.key).run();
          nextWaitMs = Math.min(nextWaitMs, retryDelaySec * 1000);
        }
      }
    }

    if (Number.isFinite(nextWaitMs) && !this.stopped) {
      this.scheduleDrain(nextWaitMs);
    }
  }

  close(): void {
    this.stopped = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}
