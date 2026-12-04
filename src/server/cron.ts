import type { InFlightTracker } from './http-adapter.js';

const DOW_NAMES: Record<string, number> = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
};

function parseField(field: string, min: number, max: number, isDow = false): Set<number> {
  const out = new Set<number>();
  const norm = (token: string): number => {
    const upper = token.trim().toUpperCase();
    if (isDow && Object.hasOwn(DOW_NAMES, upper)) return DOW_NAMES[upper]!;
    const n = Number(upper);
    if (!Number.isInteger(n)) throw new Error(`invalid cron token: ${token}`);
    if (isDow && n === 7) return 0;
    if (n < min || n > max) throw new Error(`cron value out of range [${min}, ${max}]: ${token}`);
    return n;
  };
  for (const part of field.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) throw new Error(`empty cron segment in ${field}`);
    const [rangePart, stepPart] = trimmed.split('/');
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step <= 0) throw new Error(`invalid cron step: ${trimmed}`);
    if (rangePart === '*') {
      for (let v = min; v <= max; v += step) out.add(v);
      continue;
    }
    if (rangePart.includes('-')) {
      const [startStr, endStr] = rangePart.split('-');
      const start = norm(startStr!);
      const end = norm(endStr!);
      if (start > end) throw new Error(`invalid cron range: ${trimmed}`);
      for (let v = start; v <= end; v += step) out.add(v);
      continue;
    }
    const val = norm(rangePart!);
    if (stepPart === undefined) {
      out.add(val);
    } else {
      for (let v = val; v <= max; v += step) out.add(v);
    }
  }
  return out;
}

/**
 * Evaluates a standard 5-field UTC cron expression (supporting `*`, step, range, list, and `SUN..SAT` names).
 */
export function matchesCron(expr: string, date: Date): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`expected 5-field cron expression, got: ${expr}`);
  const mins = parseField(parts[0]!, 0, 59);
  const hrs = parseField(parts[1]!, 0, 23);
  const domRaw = parts[2]!.trim();
  const mons = parseField(parts[3]!, 1, 12);
  const dowRaw = parts[4]!.trim();
  const doms = parseField(domRaw, 1, 31);
  const dows = parseField(dowRaw, 0, 6, true);

  if (!mins.has(date.getUTCMinutes()) || !hrs.has(date.getUTCHours()) || !mons.has(date.getUTCMonth() + 1)) {
    return false;
  }
  const domWild = domRaw === '*';
  const dowWild = dowRaw === '*';
  const domMatch = doms.has(date.getUTCDate());
  const dowMatch = dows.has(date.getUTCDay());
  if (!domWild && !dowWild) return domMatch || dowMatch;
  return domMatch && dowMatch;
}

export interface CronJob {
  id: string;
  expr: string;
  run: (scheduledTime: number) => Promise<void> | void;
}

/**
 * In-process UTC minute-aligned scheduler preventing overlapping runs of the same job id.
 */
export class CronScheduler {
  private readonly jobs: CronJob[] = [];
  private readonly running = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private lastTickMinute = -1;

  constructor(
    private readonly options: {
      tracker?: InFlightTracker;
      now?: () => number;
      log?: (event: string, data: Record<string, unknown>) => void;
    } = {},
  ) {}

  add(job: CronJob): void {
    // Validate cron syntax eagerly at registration time.
    matchesCron(job.expr, new Date(0));
    this.jobs.push(job);
  }

  start(): void {
    if (this.timer || this.stopped) return;
    this.scheduleNext();
  }

  private scheduleNext(): void {
    if (this.stopped) return;
    const nowMs = (this.options.now ?? Date.now)();
    const nextMinuteMs = (Math.floor(nowMs / 60_000) + 1) * 60_000;
    const delay = Math.max(50, nextMinuteMs - nowMs + 25);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.stopped) return;
      this.tick(nextMinuteMs);
      this.scheduleNext();
    }, delay);
    this.timer.unref?.();
  }

  tick(atMs: number = (this.options.now ?? Date.now)()): void {
    const minuteSlot = Math.floor(atMs / 60_000);
    if (minuteSlot === this.lastTickMinute) return;
    this.lastTickMinute = minuteSlot;
    const scheduledTime = minuteSlot * 60_000;
    const date = new Date(scheduledTime);

    for (const job of this.jobs) {
      if (!matchesCron(job.expr, date)) continue;
      if (this.running.has(job.id)) {
        this.options.log?.('cron_skipped_overlap', { id: job.id, expr: job.expr });
        continue;
      }
      this.running.add(job.id);
      const promise = Promise.resolve()
        .then(() => job.run(scheduledTime))
        .catch(error => {
          this.options.log?.('cron_job_failed', {
            id: job.id,
            expr: job.expr,
            error: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200),
          });
        })
        .finally(() => {
          this.running.delete(job.id);
        });
      this.options.tracker?.waitUntil(promise);
    }
  }

  close(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}
