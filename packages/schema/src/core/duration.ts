// Durations (spec § 3.3 "Money and hours"): stored as integer minutes, never floating point.
import { z } from 'zod';

/** A duration in integer minutes, zero or more. */
export const Minutes = z.number().int().nonnegative().refine(Number.isSafeInteger, 'duration too large');
export type Minutes = number;

const DECIMAL_HOURS = /^(\d+)(?:[.,](\d{1,4}))?\s*h$/;
const HOURS_MINUTES = /^(\d+)\s*h\s*(\d{1,2})\s*(?:m|min)?$/;
const CLOCK = /^(\d+):([0-5]\d)$/;
const MINUTES = /^(\d+)\s*(?:m|min)$/;

/**
 * Parses a duration typed by a person into minutes, or null. The accepted forms, case-insensitive,
 * with optional spaces between number and unit:
 *
 * | Form | Example | Minutes |
 * |---|---|---|
 * | Decimal hours, comma or point, up to 4 decimals | `2,5h`, `2.5 h`, `1h` | 150, 150, 60 |
 * | Hours and minutes (minutes below 60) | `2h30`, `2h 30min`, `2h30m` | 150 |
 * | Clock form `H:MM` | `2:30`, `0:45` | 150, 45 |
 * | Minutes | `90min`, `90 m` | 90 |
 *
 * Decimal hours that are not a whole number of minutes round half up (`0,01h` → 1). A bare number
 * (`2`, `2,5`) is rejected: it could mean hours or minutes.
 */
export function parseDuration(text: string): Minutes | null {
  const s = text.trim().toLowerCase();
  const minutes = decimalHours(s) ?? hoursAndMinutes(s) ?? clockForm(s) ?? minutesOnly(s);
  return minutes !== null && Number.isSafeInteger(minutes) ? minutes : null;
}

function decimalHours(s: string): number | null {
  const m = DECIMAL_HOURS.exec(s);
  if (!m) return null;
  const digits = m[2] ?? '';
  const scale = 10 ** digits.length;
  const fraction = digits === '' ? 0 : Number(digits);
  // fraction × 60 / scale rounded half up, in integers
  return Number(m[1]) * 60 + Math.floor((2 * fraction * 60 + scale) / (2 * scale));
}

function hoursAndMinutes(s: string): number | null {
  const m = HOURS_MINUTES.exec(s);
  if (!m || Number(m[2]) >= 60) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function clockForm(s: string): number | null {
  const m = CLOCK.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function minutesOnly(s: string): number | null {
  const m = MINUTES.exec(s);
  return m ? Number(m[1]) : null;
}
