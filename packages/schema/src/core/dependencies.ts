// The rules of task dependencies (task T-022; spec § 7 "Next 5: … Tasks blocked by an open
// dependency are excluded", "Unblock: when a blocker is done, the blocked task gets a 'now unblocked'
// badge and is surfaced in Next"). Pure functions over the live dependency rows and the tasks they
// name; the server's Next 5, its routes and the client's badges use them.
//
// | Term | Meaning |
// |---|---|
// | open dependency | a live dependency whose blocker is a live task that is open (to do, doing or waiting) |
// | blocked | an open task (to do, doing or waiting) with at least one open dependency |
// | now unblocked | a task still `todo` whose live dependencies all have live blockers that are resolved (done or dropped), at least one of them; starting it (doing), waiting, completing or dropping it, or removing the dependencies ends the badge |
//
// A dependency whose blocker is in the trash neither blocks nor unblocks. A dependency stays live
// while one of its tasks is in the trash (like a tag on an item), and counts again when it comes back.

export type DependencyTaskStatus = 'todo' | 'doing' | 'waiting' | 'done' | 'dropped';

export interface DependencyEdge {
  taskId: string;
  blockerTaskId: string;
}

export interface DependencyTask {
  status: DependencyTaskStatus;
  /** False while the task is in the trash (or in a project or area in the trash). */
  live: boolean;
}

export type DependencyState = 'blocked' | 'unblocked';

const isOpen = (s: DependencyTaskStatus): boolean => s === 'todo' || s === 'doing' || s === 'waiting';

/** The state of every task that has one; a task without live, counted dependencies has none. */
export function dependencyStates(edges: readonly DependencyEdge[], tasks: ReadonlyMap<string, DependencyTask>): Map<string, DependencyState> {
  const blockers = new Map<string, DependencyTask[]>();
  for (const e of edges) {
    const blocker = tasks.get(e.blockerTaskId);
    if (!blocker?.live) continue;
    blockers.set(e.taskId, [...(blockers.get(e.taskId) ?? []), blocker]);
  }
  const out = new Map<string, DependencyState>();
  for (const [taskId, list] of blockers) {
    const task = tasks.get(taskId);
    if (!task?.live || !isOpen(task.status)) continue;
    if (list.some((b) => isOpen(b.status))) out.set(taskId, 'blocked');
    else if (task.status === 'todo') out.set(taskId, 'unblocked');
  }
  return out;
}

/**
 * True when "`blockerTaskId` blocks `taskId`" would close a cycle with `edges` (every live
 * dependency row, whatever the state of its tasks): `taskId` already blocks `blockerTaskId`,
 * directly or through others. A task blocking itself is a cycle too.
 */
export function closesCycle(edges: readonly DependencyEdge[], taskId: string, blockerTaskId: string): boolean {
  if (taskId === blockerTaskId) return true;
  const blocks = new Map<string, string[]>();
  for (const e of edges) blocks.set(e.blockerTaskId, [...(blocks.get(e.blockerTaskId) ?? []), e.taskId]);
  // Is `blockerTaskId` reachable from `taskId` along "blocks"?
  const seen = new Set<string>([taskId]);
  const stack = [taskId];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const next of blocks.get(current) ?? []) {
      if (next === blockerTaskId) return true;
      if (!seen.has(next)) {
        seen.add(next);
        stack.push(next);
      }
    }
  }
  return false;
}

/**
 * The tasks of `edges` that lie on a cycle or on a path between cycles (for the invariant), sorted:
 * what is left after removing, again and again, every task that nothing blocks or that blocks nothing.
 */
export function tasksOnCycles(edges: readonly DependencyEdge[]): string[] {
  let rest = edges.filter((e) => e.taskId !== e.blockerTaskId);
  const selfLoops = edges.filter((e) => e.taskId === e.blockerTaskId).map((e) => e.taskId);
  for (;;) {
    const blocked = new Set(rest.map((e) => e.taskId));
    const blocking = new Set(rest.map((e) => e.blockerTaskId));
    // A blocker nothing blocks, or a blocked task that blocks nothing, is on no cycle.
    const next = rest.filter((e) => blocked.has(e.blockerTaskId) && blocking.has(e.taskId));
    if (next.length === rest.length) break;
    rest = next;
  }
  return [...new Set([...selfLoops, ...rest.flatMap((e) => [e.taskId, e.blockerTaskId])])].sort();
}
