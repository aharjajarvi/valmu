// The HTTP contract of the restore on the first-start screen (task T-039, spec § 12.4, § 3.1). Shared
// by server, client and tests. The restore itself is the one of T-029 (`backup-api.ts`); these routes
// only choose the backups, run its steps in order and keep the step that was reached.
//
// Order of a run: choose a source (a folder of this machine, or uploaded files) → the instance
// database is checked and staged with the passphrase → the server restarts (the staged instance
// database is applied at the start) → the backup key of the install is set up from the same
// passphrase → each workspace of the restored instance is restored from its backup → the run ends. Only an empty install (no workspace registered) can start a run.
import { z } from 'zod';
import { BackupVerification, Passphrase } from './backup-api.ts';

/** `GET`: the state of the run; `POST …/folder`, `…/uploads`, `…/instance`, `…/restart`, `…/workspace`, `…/end`. */
export const FIRST_START_RESTORE_PATH = '/api/backup/first-start';
/** `POST` (raw body): one backup file (`.vbak`) or attachment object (`.venc`) of an uploaded backup set. */
export const FIRST_START_UPLOAD_PATH = '/api/backup/first-start/uploads';
/** The name of a backup file: `valmu-<instance | workspace ID>-<time>[-<n>].vbak` (1: the scope, 2: the time, 3: the collision number). */
export const BACKUP_FILE_NAME = /^valmu-(instance|[0-9A-HJKMNP-TV-Z]{26})-(\d{8}T\d{9}Z)(?:-(\d+))?\.vbak$/;
/** The name of an encrypted attachment file of a backup, in the `files/` folder next to it. */
export const ATTACHMENT_OBJECT_NAME = /^[0-9a-f]{64}\.venc$/;
/** Change-event entity of a run: the first-start screen refetches its state on it. */
export const FIRST_START_ENTITY = 'first-start-restore';
/** The header that names an uploaded file: its file name (not a path), URI-encoded. */
export const UPLOAD_FILE_NAME_HEADER = 'x-valmu-file-name';

/** A backup found in the source, read from its unencrypted header only (no passphrase needed). */
export const FoundBackup = z.object({
  /** The file name, `valmu-<instance | workspace ID>-<time>.vbak`. */
  name: z.string(),
  kind: z.enum(['instance', 'workspace']),
  workspaceId: z.string().nullable(),
  createdAt: z.string(),
  appVersion: z.string(),
  schemaVersion: z.number().int().nonnegative(),
  /** Bytes of the encrypted file. */
  size: z.number().int().nonnegative(),
  /** The checks the copy passed when the backup was written. */
  verification: BackupVerification.nullable(),
  /** True when the backup was written by a newer version of the app (it cannot be restored here). */
  newer: z.boolean(),
  /** Encrypted attachment files in the `files/` folder next to the backup. */
  attachments: z.number().int().nonnegative(),
});
export type FoundBackup = z.infer<typeof FoundBackup>;

export const FoundSet = z.object({
  /** The newest backup of the instance database in the source; null when there is none. */
  instance: FoundBackup.nullable(),
  /** The newest backup of each workspace in the source. */
  workspaces: z.array(FoundBackup),
  /** Files named like a backup whose header could not be read, or whose header does not fit the name. */
  skipped: z.number().int().nonnegative(),
  /** True when every chosen backup was written with the same key (one passphrase opens them all). */
  sameKey: z.boolean(),
});
export type FoundSet = z.infer<typeof FoundSet>;

/**
 * - `chosen`: a source is chosen; nothing is restored, the install is empty.
 * - `instance-staged`: the instance database is checked and waits for the restart.
 * - `instance-applied`: the instance database is restored; the workspaces follow.
 */
export const FIRST_START_PHASES = ['chosen', 'instance-staged', 'instance-applied'] as const;
export type FirstStartPhase = (typeof FIRST_START_PHASES)[number];

/**
 * One workspace of the run:
 * - `pending`: its backup is found and it is not restored yet;
 * - `restored`: restored and verified;
 * - `failed`: the last try failed (`error`); nothing of it was written;
 * - `no-backup`: the restored instance database registers it, and the source has no backup of it;
 * - `exists`: its database file is in the data directory already; the run never overwrites it;
 * - `not-registered`: the source has a backup of it, and the restored instance database does not register it.
 */
export const WorkspaceStep = z.object({
  workspaceId: z.string(),
  state: z.enum(['pending', 'restored', 'failed', 'no-backup', 'exists', 'not-registered']),
  /** The API error code of the last failure. */
  error: z.string().nullable(),
  backup: FoundBackup.nullable(),
  /** The workspace's name, once its database is open (after its restore). */
  name: z.string().nullable(),
});
export type WorkspaceStep = z.infer<typeof WorkspaceStep>;

export const FirstStartRun = z.object({
  /** Where the backups come from: a folder that the user named, or files uploaded into the data directory. */
  source: z.discriminatedUnion('kind', [z.object({ kind: z.literal('folder'), dir: z.string() }), z.object({ kind: z.literal('upload') })]),
  phase: z.enum(FIRST_START_PHASES),
  found: FoundSet,
  /** The instance step: `pending`, `staged` (waits for the restart), `applied`, or `failed` (`error`; the install is still empty). */
  instance: z.object({ state: z.enum(['pending', 'staged', 'applied', 'failed']), error: z.string().nullable() }),
  /** Before the instance is applied: the workspaces of the source; afterwards: those of the restored instance and the source. */
  workspaces: z.array(WorkspaceStep),
  /**
   * The backup key of the install, set up from the restore passphrase right after the instance
   * database is applied (`POST …/key`): `pending`, `set-up` (the key of the instance backup, counted
   * as confirmed), or `failed` (`error`; the restore stays valid and backup encryption is set up by hand).
   */
  key: z.object({ state: z.enum(['pending', 'set-up', 'failed']), error: z.string().nullable() }),
  /** True while uploaded files are kept in the data directory for this run. */
  uploadsKept: z.boolean(),
});
export type FirstStartRun = z.infer<typeof FirstStartRun>;

/** `GET /api/backup/first-start`, and the answer of each step. */
export const FirstStartRestoreState = z.object({
  /** True when the first-start screen may offer a restore: the install is empty, or a run is under way. */
  offered: z.boolean(),
  /** How the restart after the instance step happens: by the server itself, or by the user. */
  restart: z.enum(['automatic', 'manual']),
  run: FirstStartRun.nullable(),
});
export type FirstStartRestoreState = z.infer<typeof FirstStartRestoreState>;

const AbsoluteFolder = z
  .string()
  .min(1)
  .max(1000)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to refuse control characters
  .refine((p) => !/[\u0000-\u001f]/.test(p), 'a folder path has no control characters')
  .refine((p) => /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(p), 'give an absolute folder path');

/** `POST /api/backup/first-start/folder`: look for backups in a folder of this machine (and its direct subfolders). */
export const FirstStartFolderRequest = z.strictObject({ dir: AbsoluteFolder });
export type FirstStartFolderRequest = z.infer<typeof FirstStartFolderRequest>;

/** `POST /api/backup/first-start/instance`: check and stage the instance database. */
export const FirstStartInstanceRequest = z.strictObject({ passphrase: Passphrase });
export type FirstStartInstanceRequest = z.infer<typeof FirstStartInstanceRequest>;

/** `POST /api/backup/first-start/workspace`: restore one workspace of the restored instance. */
export const FirstStartWorkspaceRequest = z.strictObject({ workspaceId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/), passphrase: Passphrase });
export type FirstStartWorkspaceRequest = z.infer<typeof FirstStartWorkspaceRequest>;

/**
 * `POST /api/backup/first-start/key`: set up the backup key of the install from the passphrase, after
 * the instance database is applied. The key is the one of the restored instance backup: its KDF
 * parameters, salt and key check go into `backup-key.json`, so old and new backups share one master key.
 */
export const FirstStartKeyRequest = z.strictObject({ passphrase: Passphrase });
export type FirstStartKeyRequest = z.infer<typeof FirstStartKeyRequest>;

/** `POST /api/backup/first-start/restart`: `automatic` when the server restarts itself now. */
export const FirstStartRestartResponse = z.object({ restart: z.enum(['automatic', 'manual']) });
export type FirstStartRestartResponse = z.infer<typeof FirstStartRestartResponse>;

/** `POST /api/backup/first-start/end`: the run is over; `empty` when nothing was restored, `kept` when what was restored stays. */
export const FirstStartEndResponse = z.object({ outcome: z.enum(['empty', 'kept']) });
export type FirstStartEndResponse = z.infer<typeof FirstStartEndResponse>;
