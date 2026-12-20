// ULID identifiers (spec § 5 `id` (ULID); task T-006 O1).
import { describe, expect, it } from 'vitest';
import { isUlid, ulid, ulidTime } from '../src/index.ts';

describe('ULID', () => {
  it('is 26 Crockford base-32 characters whose time part is the injected clock', () => {
    const now = new Date('2026-01-15T09:00:00.000Z');
    const id = ulid(now);
    expect(id).toHaveLength(26);
    expect(isUlid(id)).toBe(true);
    expect(id.slice(0, 10)).toBe(ulidTime(now.getTime()));
    expect(ulidTime(0)).toBe('0000000000');
    // IDs of later times sort later as text.
    expect(ulid(new Date('2026-01-15T09:00:00.001Z')) > id).toBe(true);
  });

  it('takes its randomness from the given source, and differs between calls by default', () => {
    const zeros = ulid(new Date(0), (b) => b.fill(0));
    expect(zeros).toBe('0'.repeat(26));
    const ids = new Set(Array.from({ length: 1000 }, () => ulid(new Date('2026-01-15T09:00:00.000Z'))));
    expect(ids.size).toBe(1000);
  });

  it('rejects what is not a ULID', () => {
    for (const bad of ['', '01KF0E44M0', '01kf0e44m0aaaaaaaaaaaaaaaa', '01KF0E44M0IIIIIIIIIIIIIIII', '81KF0E44M0AAAAAAAAAAAAAAAA', 42]) {
      expect(isUlid(bad), String(bad)).toBe(false);
    }
    expect(() => ulidTime(-1)).toThrow(RangeError);
  });
});
