// The nightly jobs (task T-029, spec § 3 "Backups: nightly `VACUUM INTO` copy plus a Markdown/JSON
// export"). The scheduler reads time only from the injected clock: `tick()` decides from `clock.now()`
// which jobs are due and runs them one after another. The server calls `tick()` from a timer; tests
// call it directly with a clock they set, so no test waits for wall-clock time (spec § 12.8).
import { addDays, calendarDateIn, zonedTimeToUtc } from '@valmu/schema';
import type { Clock } from '../clock.ts';

/** The local time of the nightly run, in the time zone of each workspace. */
export const NIGHTLY_TIME = '02:00';
/** A failed run is tried again at the next tick after this long, not at every tick. */
export const RETRY_AFTER_MS = 60 * 60 * 1000;

/** The newest nightly slot at or before `now`: today's 02:00 in `timeZone`, or yesterday's. */
export function lastNightlySlot(now: Date, timeZone: string, time = NIGHTLY_TIME): Date {
  const today = calendarDateIn(now, timeZone);
  const slot = zonedTimeToUtc(today, time, timeZone);
  return slot.getTime() <= now.getTime() ? slot : zonedTimeToUtc(addDays(today, -1), time, timeZone);
}

export interface ScheduledJob {
  /** A stable key, for example `backup:instance` or `export:<workspace id>`. */
  key: string;
  timeZone: string;
  /** When the job last succeeded, or null. */
  lastSuccess(): Date | null;
  run(): Promise<unknown>;
}

/**
 * True when the job is due: it has not succeeded since the newest nightly slot, and it did not fail
 * within the last hour (a missing or full target is not retried at every tick).
 */
export function isDue(now: Date, job: Pick<ScheduledJob, 'timeZone' | 'lastSuccess'>, lastAttempt: Date | null): boolean {
  const slot = lastNightlySlot(now, job.timeZone);
  const success = job.lastSuccess();
  if (success && success.getTime() >= slot.getTime()) return false;
  if (lastAttempt && now.getTime() - lastAttempt.getTime() < RETRY_AFTER_MS) return false;
  return true;
}

export interface Scheduler {
  /** Runs every due job once, one after another; resolves with the keys of the jobs it ran. */
  tick(): Promise<string[]>;
  /** Starts the timer (production). Every timer is `unref`ed, so it never keeps the process alive. */
  start(intervalMs: number, firstDelayMs: number): void;
  stop(): void;
}

export function createScheduler(clock: Clock, jobs: () => ScheduledJob[], onError: (key: string, err: unknown) => void): Scheduler {
  const attempts = new Map<string, Date>();
  let running: Promise<string[]> | null = null;
  const timers: NodeJS.Timeout[] = [];
  const tick = (): Promise<string[]> => {
    // One tick at a time: a slow backup is never started twice.
    if (running) return running;
    running = (async () => {
      const ran: string[] = [];
      for (const job of jobs()) {
        const now = clock.now();
        if (!isDue(now, job, attempts.get(job.key) ?? null)) continue;
        attempts.set(job.key, now);
        ran.push(job.key);
        try {
          await job.run();
        } catch (err) {
          onError(job.key, err);
        }
      }
      return ran;
    })().finally(() => {
      running = null;
    });
    return running;
  };
  return {
    tick,
    start(intervalMs, firstDelayMs) {
      const first = setTimeout(() => void tick(), firstDelayMs);
      const every = setInterval(() => void tick(), intervalMs);
      first.unref();
      every.unref();
      timers.push(first, every);
    },
    stop() {
      for (const t of timers) clearTimeout(t);
      timers.length = 0;
    },
  };
}
