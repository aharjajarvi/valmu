// The nightly job of the recurring-task generator (task T-022 O3), one per open workspace, for the
// scheduler of apps/server/src/backup/scheduler.ts: due once a night at the nightly time in the
// workspace's time zone, and at the first tick after a start (the catch-up after downtime: its last
// success is kept in memory only, and the generator is idempotent). Time comes only from the
// injected clock, so a test moves the clock and ticks (spec § 12.8).
import type { Clock } from '../clock.ts';
import type { ScheduledJob } from '../backup/scheduler.ts';
import type { ChangeBus } from '../events.ts';
import { publishWrites } from '../workspaces/routing.ts';
import type { WorkspaceService } from '../workspaces/service.ts';
import { readSettings } from '../workspaces/settings.ts';
import { generateOccurrences } from './generator.ts';

export interface RecurringJobs {
  jobs(): ScheduledJob[];
  /** Runs the generator of every open, writable workspace at once (the test route; the jobs call it per workspace). */
  runAll(): Record<string, Record<string, number> | null>;
}

export function createRecurringJobs(deps: { workspaces: WorkspaceService; clock: Clock; bus: ChangeBus }): RecurringJobs {
  const successes = new Map<string, Date>();
  const runOne = (workspaceId: string): Record<string, number> | null => {
    const w = deps.workspaces.openIfPresent(workspaceId);
    // A read-only file (failed update) and a workspace being restored are left alone; a later tick tries again.
    if (!w || w.readOnly || deps.workspaces.isBusy(workspaceId)) return null;
    return generateOccurrences(w.db, deps.clock, { onCommitted: (events) => publishWrites(deps.bus, workspaceId, events) }).created;
  };
  return {
    jobs: () =>
      deps.workspaces
        .openWorkspaces()
        .filter((w) => !w.readOnly)
        .map(
          (w): ScheduledJob => ({
            key: `recurring:${w.id}`,
            timeZone: readSettings(w.db).timeZone,
            lastSuccess: () => successes.get(w.id) ?? null,
            run: async () => {
              const now = deps.clock.now();
              if (runOne(w.id) !== null) successes.set(w.id, now);
            },
          }),
        ),
    runAll: () => Object.fromEntries(deps.workspaces.openWorkspaces().map((w) => [w.id, runOne(w.id)])),
  };
}
