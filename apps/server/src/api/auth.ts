// Authentication (task T-007, spec § 3). With `VALMU_AUTH=none` (the only mode of this build) every
// request acts as the local user: the user that `instance_settings.local_user_id` names. The first
// start creates that user, so a new instance holds exactly one user (spec § 3.1). The password
// login of v0.2 replaces `localUserAuth` with a session lookup; the routes only read `c.var.user`.
import { userInfo } from 'node:os';
import { ulid } from '@valmu/schema';
import type { MiddlewareHandler } from 'hono';
import type { Clock } from '../clock.ts';
import { ConfigError } from '../config.ts';
import type { Db } from '../db/sqlite.ts';

export interface AuthUser {
  id: string;
  name: string;
}

declare module 'hono' {
  interface ContextVariableMap {
    /** The authenticated user of the request; set by the auth middleware on every `/api` route. */
    user: AuthUser;
  }
}

/** The name of a local user created at the first start: the operating-system account name. */
export function defaultLocalUserName(): string {
  try {
    const name = userInfo().username.trim();
    if (name !== '') return name;
  } catch {
    // No account name (some containers); fall through.
  }
  return 'local';
}

/**
 * Finds or creates the local user at start. The instance database names it in
 * `instance_settings`; when it names none: with no user, a user is created; with exactly one,
 * that user becomes the local user; with more, the start stops (`ConfigError`), because
 * `VALMU_AUTH=none` cannot tell which person is at the keyboard.
 */
export function ensureLocalUser(
  db: Db,
  clock: Clock,
  name: string = defaultLocalUserName(),
): { user: AuthUser; created: 'user' | 'setting' | false } {
  const named = db
    .prepare('SELECT u.id, u.name FROM instance_settings s JOIN user u ON u.id = s.local_user_id WHERE s.id = 1')
    .get() as AuthUser | undefined;
  if (named) return { user: named, created: false };
  const users = db.prepare('SELECT id, name FROM user ORDER BY id').all() as AuthUser[];
  if (users.length > 1) {
    throw new ConfigError(
      `the instance database holds ${users.length} users and names no local user (table instance_settings). ` +
        'VALMU_AUTH=none acts as exactly one user; set instance_settings.local_user_id to one of them.',
    );
  }
  // T-029 O9 (D-028): the local user would be written into an instance database that is open
  // read-only after a failed update. The start stops with this message instead of a crash.
  if (db.pragma('query_only', { simple: true }) === 1) {
    throw new ConfigError(
      'the instance database is read-only after a failed update, and it names no local user; ' +
        'the local user cannot be created. See update.log in the data directory, or restore the instance database from a backup.',
    );
  }
  const now = clock.now().toISOString();
  const existing = users[0];
  const user = existing ?? { id: ulid(clock.now()), name };
  db.transaction(() => {
    if (!existing) db.prepare('INSERT INTO user (id, name, created_at) VALUES (?, ?, ?)').run(user.id, user.name, now);
    db.prepare('INSERT INTO instance_settings (id, local_user_id, created_at) VALUES (1, ?, ?)').run(user.id, now);
  }).immediate();
  return { user, created: existing ? 'setting' : 'user' };
}

/** `VALMU_AUTH=none`: every request is the local user's. */
export function localUserAuth(user: AuthUser): MiddlewareHandler {
  return async (c, next) => {
    c.set('user', user);
    await next();
  };
}
