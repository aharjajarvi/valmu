// Running a check under several process time zones (spec § 12.5 "Dates and money": the server
// time zone set to UTC, Helsinki and Los Angeles gives identical results; task T-006 trap T1).
//
// Node.js applies an assignment to `process.env.TZ` at once. `withProcessTimeZone` verifies that
// the switch took effect (the local offset of a fixed instant must be the zone's), so a test can
// never pass because the machine happens to be in the right zone.

/** The process time zones of spec § 12.5, with their offset in minutes on 2026-01-15 (winter). */
export const PROCESS_TIME_ZONES = [
  { zone: 'UTC', winterOffset: 0 },
  { zone: 'Europe/Helsinki', winterOffset: 120 },
  { zone: 'America/Los_Angeles', winterOffset: -480 },
] as const;

const PROBE = new Date('2026-01-15T12:00:00.000Z');

/** Runs `fn` with the process time zone set to `zone`, then restores the previous setting. */
export function withProcessTimeZone<T>(zone: string, fn: () => T): T {
  const previous = process.env['TZ'];
  process.env['TZ'] = zone;
  try {
    const expected = PROCESS_TIME_ZONES.find((z) => z.zone === zone)?.winterOffset;
    // getTimezoneOffset() is UTC minus local, so its sign is the opposite of the zone offset.
    const actual = -PROBE.getTimezoneOffset();
    if (expected !== undefined && actual !== expected) {
      throw new Error(`process time zone ${zone} did not take effect: local offset ${actual} min, expected ${expected}`);
    }
    return fn();
  } finally {
    if (previous === undefined) delete process.env['TZ'];
    else process.env['TZ'] = previous;
  }
}

/** The result of `fn` under each process time zone of `PROCESS_TIME_ZONES`, by zone. */
export function underEveryProcessTimeZone<T>(fn: () => T): Record<string, T> {
  const out: Record<string, T> = {};
  for (const { zone } of PROCESS_TIME_ZONES) out[zone] = withProcessTimeZone(zone, fn);
  return out;
}
