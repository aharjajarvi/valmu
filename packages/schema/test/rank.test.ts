// Manual order keys (task T-010; spec UC25, UC30 "reordered", § 12.5 "many reorders in one spot
// still give a stable order").
import { describe, expect, it } from 'vitest';
import { evenRanks, isRank, placeRank, RANK_MAX_LENGTH, rankBetween } from '../src/index.ts';

describe('rankBetween', () => {
  it('gives a key strictly between its neighbours, and first and last keys without one', () => {
    const first = rankBetween(null, null);
    expect(isRank(first)).toBe(true);
    const after = rankBetween(first, null);
    const before = rankBetween(null, first);
    expect(before < first && first < after).toBe(true);
    const middle = rankBetween(first, after);
    expect(first < middle && middle < after).toBe(true);
    expect(rankBetween('1', '2')).toBe('1i');
    expect(rankBetween(null, '01')).toBe('00i');
    for (const [a, b] of [
      ['1z', '2'],
      ['a', 'a1'],
      ['0001', '0002'],
    ] as const) {
      const k = rankBetween(a, b);
      expect(a < k && k < b, `${a} < ${k} < ${b}`).toBe(true);
    }
  });

  it('refuses keys in the wrong order and keys that are not ranks', () => {
    expect(() => rankBetween('b', 'a')).toThrow(RangeError);
    expect(() => rankBetween('a', 'a')).toThrow(RangeError);
    expect(() => rankBetween('A', null)).toThrow(RangeError);
    expect(() => rankBetween('a0', null)).toThrow(RangeError);
    expect(isRank('')).toBe(false);
    expect(isRank('x'.repeat(RANK_MAX_LENGTH + 1))).toBe(false);
  });

  it('keeps 2 000 random inserts in order, and appending 1 000 keys stays within 60 characters', () => {
    // A fixed linear congruential sequence, so the run is the same every time.
    let state = 7;
    const random = () => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state / 2147483648;
    };
    const keys: string[] = [];
    for (let n = 0; n < 2000; n++) {
      const i = Math.floor(random() * (keys.length + 1));
      const k = rankBetween(keys[i - 1] ?? null, keys[i] ?? null);
      keys.splice(i, 0, k);
    }
    expect([...keys].sort()).toEqual(keys);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every(isRank)).toBe(true);

    // Appending grows a key by one character about every 18 keys: 1 000 appends in one list fit,
    // about 2 300 reach RANK_MAX_LENGTH. A longer list gets its ranks rewritten (`placeRank`, T-011 O7).
    let last: string | null = null;
    for (let n = 0; n < 1000; n++) last = rankBetween(last, null);
    expect((last ?? '').length).toBeLessThanOrEqual(60);
  });

  it('many inserts in one spot still give a stable order (spec § 12.5)', () => {
    const lo = rankBetween(null, null);
    let hi = rankBetween(lo, null);
    const made: string[] = [];
    for (let n = 0; n < 100; n++) {
      hi = rankBetween(lo, hi);
      made.push(hi);
    }
    expect([...made].sort().reverse()).toEqual(made);
    expect(made.every((k) => k > lo && isRank(k))).toBe(true);
  });
});

describe('rewriting the ranks of a list (T-011 O7)', () => {
  it('evenRanks gives n short, increasing ranks', () => {
    expect(evenRanks(0)).toEqual([]);
    expect(evenRanks(1)).toEqual(['i']);
    for (const n of [2, 17, 18, 647, 648, 10_000]) {
      const ranks = evenRanks(n);
      expect(ranks).toHaveLength(n);
      expect(ranks.every(isRank), `${n}`).toBe(true);
      expect([...ranks].sort(), `${n}`).toEqual(ranks);
      expect(new Set(ranks).size).toBe(n);
      expect(Math.max(...ranks.map((r) => r.length)), `${n}`).toBe(n <= 17 ? 1 : n <= 647 ? 2 : 3);
    }
  });

  it('placeRank writes one key while one fits, and rewrites the list when none fits', () => {
    expect(placeRank([], 0)).toEqual({ rank: rankBetween(null, null), rewrite: null });
    expect(placeRank(['a', 'b'], 1)).toEqual({ rank: rankBetween('a', 'b'), rewrite: null });
    expect(placeRank(['a', 'b'], 2)).toEqual({ rank: rankBetween('b', null), rewrite: null });
    // No key fits between neighbours whose ranks are out of order, or with a missing rank.
    expect(placeRank(['b', 'a'], 1)).toEqual({ rank: 'i', rewrite: ['9', 'r'] });
    expect(placeRank([null, 'a'], 0).rewrite).toHaveLength(2);
    // A key longer than the limit is not used: `ai` would fit between `a` and `b`, but not in 1 character.
    expect(placeRank(['a', 'b'], 1, { maxLength: 1 })).toEqual({ rank: 'i', rewrite: ['9', 'r'] });
    // At the real limit: no 128-character key fits between two keys that differ only in their last digit.
    const lo = `${'0'.repeat(RANK_MAX_LENGTH - 1)}1`;
    const hi = `${'0'.repeat(RANK_MAX_LENGTH - 1)}2`;
    expect(() => rankBetween(lo, hi)).toThrow(RangeError);
    expect(placeRank([lo, hi], 1)).toEqual({ rank: 'i', rewrite: ['9', 'r'] });
    expect(() => placeRank(['a'], 2)).toThrow(RangeError);
  });

  it('3 000 moves into one spot and 3 000 appends keep every rank valid and the order stable', () => {
    for (const where of ['spot', 'end'] as const) {
      // `order` is the intended list order; `ranks` what placeRank gave each row.
      let order = ['a', 'b', 'c'];
      const ranks = new Map<string, string>(order.map((id, i) => [id, evenRanks(3)[i] as string]));
      const byRank = () => [...ranks.keys()].sort((x, y) => ((ranks.get(x) ?? '') < (ranks.get(y) ?? '') ? -1 : 1));
      let rewrites = 0;
      for (let n = 0; n < 3000; n++) {
        // 'spot': the last row moves to second place again and again; 'end': a new row is appended.
        const moving = where === 'spot' ? (order.at(-1) as string) : `n${n}`;
        const siblings = order.filter((id) => id !== moving);
        const index = where === 'spot' ? 1 : siblings.length;
        const placed = placeRank(
          siblings.map((id) => ranks.get(id) ?? null),
          index,
        );
        if (placed.rewrite) {
          rewrites++;
          for (const [i, id] of siblings.entries()) ranks.set(id, placed.rewrite[i] as string);
        }
        ranks.set(moving, placed.rank);
        siblings.splice(index, 0, moving);
        order = siblings;
        if (n % 250 === 0) expect(byRank(), `${where} after ${n}`).toEqual(order);
      }
      expect(byRank()).toEqual(order);
      expect([...ranks.values()].every(isRank)).toBe(true);
      expect(new Set(ranks.values()).size).toBe(ranks.size);
      expect(rewrites, where).toBeGreaterThan(0);
    }
  });
});
