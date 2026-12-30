// Shared core: types and Zod schemas used by the server, the client and (later) the MCP package.
// Migrations: `@valmu/schema/migrations`. Drizzle tables: `@valmu/schema/tables`.
import { z } from 'zod';
import { MIGRATIONS } from './migrations/index.ts';

export * from './core/capture.ts';
export * from './core/dates.ts';
export * from './core/duration.ts';
export * from './core/money.ts';
export * from './core/rank.ts';
export * from './core/ulid.ts';

const head = (kind: keyof typeof MIGRATIONS): number => MIGRATIONS[kind].at(-1)?.version ?? 0;

/**
 * Schema version of each database kind: the number of its newest migration. The instance
 * database and the workspace databases are numbered separately.
 */
export const SCHEMA_VERSION: { readonly instance: number; readonly workspace: number } = {
  instance: head('instance'),
  workspace: head('workspace'),
};

/** Response of `GET /api/health` (spec § 12.8). */
export const HealthResponse = z.object({
  status: z.literal('ok'),
  version: z.string(),
  build: z.enum(['development', 'production']),
  schemaVersion: z.object({
    instance: z.number().int().nonnegative(),
    workspace: z.number().int().nonnegative(),
  }),
  dataDir: z.string(),
  invariants: z.object({
    /** True when every invariant held on every open database at the last check. */
    ok: z.boolean(),
    /** Number of invariant checks run (invariants × databases). */
    checked: z.number().int().nonnegative(),
    /** T-029 O10: when that check ran (the server clock), and whether it was the start or a later check. */
    checkedAt: z.string(),
    source: z.enum(['start', 'check']),
    /** How to run the check now: `POST` this path with the install token (`T-032` F14). */
    checkPath: z.string(),
  }),
  /**
   * T-029 O8: every database that is open read-only after a failed update (spec § 12.1 step 6), with
   * the step that failed; empty when none is.
   */
  readOnly: z.array(
    z.object({
      database: z.enum(['instance', 'workspace']),
      /** The workspace ID; `instance` for the instance database. */
      id: z.string(),
      step: z.string().nullable(),
    }),
  ),
  /**
   * T-036: the start checks each stored attachment file's existence and size only, then hashes every
   * file in the background. A file with the wrong content counts in `problems` and makes
   * `invariants.ok` false once its hash is done; the server log names the attachment IDs.
   */
  attachmentHash: z.object({
    state: z.enum(['waiting', 'running', 'done']),
    /** Stored files to hash, and their bytes by the attachment rows. */
    files: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
    hashedFiles: z.number().int().nonnegative(),
    hashedBytes: z.number().int().nonnegative(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    problems: z.number().int().nonnegative(),
  }),
  /** The server's current time from its (possibly injected) clock, ISO 8601 UTC. */
  now: z.string(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export * from './local-api.ts';
export * from './features.ts';
export * from './workspace-api.ts';
export * from './theme-api.ts';
export * from './container-api.ts';
export * from './task-api.ts';
export * from './people-api.ts';
export * from './trash-api.ts';
export * from './capture-api.ts';
export * from './note-api.ts';
export * from './site-api.ts';
export * from './meeting-api.ts';
export * from './attachment-api.ts';
export * from './tag-api.ts';
export * from './view-api.ts';
export * from './backup-api.ts';
export * from './first-start-restore-api.ts';
export * from './search-api.ts';
export * from './search.ts';
export * from './core/file-names.ts';
export * from './core/attention.ts';
export * from './core/holidays.ts';
export * from './core/recurrence.ts';
export * from './overview-api.ts';
export * from './history-api.ts';
export * from './custom-field-api.ts';
export * from './core/dependencies.ts';
export * from './dependency-api.ts';
export * from './recurring-api.ts';
export * from './standalone-api.ts';
