// "Me" in a workspace (task T-014; spec § 5 `Person (optional user_id → instance User)`, "My tasks
// = owner is me"): the person whose `user_id` is the user. A workspace gets that person for the
// user who creates it, in the transaction of its settings row; a workspace that a start or a
// registration finds without one gets it then (WorkspaceService). No two people share a user
// (unique index `person_user`).
import { PERSON_NAME_MAX } from '@valmu/schema';
import type { Db } from '../db/sqlite.ts';
import { createEntity, personEntity, type WriteContext } from '../entities/index.ts';

/** The ID of the person of `userId` in this workspace, also one in the trash; undefined when there is none. */
export function personOfUser(db: Db, userId: string): { id: string; deletedAt: string | null } | undefined {
  return db.prepare('SELECT id, deleted_at AS deletedAt FROM person WHERE user_id = ?').get(userId) as { id: string; deletedAt: string | null } | undefined;
}

/** The person's name for a user name: trimmed, at most the person name length; `?` for an empty name. */
export function personNameFor(userName: string): string {
  const name = [...userName.trim()].slice(0, PERSON_NAME_MAX).join('');
  return name === '' ? '?' : name;
}

/** Creates the person of `user` through the write path unless the workspace has one. Returns its ID and whether it was created. */
export function ensureUserPerson(ctx: WriteContext, user: { id: string; name: string }): { id: string; created: boolean } {
  const existing = personOfUser(ctx.db, user.id);
  if (existing) return { id: existing.id, created: false };
  const row = createEntity(ctx, personEntity, {
    name: personNameFor(user.name),
    organizationId: null,
    role: null,
    phone: null,
    email: null,
    notes: null,
    userId: user.id,
  }).row;
  return { id: row.id, created: true };
}

/**
 * Registration (spec § 3.1: unknown user IDs are mapped to local users): `person.user_id` values
 * unknown to the instance. The oldest such person becomes the local user's, unless the file has one
 * for that user already; the others lose their link, because no two people may share a user.
 * Runs inside the registration transaction; like the other user columns it writes no audit row.
 */
export function mapPersonUsers(db: Db, known: ReadonlySet<string>, localUserId: string): void {
  const linked = db.prepare('SELECT id, user_id FROM person WHERE user_id IS NOT NULL ORDER BY created_at, id').all() as { id: string; user_id: string }[];
  let localTaken = linked.some((p) => p.user_id === localUserId);
  for (const p of linked) {
    if (known.has(p.user_id)) continue;
    if (!localTaken) {
      db.prepare('UPDATE person SET user_id = ? WHERE id = ?').run(localUserId, p.id);
      localTaken = true;
    } else {
      db.prepare('UPDATE person SET user_id = NULL WHERE id = ?').run(p.id);
    }
  }
}
