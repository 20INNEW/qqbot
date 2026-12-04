/**
 * The protected group queue, request budget and no-progress watch, without the bot's runtime:
 * the group Durable Object imports this module (#885), so it must not read files or use Node-only APIs.
 * src/queue-fallback.ts re-exports these for the bot.
 */
import { ToolEffects } from './tool-effects.js';
import type { QueuePolicy } from './queue-policy.js';

export interface Clock {
  now(): number;
  set(fn: () => void, ms: number): unknown;
  clear(timer: unknown): void;
}
export const wallClock: Clock = { now: Date.now, set: (fn, ms) => setTimeout(fn, ms), clear: t => clearTimeout(t as ReturnType<typeof setTimeout>) };
export type Emit = (stage: string, data: Record<string, unknown>) => void;
export class RequestBudget {
  readonly controller = new AbortController();
  readonly acceptedAt: number;
  readonly deadline: number;
  private timer: unknown;
  sendStarted = false;
  toolStarted = false;
  readonly toolEffects = new ToolEffects();
  constructor(readonly policy: QueuePolicy, readonly clock = wallClock, readonly emit: Emit = () => {}) {
    this.acceptedAt = clock.now(); this.deadline = this.acceptedAt + policy.totalMs;
  }
  arm(onDeadline: () => void) {
    this.timer = this.clock.set(() => {
      this.controller.abort(new Error('request_deadline'));
      this.emit('request_deadline', { elapsedMs: this.clock.now() - this.acceptedAt, toolStarted: this.toolStarted, ...this.toolEffects.snapshot(), sendStarted: this.sendStarted });
      onDeadline();
    }, this.remaining());
  }
  remaining() { return Math.max(0, this.deadline - this.clock.now()); }
  current() { return !this.controller.signal.aborted && this.remaining() > 0; }
  close() { this.clock.clear(this.timer); }
}

interface Job { user: number | string; run: () => Promise<void>; expire: () => Promise<void>; timer?: unknown; waitUntil?: number }
/** Capacity is retained until actual work and cancellation cleanup settle. */
export class GroupQueue {
  private groups = new Map<string, { active: boolean; waiting: Job[] }>();
  private finishing = 0;
  constructor(readonly clock = wallClock, readonly changed: () => void = () => {}) {}
  get pending() { return this.finishing + [...this.groups.values()].reduce((n, g) => n + Number(g.active) + g.waiting.length, 0); }
  submit(key: string, user: number | string, policy: QueuePolicy, run: () => Promise<void>, expire: () => Promise<void>): 'running' | 'queued' | 'full' | 'user_waiting' {
    let g = this.groups.get(key);
    if (!g) { g = { active: false, waiting: [] }; this.groups.set(key, g); }
    if (g.active && g.waiting.filter(j => j.user === user).length >= policy.perUserWaiting) return 'user_waiting';
    if (g.active && g.waiting.length >= policy.maxWaiting) return 'full';
    const job: Job = { user, run, expire };
    if (!g.active) { this.start(key, g, job); return 'running'; }
    job.waitUntil = this.clock.now() + Math.min(policy.waitMs, policy.totalMs);
    g.waiting.push(job);
    this.changed();
    job.timer = this.clock.set(() => {
      const index = g!.waiting.indexOf(job); if (index < 0) return;
      g!.waiting.splice(index, 1); this.finishing++;
      void Promise.resolve().then(expire).catch(() => {}).finally(() => {
        this.finishing--;
        this.changed();
      });
    }, Math.min(policy.waitMs, policy.totalMs));
    return 'queued';
  }
  private start(key: string, g: { active: boolean; waiting: Job[] }, job: Job) {
    g.active = true; this.clock.clear(job.timer);
    this.changed();
    void Promise.resolve().then(() => job.waitUntil !== undefined && this.clock.now() >= job.waitUntil ? job.expire() : job.run()).catch(() => {}).finally(() => {
      const next = g.waiting.shift();
      if (next) this.start(key, g, next);
      else { g.active = false; this.groups.delete(key); }
      this.changed();
    });
  }
}

/**
 * One timer per LLM turn; protocol starts and heartbeats never extend it. A turn waits `firstMs` for its first
 * output (a reasoning model may think silently, #1146) and, after that output, `idleMs` between outputs.
 * A plain number is both.
 */
export interface ProgressLimits { firstMs: number; idleMs: number }
export class ProgressWatch {
  private timer: unknown;
  private started = 0;
  private seen = false;
  readonly limits: ProgressLimits;
  /** Time from the turn's start to its first effective output; the first turn's, unless a later turn is the first to output. */
  firstOutputMs?: number;
  constructor(readonly clock: Clock, limits: number | ProgressLimits, readonly timeout: () => void) {
    this.limits = typeof limits === 'number' ? { firstMs: limits, idleMs: limits } : limits;
  }
  start() { this.started = this.clock.now(); this.seen = false; this.arm(); }
  private arm() { this.clock.clear(this.timer); this.timer = this.clock.set(this.timeout, this.seen ? this.limits.idleMs : this.limits.firstMs); }
  event(event: any) {
    if (event.type === 'turn_start') this.start();
    if (event.type === 'message_end' && event.message?.role === 'assistant') this.stop();
    const e = event.assistantMessageEvent;
    if (event.type === 'message_update' && e && (['text_delta', 'thinking_delta', 'toolcall_delta'].includes(e.type) && typeof e.delta === 'string' && e.delta.length > 0 || e.type === 'toolcall_end' && e.toolCall?.name)) {
      this.firstOutputMs ??= this.clock.now() - this.started; this.seen = true; this.arm();
    }
  }
  stop() { this.clock.clear(this.timer); }
}
