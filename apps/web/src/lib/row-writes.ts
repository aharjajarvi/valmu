// Writes of one row (a task, a tag, a custom field), one after another (CI run 43630581068). A write
// of a row is sent only after every earlier write of that row from this client is answered, and with
// the newer of two versions: the one the user saw when they acted, and the one this client's own last
// write of the row was answered with. So a second key pressed before the first key's answer (or the
// refetch after it) has arrived is not refused as a conflict with the user's own change; a change made
// elsewhere still raises the version past both and is refused (spec § 3.3). The same rule as the
// meeting ticks of D-046, for any row.
import { useRef } from 'react';

export interface RowWrites {
  /**
   * Sends `send(version)` for the row `id` once every earlier write of that row is answered (or
   * failed). `version` is the larger of `seen` and the version of this client's own last write of
   * the row; the answer's version becomes the own version.
   */
  write<T extends { version: number }>(id: string, seen: number, send: (version: number) => Promise<T>): Promise<T>;
  /** Resolves when every write of these rows sent so far is answered. Never rejects. */
  settled(ids: Iterable<string>): Promise<void>;
  /** The version a write of the row `id` sends now for a row seen at `seen`. */
  version(id: string, seen: number): number;
}

export function createRowWrites(): RowWrites {
  const tails = new Map<string, Promise<unknown>>();
  const own = new Map<string, number>();
  const version = (id: string, seen: number) => Math.max(seen, own.get(id) ?? 0);
  return {
    version,
    write(id, seen, send) {
      const previous = tails.get(id) ?? Promise.resolve();
      const next = previous.then(async () => {
        const answer = await send(version(id, seen));
        own.set(id, Math.max(answer.version, own.get(id) ?? 0));
        return answer;
      });
      const tail = next.then(
        () => undefined,
        () => undefined,
      );
      tails.set(id, tail);
      void tail.then(() => {
        if (tails.get(id) === tail) tails.delete(id);
      });
      return next;
    },
    async settled(ids) {
      await Promise.all([...ids].map((id) => tails.get(id)));
    },
  };
}

const shared = new Map<string, RowWrites>();

/**
 * The row writes of one kind of row in one workspace, shared by every component that writes those
 * rows (the grid, the task lists, the status write of a site page), so a key in one and a click in
 * another are chained too.
 */
export function sharedRowWrites(kind: string, workspaceId: string): RowWrites {
  const key = `${kind}/${workspaceId}`;
  let found = shared.get(key);
  if (!found) {
    found = createRowWrites();
    shared.set(key, found);
  }
  return found;
}

/** Row writes owned by one component (one settings row). */
export function useRowWrites(): RowWrites {
  const ref = useRef<RowWrites | null>(null);
  ref.current ??= createRowWrites();
  return ref.current;
}
