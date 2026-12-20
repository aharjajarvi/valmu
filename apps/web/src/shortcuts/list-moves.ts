// The ↓ ↑ (`j` `k`) keys of a list that is still loading (CI runs 43641062306 and 43570984275).
// `g i` and then `j` at once: the list is on the screen, but its rows have not arrived, so the key
// had no row to select and was lost. A key pressed while the list loads is kept and applied once
// the rows are there, so the result is the same as when the rows had been there at the key.
import { useEffect, useRef } from 'react';

export type Direction = -1 | 1;

/**
 * The index after `directions` from `start` (-1: nothing selected) in a list of `length` rows: the
 * first ↓ goes to the first row, the first ↑ to the last one; the ends stop the movement.
 */
export function indexAfterMoves(start: number, directions: readonly Direction[], length: number): number {
  if (length === 0) return -1;
  let i = start;
  for (const d of directions) i = i < 0 ? (d === 1 ? 0 : length - 1) : Math.min(length - 1, Math.max(0, i + d));
  return i;
}

/**
 * Returns the handler of one ↓ or ↑ key. While `ready` is false (the rows have not arrived) the key
 * is kept; when `ready` becomes true, `apply` gets every kept key at once, in order.
 */
export function useListMoves(ready: boolean, apply: (directions: readonly Direction[]) => void): (direction: Direction) => void {
  const pending = useRef<Direction[]>([]);
  const latest = useRef(apply);
  latest.current = apply;
  useEffect(() => {
    if (!ready || pending.current.length === 0) return;
    const directions = pending.current;
    pending.current = [];
    latest.current(directions);
  }, [ready]);
  return (direction) => {
    if (ready) apply([direction]);
    else pending.current.push(direction);
  };
}
