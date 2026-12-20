/** The server's source of time. Tests and trial runs inject a fixed clock (spec § 12.8). */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export function fixedClock(iso: string): Clock {
  const time = Date.parse(iso);
  return { now: () => new Date(time) };
}

/** A fixed clock that a test can move (T-022: `POST /api/test/clock`, only with `VALMU_TEST_ROUTES=1`). */
export interface SettableClock extends Clock {
  set(iso: string): void;
}

export function settableClock(iso: string): SettableClock {
  let time = Date.parse(iso);
  return {
    now: () => new Date(time),
    set(next) {
      const t = Date.parse(next);
      if (Number.isNaN(t)) throw new RangeError(`not a time: ${next}`);
      time = t;
    },
  };
}

export function isSettableClock(clock: Clock): clock is SettableClock {
  return typeof (clock as Partial<SettableClock>).set === 'function';
}

const writeClocks = new WeakMap<Clock, Clock>();

/**
 * T-054: the clock of a write. Its first reading is held until the running code yields (the next
 * microtask), so every time that one write stores — `created_at`, `updated_at`, the audit row,
 * `waiting_since`, `done_at`, `archived_at` — comes from one reading of `clock`, also when a rule
 * reads the time before the write path does. A write runs synchronously (better-sqlite3), and the
 * next request's code runs only after a yield, so it gets a reading of its own. One wrapper per
 * clock: every `WriteContext` built on the same clock shares the held reading.
 */
export function writeClock(clock: Clock): Clock {
  const known = writeClocks.get(clock);
  if (known) return known;
  let held: number | undefined;
  const wrapped: Clock = {
    now() {
      if (held === undefined) {
        held = clock.now().getTime();
        queueMicrotask(() => {
          held = undefined;
        });
      }
      return new Date(held);
    },
  };
  writeClocks.set(clock, wrapped);
  return wrapped;
}
