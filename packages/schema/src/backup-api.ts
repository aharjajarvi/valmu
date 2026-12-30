// The HTTP contract of backups, restore, the export and the Backups & status screen (task T-029,
// spec § 3, § 3.3, § 6 "Backups & status", § 9 "Export", § 12.4). Shared by server, client and tests.
import { z } from 'zod';

/**
 * Warnings of the status data, as codes: the target is on the same disk as the data; the keystore
 * forgets the key at a stop (`memory`, `session`); the passphrase is not confirmed as stored yet.
 */
export const BACKUP_WARNINGS = ['target-same-disk', 'key-not-kept', 'passphrase-not-confirmed'] as const;
export type BackupWarning = (typeof BACKUP_WARNINGS)[number];

/** `POST`: an uploaded backup file, the raw body; its header is checked before it is kept. */
export const BACKUP_UPLOAD_PATH = '/api/backup/uploads';
/** `POST`: runs every invariant on every open database now (`T-032` F14, spec § 12.8). */
export const INVARIANT_CHECK_PATH = '/api/invariants/check';
/** Change-event entity of backups, restores, exports and the backup key; `ids` holds workspace IDs or `instance`. */
export const BACKUP_ENTITY = 'backup';
/** The backup file extension (an encrypted database). */
export const BACKUP_EXTENSION = '.vbak';
/** Backups kept per database in a target (spec § 3 "Keep the last 30 copies"). */
export const BACKUPS_KEPT = 30;

export const BackupVerification = z.object({
  integrity: z.literal('ok'),
  /** Invariants checked on the copy. */
  invariants: z.number().int().nonnegative(),
  tables: z.number().int().nonnegative(),
  rows: z.number().int().nonnegative(),
});

/** One backup file in a backup target. */
export const BackupFile = z.object({
  name: z.string(),
  kind: z.enum(['workspace', 'instance']),
  workspaceId: z.string().nullable(),
  createdAt: z.string(),
  /** Bytes of the encrypted file. */
  size: z.number().int().nonnegative(),
  schemaVersion: z.number().int().nonnegative(),
  appVersion: z.string(),
  /** The checks the copy passed before it was encrypted. */
  verification: BackupVerification.nullable(),
  /** True when the file was written with a key this install keeps, in use or earlier (a restore then needs no passphrase while the keystore has it). */
  ownKey: z.boolean(),
});
export type BackupFile = z.infer<typeof BackupFile>;

/** A pre-update (spec § 12.1 step 2) or pre-restore snapshot next to a database. */
export const SnapshotFile = z.object({
  name: z.string(),
  kind: z.enum(['pre-update', 'pre-restore']),
  createdAt: z.string(),
  size: z.number().int().nonnegative(),
});
export type SnapshotFile = z.infer<typeof SnapshotFile>;

export const JOB_ERRORS = [
  'backup-key-missing',
  'passphrase-needed',
  'backup-target-missing',
  'backup-target-not-folder',
  'backup-target-not-writable',
  'backup-target-full',
  'backup-verification-failed',
  'export-target-missing',
  'export-target-not-writable',
  'internal',
] as const;

/** The result of the last run of a job (backup, export or restore) of one database. */
export const JobResult = z.object({
  job: z.enum(['backup', 'export', 'restore']),
  /** A workspace ID, or `instance`. */
  scope: z.string(),
  trigger: z.enum(['manual', 'scheduled']),
  startedAt: z.string(),
  finishedAt: z.string(),
  ok: z.boolean(),
  /** The error code of a failed run; null after a run that passed. */
  error: z.string().nullable(),
  /** The backup file written or restored, when there was one. */
  file: z.string().nullable(),
});
export type JobResult = z.infer<typeof JobResult>;

/** Where the user chose to keep the backup keys (`D-104`): the system's store, "Remember on this computer" (Linux), or "Ask after every start". */
export const KeyStorage = z.enum(['system', 'file', 'ask']);
export type KeyStorage = z.infer<typeof KeyStorage>;

/** Why the key store cannot be used: `KeystoreProblem` of the server's keystore.ts. */
export const KEYSTORE_PROBLEMS = ['no-tool', 'no-session', 'locked', 'no-answer', 'failed'] as const;

export const KeyStatus = z.object({
  configured: z.boolean(),
  /** The user confirmed that the passphrase shown once is stored; no backup is written before. */
  confirmed: z.boolean(),
  available: z.boolean(),
  /** Where the key is now; `session` also while the chosen keyring cannot be used. */
  keystore: z.enum(['dpapi', 'secret-file', 'libsecret', 'key-file', 'session', 'memory']),
  persistent: z.boolean(),
  external: z.boolean(),
  createdAt: z.string().nullable(),
  storage: KeyStorage,
  /** What the user can choose on this computer; empty when the passphrase comes from a file. */
  storageChoices: z.array(KeyStorage),
  /** Why the last attempt at the key store failed; null when it worked. */
  problem: z.enum(KEYSTORE_PROBLEMS).nullable(),
  /** Docker: the passphrase file holds another passphrase than the key in use. */
  fileDiffers: z.boolean(),
});
export type KeyStatus = z.infer<typeof KeyStatus>;

/** The backup and export settings of a workspace (stored in its settings row, workspace schema 12). */
export const BackupSettings = z.object({
  /** The backup target; null means the default `<backup root>/<workspace id>`. */
  backupDir: z.string().nullable(),
  /** The export folder; null when none is set. */
  exportDir: z.string().nullable(),
  /** The nightly export switch (spec § 3.3 "a per-workspace switch"). */
  exportEnabled: z.boolean(),
  /** The settings row's version, as in `WorkspaceSettings`. */
  version: z.number().int().positive(),
});
export type BackupSettings = z.infer<typeof BackupSettings>;

const AbsolutePath = z
  .string()
  .min(1)
  .max(1000)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to refuse control characters
  .refine((p) => !/[\u0000-\u001f]/.test(p), 'a folder path has no control characters')
  .refine((p) => /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(p), 'give an absolute folder path');

/** `PATCH /api/w/:id/backup-settings` (owner). */
export const UpdateBackupSettingsRequest = z
  .strictObject({
    expectedVersion: z.number().int().positive(),
    backupDir: AbsolutePath.nullable().optional(),
    exportDir: AbsolutePath.nullable().optional(),
    exportEnabled: z.boolean().optional(),
  })
  .refine((r) => Object.keys(r).length > 1, 'give at least one setting to change');
export type UpdateBackupSettingsRequest = z.infer<typeof UpdateBackupSettingsRequest>;

/** Where a target folder stands now. */
export const FolderState = z.object({
  dir: z.string(),
  /** True for the default backup target (inside the backup root); it is created when missing. */
  isDefault: z.boolean(),
  exists: z.boolean(),
  /** True when the folder looks like a synced folder (OneDrive, Dropbox, Nextcloud, Google Drive, iCloud). */
  synced: z.boolean(),
  /**
   * True when the folder is inside the data directory or on the same disk (volume): a failed disk or
   * a deleted data folder then loses the data and its backups together.
   */
  sameDisk: z.boolean(),
});
export type FolderState = z.infer<typeof FolderState>;

/** `GET /api/w/:id/backups`: the Backups & status data of one workspace. */
export const WorkspaceBackupsResponse = z.object({
  settings: BackupSettings,
  target: FolderState,
  exportTarget: FolderState.nullable(),
  backups: z.array(BackupFile),
  snapshots: z.array(SnapshotFile),
  last: z.object({ backup: JobResult.nullable(), export: JobResult.nullable(), restore: JobResult.nullable() }),
  database: z.object({ size: z.number().int().nonnegative(), state: z.enum(['ok', 'read-only', 'missing']), failedStep: z.string().nullable() }),
  busy: z.boolean(),
  /** Warning codes of this workspace's backups (`BACKUP_WARNINGS`); a warning is not an error. */
  warnings: z.array(z.enum(['target-same-disk', 'key-not-kept', 'passphrase-not-confirmed'])),
});
export type WorkspaceBackupsResponse = z.infer<typeof WorkspaceBackupsResponse>;

/** `GET /api/backup/status`: the instance part of Backups & status (spec § 6 "Status"). */
export const InstanceBackupStatus = z.object({
  key: KeyStatus,
  /** True when the user owns every workspace of the install, and so may use the actions of the key (`D-104`). */
  keyActions: z.boolean(),
  backupRoot: z.string(),
  target: FolderState,
  backups: z.array(BackupFile),
  snapshots: z.array(SnapshotFile),
  last: z.object({ backup: JobResult.nullable(), restore: JobResult.nullable() }),
  app: z.object({ version: z.string(), build: z.enum(['development', 'production']) }),
  schemaVersion: z.object({ instance: z.number().int(), workspace: z.number().int() }),
  databases: z.array(
    z.object({
      /** `instance` or a workspace ID. */
      id: z.string(),
      size: z.number().int().nonnegative(),
      state: z.enum(['ok', 'read-only', 'missing']),
      /** The step of spec § 12.1 that failed, for a read-only database. */
      failedStep: z.string().nullable(),
    }),
  ),
  invariants: z.object({ ok: z.boolean(), checked: z.number().int().nonnegative(), checkedAt: z.string(), source: z.enum(['start', 'check']) }),
  /** Spec § 11: the weekly automatic restore check is a later task; null until it exists. */
  lastRestoreCheck: z.string().nullable(),
  logDir: z.string(),
  /** A restore of the instance database waits for the next start. */
  restartRequired: z.boolean(),
  /** Warning codes of the instance's backups (`BACKUP_WARNINGS`). */
  warnings: z.array(z.enum(['target-same-disk', 'key-not-kept', 'passphrase-not-confirmed'])),
});
export type InstanceBackupStatus = z.infer<typeof InstanceBackupStatus>;

export const BackupFileResponse = z.object({ backup: BackupFile });
export type BackupFileResponse = z.infer<typeof BackupFileResponse>;

/** `POST /api/backup/key`: the passphrase, shown once (null when it comes from a secret file). */
export const SetUpKeyResponse = z.object({ passphrase: z.string().nullable(), key: KeyStatus });
export type SetUpKeyResponse = z.infer<typeof SetUpKeyResponse>;

export const Passphrase = z.string().min(1).max(1000);

/** The least a new passphrase of the user's own needs (`D-104`). */
export const OWN_PASSPHRASE_MIN_LENGTH = 12;
export const OWN_PASSPHRASE_MIN_DIFFERENT = 6;

/** What a new passphrase of the user's own lacks, or null. Counted in characters, in the form the key is derived from (NFC, trimmed). */
export function newPassphraseProblem(passphrase: string): 'too-short' | 'too-few-different' | null {
  const characters = [...passphrase.normalize('NFC').trim()];
  if (characters.length < OWN_PASSPHRASE_MIN_LENGTH) return 'too-short';
  return new Set(characters).size < OWN_PASSPHRASE_MIN_DIFFERENT ? 'too-few-different' : null;
}

/** `POST /api/backup/key`: with `passphrase`, the user's own; without, the app generates one. */
export const SetUpKeyRequest = z.strictObject({ passphrase: Passphrase.optional() });

/** `POST /api/backup/key/confirm`: `change` names the change or reset whose passphrase was shown. */
export const ConfirmKeyRequest = z.strictObject({ change: z.string().regex(/^[a-f0-9]{32}$/).optional() });

/** `POST /api/backup/key/change`. */
export const ChangeKeyRequest = z.strictObject({ current: Passphrase, passphrase: Passphrase.optional() });
export type ChangeKeyRequest = z.infer<typeof ChangeKeyRequest>;

/** `POST /api/backup/key/reset`: `understood` is the user's confirmation of what it means for old backups. */
export const ResetKeyRequest = z.strictObject({ understood: z.literal(true), passphrase: Passphrase.optional() });
export type ResetKeyRequest = z.infer<typeof ResetKeyRequest>;

/** The backup of one database after a change of the key; `error` is an API error code. */
export const KeyBackupResult = z.object({ scope: z.string(), ok: z.boolean(), error: z.string().nullable() });
export type KeyBackupResult = z.infer<typeof KeyBackupResult>;

/**
 * The answer of a change, a reset and a confirmation. A generated passphrase is in `passphrase`, and
 * `change` is the ID to confirm it with: the key in use changes then. `backups` is there once the new
 * key is in use: one result for each database.
 */
export const KeyChangeResponse = z.object({
  passphrase: z.string().nullable(),
  change: z.string().nullable(),
  backups: z.array(KeyBackupResult).nullable(),
  key: KeyStatus,
});
export type KeyChangeResponse = z.infer<typeof KeyChangeResponse>;

/** `POST /api/backup/key/check`. */
export const CheckPassphraseRequest = z.strictObject({ passphrase: Passphrase });

/**
 * The answer of a check. A passphrase that fits no key of this install and no backup is the error
 * `wrong-passphrase`. `passphrase`: it is the one in use, or one of an older key. `backups`: the newest
 * backup of each database, decrypted completely with the typed passphrase.
 */
export const CheckPassphraseResponse = z.object({
  passphrase: z.enum(['current', 'older']),
  backups: z.array(
    z.object({
      scope: z.string(),
      createdAt: z.string().nullable(),
      result: z.enum(['ok', 'damaged', 'other-passphrase', 'none']),
    }),
  ),
});
export type CheckPassphraseResponse = z.infer<typeof CheckPassphraseResponse>;

/** `POST /api/backup/key/storage`. */
export const KeyStorageRequest = z.strictObject({ storage: KeyStorage });

/** `POST /api/backup/key/unlock`. */
export const UnlockKeyRequest = z.strictObject({
  passphrase: Passphrase,
  /** Linux: keep the key with "Remember on this computer" from now on. */
  remember: z.boolean().optional(),
});
export type UnlockKeyRequest = z.infer<typeof UnlockKeyRequest>;

/** `POST /api/backup/uploads` (raw body): the uploaded file, checked by its header. */
export const UploadResponse = z.object({
  upload: z.object({
    id: z.string(),
    kind: z.enum(['workspace', 'instance']),
    workspaceId: z.string().nullable(),
    createdAt: z.string(),
    schemaVersion: z.number().int().nonnegative(),
    ownKey: z.boolean(),
  }),
});
export type UploadResponse = z.infer<typeof UploadResponse>;

/** `POST /api/backup/run`: back up one database now; `scope` is a workspace ID or `instance`. */
export const RunBackupRequest = z.strictObject({ scope: z.string().regex(/^(?:instance|[0-9A-HJKMNP-TV-Z]{26})$/) });
export type RunBackupRequest = z.infer<typeof RunBackupRequest>;

/** `POST /api/backup/export`: write the export of one workspace now. */
export const RunExportRequest = z.strictObject({ workspaceId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/) });
export type RunExportRequest = z.infer<typeof RunExportRequest>;

/**
 * `POST /api/backup/restore`: what to restore. Exactly one of
 * `file` (a backup in the target, or in `dir`) and `upload` (an uploaded file). `dir` is a backup
 * folder of this machine, for a workspace whose target is not set here (an empty install).
 */
export const BackupRestoreRequest = z
  .strictObject({
    /** The workspace to restore; without it, the instance database (applied at the next start). */
    workspaceId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/).optional(),
    file: z.string().regex(/^[A-Za-z0-9._-]{1,200}$/).optional(),
    upload: z.string().regex(/^[a-f0-9]{32}$/).optional(),
    dir: AbsolutePath.optional(),
    passphrase: Passphrase.optional(),
  })
  .refine((r) => (r.file === undefined) !== (r.upload === undefined), 'give exactly one of file and upload');
export type BackupRestoreRequest = z.infer<typeof BackupRestoreRequest>;

export const BackupRestoreResponse = z.object({
  kind: z.enum(['workspace', 'instance']),
  workspaceId: z.string().nullable(),
  /** The pre-restore snapshot of the state before (null for a workspace whose file was missing). */
  snapshot: z.string().nullable(),
  /** The instance database is replaced at the next start. */
  restartRequired: z.boolean(),
});
export type BackupRestoreResponse = z.infer<typeof BackupRestoreResponse>;

/** `POST /api/backup/export`: the export written now. */
export const ExportResponse = z.object({ result: JobResult, files: z.number().int().nonnegative(), synced: z.boolean() });
export type ExportResponse = z.infer<typeof ExportResponse>;

/** `POST /api/invariants/check`. */
export const InvariantCheckResponse = z.object({
  ok: z.boolean(),
  checked: z.number().int().nonnegative(),
  checkedAt: z.string(),
  violations: z.array(z.object({ database: z.string(), invariant: z.string(), problem: z.string() })),
});
export type InvariantCheckResponse = z.infer<typeof InvariantCheckResponse>;
