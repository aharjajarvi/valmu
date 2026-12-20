// Manual order keys (task T-010; spec UC25, UC30 "reordered"). A rank is a short text that sorts
// like a number between 0 and 1: `rankBetween(a, b)` gives a key strictly between `a` and `b`, so
// moving one item writes one row and never renumbers its siblings. Keys sort the same as plain
// text in JavaScript and with SQLite's BINARY collation (digits before lower-case letters).

const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;

/** A rank: 1–128 characters of `0-9a-z`, not ending in `0` (so that a key below it always exists). */
export const RANK_PATTERN = /^[0-9a-z]{0,127}[1-9a-z]$/;
export const RANK_MAX_LENGTH = 128;

export function isRank(value: unknown): value is string {
  return typeof value === 'string' && RANK_PATTERN.test(value);
}

function digit(i: number): string {
  const d = DIGITS[i];
  if (d === undefined) throw new RangeError(`rank digit ${i} out of range`);
  return d;
}

/** A key strictly between `a` and `b`; `a` may be empty (the lowest bound), `b` null (no upper bound). */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    // The common prefix, where a missing digit of `a` counts as 0.
    let n = 0;
    while (n < b.length && (a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = a === '' ? 0 : DIGITS.indexOf(a.charAt(0));
  // Without an upper bound, step by one digit: appending at the end (the common case) then adds a
  // character only every 35 keys or so, instead of every 5 when halving.
  if (b === null && a !== '' && da < BASE - 1) return digit(da + 1);
  const db = b === null ? BASE : DIGITS.indexOf(b.charAt(0));
  if (db - da > 1) return digit(Math.round((da + db) / 2));
  // Adjacent first digits: use b's first digit when b is longer, else go one digit deeper after a.
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return digit(da) + midpoint(a.slice(1), null);
}

/**
 * A rank between `before` and `after`. `null` means "no neighbour on that side": `rankBetween(null,
 * null)` is the first key, `rankBetween(last, null)` comes after the last one. Throws when `before`
 * is not below `after` or when a key is not a rank.
 */
export function rankBetween(before: string | null, after: string | null): string {
  if (before !== null && !isRank(before)) throw new RangeError(`not a rank: ${before}`);
  if (after !== null && !isRank(after)) throw new RangeError(`not a rank: ${after}`);
  if (before !== null && after !== null && before >= after) throw new RangeError(`rank ${before} is not below ${after}`);
  const key = midpoint(before ?? '', after);
  if (!isRank(key)) throw new RangeError(`no rank fits between ${before} and ${after}`);
  return key;
}

// --- rewriting the ranks of a list (task T-011 O7) ------------------------------------------------
// Placing an item between the same two neighbours again and again makes the keys longer: about one
// character for every 5 such moves, and one for every 18 to 35 appends at the end (D-030). When no
// key fits within the length limit, the list gets new, short, evenly spread ranks; that writes every
// row of the list once and is rare. Used by the tasks of T-011, and usable for the folders, items and
// pins of T-010.

/** `n` ranks in increasing order, evenly spread and as short as the count allows (1 character up to 17 rows, 2 up to 647). */
export function evenRanks(n: number): string[] {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`evenRanks: ${n} is not a count`);
  let width = 1;
  // At least two steps between neighbours, so every rewritten key has room on both sides.
  while (BASE ** width < 2 * (n + 1)) width++;
  const span = BASE ** width;
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const value = Math.floor(((i + 1) * span) / (n + 1));
    // Trailing zeros carry no value in a fraction; a rank never ends in `0` (RANK_PATTERN).
    out.push(value.toString(BASE).padStart(width, '0').replace(/0+$/, ''));
  }
  return out;
}

export interface RankPlacement {
  /** The rank of the placed item. */
  rank: string;
  /**
   * Null when only the placed item is written. Otherwise the list is rewritten: a new rank for each
   * sibling, in the order given (the placed item left out).
   */
  rewrite: string[] | null;
}

/**
 * The rank for an item placed at `index` (0 = first) among `siblings`: their ranks in list order,
 * the placed item itself left out. One key between the two neighbours when one fits within
 * `maxLength` (default `RANK_MAX_LENGTH`); otherwise, or when a neighbour has no usable rank or the
 * neighbours are out of order, every rank of the list is rewritten (`rewrite`).
 */
export function placeRank(siblings: readonly (string | null)[], index: number, options: { maxLength?: number } = {}): RankPlacement {
  if (!Number.isInteger(index) || index < 0 || index > siblings.length) {
    throw new RangeError(`placeRank: index ${index} outside 0-${siblings.length}`);
  }
  const maxLength = Math.min(options.maxLength ?? RANK_MAX_LENGTH, RANK_MAX_LENGTH);
  const before = index > 0 ? (siblings[index - 1] ?? null) : null;
  const after = index < siblings.length ? (siblings[index] ?? null) : null;
  const usable = (r: string | null, present: boolean) => !present || isRank(r);
  if (usable(before, index > 0) && usable(after, index < siblings.length)) {
    try {
      const rank = rankBetween(before, after);
      if (rank.length <= maxLength) return { rank, rewrite: null };
    } catch {
      // No key fits, or the neighbours are out of order: the list is rewritten below.
    }
  }
  const ranks = evenRanks(siblings.length + 1);
  const rank = ranks[index];
  if (rank === undefined) throw new RangeError('placeRank: no rank for the index');
  return { rank, rewrite: ranks.filter((_, i) => i !== index) };
}
