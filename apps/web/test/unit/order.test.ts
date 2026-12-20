// T-034: the `afterId` of one step up or down in the manual order (spec UC30 "reordered").
import { describe, expect, it } from 'vitest';
import { afterIdForStep } from '../../src/containers/data.ts';

describe('afterIdForStep', () => {
  const ids = ['a', 'b', 'c', 'd'];

  it('up: after the sibling two places above; first (null) from the second place; not from the first', () => {
    expect(afterIdForStep(ids, 3, -1)).toBe('b');
    expect(afterIdForStep(ids, 2, -1)).toBe('a');
    expect(afterIdForStep(ids, 1, -1)).toBeNull();
    expect(afterIdForStep(ids, 0, -1)).toBeUndefined();
  });

  it('down: after the next sibling; not from the last place', () => {
    expect(afterIdForStep(ids, 0, 1)).toBe('b');
    expect(afterIdForStep(ids, 2, 1)).toBe('d');
    expect(afterIdForStep(ids, 3, 1)).toBeUndefined();
  });

  it('a row that is not among the siblings, or the only one, does not move', () => {
    expect(afterIdForStep(ids, -1, 1)).toBeUndefined();
    expect(afterIdForStep(['a'], 0, -1)).toBeUndefined();
    expect(afterIdForStep(['a'], 0, 1)).toBeUndefined();
  });
});
