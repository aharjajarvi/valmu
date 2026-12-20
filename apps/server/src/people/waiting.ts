// The owner of a task and who it waits on (task T-014; spec § 5 `Task.owner_person_id`, `WaitingOn`
// "who a `waiting` task waits on; the task owner is unchanged"). The task routes call these rules;
// the database checks the same shape (workspace migration 6) and the invariant `waiting-on` the time.
import { toUtcTimestamp, type TaskStatus, type WaitingOn } from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import { getEntity, organizationEntity, personEntity, type WriteContext } from '../entities/index.ts';

/** The waiting columns of a task. */
export interface WaitingState {
  status: TaskStatus;
  waitingPersonId: string | null;
  waitingOrganizationId: string | null;
  waitingSince: string | null;
}

/** A person that a task can name: it exists in this workspace and is not in the trash. */
export function requireLivePerson(db: Db, id: string): string {
  const row = getEntity(db, personEntity, id);
  if (!row) throw new ApiError('not-found', 'no such person in this workspace');
  if (row.deletedAt !== null) throw new ApiError('deleted', 'the person is in the trash');
  return row.id;
}

/** An organization that a task can wait on: it exists and is not in the trash. */
export function requireLiveOrganization(db: Db, id: string): string {
  const row = getEntity(db, organizationEntity, id);
  if (!row) throw new ApiError('not-found', 'no such organization in this workspace');
  if (row.deletedAt !== null) throw new ApiError('deleted', 'the organization is in the trash');
  return row.id;
}

/** The live person of the user ("me"), or null. */
export function mePersonId(db: Db, userId: string): string | null {
  return (db.prepare('SELECT id FROM person WHERE user_id = ? AND deleted_at IS NULL').pluck().get(userId) as string | undefined) ?? null;
}

/**
 * The waiting columns after a write. `status` and `waitingOn` are the request's (undefined: not
 * given); `before` is the task as stored (null for a new task).
 *
 * - Giving `waitingOn` makes the task `waiting`; giving another status with it is refused.
 * - `waiting_since` is the moment the task became `waiting`; it stays while the task waits, also
 *   when who it waits on changes.
 * - Any other status clears who and since. `waitingOn: null` clears who; the task stays waiting.
 */
export function waitingAfter(
  ctx: WriteContext,
  before: WaitingState | null,
  status: TaskStatus | undefined,
  waitingOn: WaitingOn | null | undefined,
): WaitingState {
  if (waitingOn && status !== undefined && status !== 'waiting') {
    throw new ApiError('invalid-input', 'a task that waits on someone has the status waiting');
  }
  const next: TaskStatus = status ?? (waitingOn ? 'waiting' : (before?.status ?? 'todo'));
  if (next !== 'waiting') return { status: next, waitingPersonId: null, waitingOrganizationId: null, waitingSince: null };
  const wasWaiting = before?.status === 'waiting';
  const since = wasWaiting && before.waitingSince !== null ? before.waitingSince : toUtcTimestamp(ctx.clock.now());
  if (waitingOn === undefined) {
    return {
      status: next,
      waitingPersonId: wasWaiting ? before.waitingPersonId : null,
      waitingOrganizationId: wasWaiting ? before.waitingOrganizationId : null,
      waitingSince: since,
    };
  }
  if (waitingOn === null) return { status: next, waitingPersonId: null, waitingOrganizationId: null, waitingSince: since };
  if ('personId' in waitingOn) {
    const same = wasWaiting && before.waitingPersonId === waitingOn.personId;
    return { status: next, waitingPersonId: same ? waitingOn.personId : requireLivePerson(ctx.db, waitingOn.personId), waitingOrganizationId: null, waitingSince: since };
  }
  const same = wasWaiting && before.waitingOrganizationId === waitingOn.organizationId;
  return {
    status: next,
    waitingPersonId: null,
    waitingOrganizationId: same ? waitingOn.organizationId : requireLiveOrganization(ctx.db, waitingOn.organizationId),
    waitingSince: since,
  };
}
