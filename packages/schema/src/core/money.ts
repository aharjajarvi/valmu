// Money (spec § 3.3 "Money and hours"): amounts are integer cents, never floating point.
// Rates and amounts exclude VAT. A row amount is quantity × unit price / divisor, rounded half up
// to the cent per row; a batch total is the sum of its rounded rows.
import { z } from 'zod';

/** An amount in integer cents (euro cents for `EUR`). */
export const Cents = z.number().int().refine(Number.isSafeInteger, 'amount too large');
export type Cents = number;

const AMOUNT_PATTERN = /^(-)?(\d{1,3}(?:[   ]\d{3})+|\d+)(?:[.,](\d{1,2}))?$/;

/**
 * Parses an amount typed by a person into cents, or null. Accepts a decimal comma or point with
 * at most two decimals (`12,5`, `12.50`), an optional leading minus, and spaces (also no-break
 * spaces) as thousands separators in groups of three, as Finnish display writes them (`1 234,50`).
 * Anything else is rejected rather than guessed: `1.234,50`, `1,234`, `12,345`, `€12`, `1e3`.
 */
export function parseAmount(text: string): Cents | null {
  const m = AMOUNT_PATTERN.exec(text.trim());
  if (!m) return null;
  const whole = Number((m[2] ?? '').replace(/[   ]/g, ''));
  const fraction = Number((m[3] ?? '').padEnd(2, '0'));
  const cents = whole * 100 + fraction;
  if (!Number.isSafeInteger(cents)) return null;
  return m[1] && cents !== 0 ? -cents : cents;
}

function assertInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${name} must be a safe integer, got ${value}`);
}

/**
 * `quantity × unitCents / divisor`, rounded half up to the cent: a half cent rounds away from
 * zero (0.5 → 1, −0.5 → −1). Integer arithmetic only.
 */
export function prorateCents(quantity: number, unitCents: Cents, divisor: number): Cents {
  assertInteger('quantity', quantity);
  assertInteger('unitCents', unitCents);
  assertInteger('divisor', divisor);
  if (divisor <= 0) throw new RangeError(`divisor must be positive, got ${divisor}`);
  const product = quantity * unitCents;
  assertInteger('quantity × unitCents', product);
  const magnitude = Math.floor((2 * Math.abs(product) + divisor) / (2 * divisor));
  return product < 0 ? -magnitude : magnitude;
}

/** Row amount for hours: minutes × rate per hour / 60, rounded half up per row (spec § 3.3). */
export function hoursAmountCents(minutes: number, centsPerHour: Cents): Cents {
  return prorateCents(minutes, centsPerHour, 60);
}

/** A batch total: the sum of its already rounded rows, so the specification always adds up. */
export function sumCents(amounts: readonly Cents[]): Cents {
  let total = 0;
  for (const a of amounts) {
    assertInteger('amount', a);
    total += a;
  }
  assertInteger('total', total);
  return total;
}
