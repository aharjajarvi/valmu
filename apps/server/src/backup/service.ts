// Backups, restore and the export of an install (task T-029; spec § 3 "Backups", § 3.3
// "Encryption", § 6 "Backups & status", § 12.4).
//
// A backup of one database (a workspace, or the instance database):
//   1. `VACUUM INTO` a temporary file inside the data directory (`.backup-tmp/`), and the row count
//      of every table of the source in the same synchronous step (no write can come between);
//   2. verification of the copy: `integrity_check`, `foreign_key_check`, the invariants (spec § 12.3)
//      and the row count of every table against the source;
//   3. a workspace's copied attachments, each file encrypted once into `<target>/files/` under a
//      keyed name (incremental: a file stored there before is not written again);
//   4. the copy encrypted into `<target>/.<name>.partial`, flushed, then renamed to its name, so the
//      target never holds a plain copy and never a half-written backup under a backup's name;
//   5. the temporary copy removed (always), and the backups of that database beyond the newest 30
//      removed, never the newest verified one; then the attachment copies of an earlier key of this
//      install that no backup in the folder uses any more (T-069).
// A target that is missing, not a folder, read-only or full fails the job with its own error code;
// the app keeps working, and the next nightly tick tries again.
//
// A restore of a workspace: writes to the workspace are refused while it runs (409 `workspace-busy`);
// a pre-restore snapshot of the current database is taken first; the backup is decrypted (every tag
// verified) into a temporary folder with the attachment files it needs; the copy is migrated when it
// is older and verified with the invariants; only then is the live database closed and replaced, in
// one synchronous step. A failure at any step before that leaves the live state as it was.
// A restore of the instance database is staged in `restore-pending/` and applied by the next start,
// before any database is opened (the instance lock is held then; `applyPendingRestore`).
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  BACKUP_EXTENSION,
  BACKUP_FILE_NAME,
  BACKUPS_KEPT,
  type BackupFile,
  type BackupSettings,
  type BackupWarning,
  type CheckPassphraseResponse,
  DEFAULT_TIME_ZONE,
  type FolderState,
  type JobResult,
  type KeyBackupResult,
  type BackupRestoreRequest,
  type BackupRestoreResponse,
  SCHEMA_VERSION,
  type SnapshotFile,
} from '@valmu/schema';
import Database from 'better-sqlite3';
import { ApiError } from '../api/errors.ts';
import { ATTACHMENT_DIR, hashFile, storedFilePath } from '../attachments/store.ts';
import { VERSION } from '../build-info.ts';
import type { Clock } from '../clock.ts';
import { isSameOrInside } from '../config.ts';
import { listTables } from '../db/content.ts';
import { checkInvariants, type InvariantContext } from '../db/invariants.ts';
import { readStoredState } from '../db/migrate.ts';
import { type Db, ident, INSTANCE_DB_FILE, literal, removeSidecarFiles, WORKSPACE_DB_FILE } from '../db/sqlite.ts';
import { listSnapshots, upgradeDatabase } from '../db/update.ts';
import { integrityProblems } from '../db/verify.ts';
import { errorFields, type Logger } from '../logger.ts';
import type { WorkspaceService } from '../workspaces/service.ts';
import { readSettings } from '../workspaces/settings.ts';
import { exportWorkspace, isSyncedFolder } from './export.ts';
import { attachmentObjectName, type BackupHeader, BackupFormatError, decryptFile, encryptFile, readBackupHeader } from './format.ts';
import { type KeyManager, type KeyParams, WRONG_PASSPHRASE } from './key.ts';
import type { ScheduledJob } from './scheduler.ts';

export const BACKUP_TMP_DIR = '.backup-tmp';
export const RESTORE_TMP_DIR = '.restore-tmp';
export const PENDING_RESTORE_DIR = 'restore-pending';
export const JOB_LOG_FILE = 'backup.log';
/** Pre-restore snapshots kept next to each database. */
export const RESTORE_SNAPSHOTS_KEPT = 10;
/** The largest backup file an upload may have. */
export const UPLOAD_MAX_BYTES = 8 * 1024 * 1024 * 1024;
const ATTACHMENT_EXTENSION = '.venc';
/** How long the backup after a change of the key waits for a job of the same database that runs. */
const BUSY_WAIT_MS = 60_000;
/** Keys of the backup folders that a passphrase check tries besides the install's own; each costs one scrypt run. */
const CHECK_FOREIGN_KEYS = 10;

/** The name of a backup file (the contract's `BACKUP_FILE_NAME`). */
export const BACKUP_NAME = BACKUP_FILE_NAME;
const RESTORE_SNAPSHOT_NAME = /^pre-restore-(?:instance-)?(\d{8}T\d{9}Z)(?:-(\d+))?\.db$/;

/** The test fault of `VALMU_TEST_BACKUP_FAULT` (development build only): every write to a target fails so. */
export type BackupFault = 'enospc' | 'eacces';

export interface BackupServiceOptions {
  dataDir: string;
  /** Default parent of every target: `VALMU_BACKUP_DIR`, default `<data dir>/backups`. */
  backupRoot: string;
  workspaces: WorkspaceService;
  clock: Clock;
  logger: Logger;
  keys: KeyManager;
  fault?: BackupFault | undefined;
  /** Called after a change that the Backups & status screen shows (`ids`: workspace IDs or `instance`). */
  onChange?: (ids: string[]) => void;
}

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:.]/g, '');
}

function fromStamp(s: string): string {
  // 20260115T090000000Z or 20260115T090000Z
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})?Z$/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${m[7] ?? '000'}Z` : s;
}

function errnoCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : undefined;
}

/** The API error of a failed write to a target. */
function targetError(err: unknown, kind: 'backup' | 'export'): ApiError | undefined {
  const code = errnoCode(err);
  if (code === 'ENOSPC' || code === 'EDQUOT') return new ApiError(kind === 'backup' ? 'backup-target-full' : 'export-target-not-writable', 'the target folder is full');
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return new ApiError(kind === 'backup' ? 'backup-target-not-writable' : 'export-target-not-writable', 'the target folder cannot be written');
  }
  if (code === 'ENOENT') return new ApiError(kind === 'backup' ? 'backup-target-missing' : 'export-target-missing', 'the target folder is gone');
  return undefined;
}

/** The format error of a backup file as an API error. */
function formatError(err: unknown): unknown {
  if (!(err instanceof BackupFormatError)) return err;
  if (err.code === 'wrong-key') return new ApiError('wrong-passphrase', WRONG_PASSPHRASE);
  if (err.code === 'damaged') return new ApiError('backup-damaged', err.message);
  return new ApiError('backup-invalid', err.message);
}

/**
 * `VACUUM INTO file`. A database opened read-only after a failed update has `query_only` on, which
 * refuses `VACUUM INTO` too; it is switched off for this one statement, which reads the source and
 * writes only the new file, and on again before anything else can run (all of this is synchronous).
 */
export function vacuumInto(db: Db, file: string): void {
  const readOnly = db.pragma('query_only', { simple: true }) === 1;
  if (readOnly) db.pragma('query_only = OFF');
  try {
    db.exec(`VACUUM INTO ${literal(file)}`);
  } finally {
    if (readOnly) db.pragma('query_only = ON');
  }
}

/** The device of `p`, or of its nearest existing parent folder; undefined when none can be read. */
function deviceOf(p: string): number | undefined {
  for (let dir = path.resolve(p); ; dir = path.dirname(dir)) {
    try {
      return statSync(dir).dev;
    } catch {
      if (path.dirname(dir) === dir) return undefined;
    }
  }
}

/**
 * True when `dir` is inside the data directory or on the same disk (volume) as it: one failed disk,
 * or one deleted data folder, then loses both (the warning of the Backups & status screen).
 */
export function sameDisk(dir: string, dataDir: string, device: (p: string) => number | undefined = deviceOf): boolean {
  if (isSameOrInside(dir, dataDir)) return true;
  const a = device(dir);
  const b = device(dataDir);
  return a !== undefined && a === b;
}

function rowCounts(db: Db): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of listTables(db)) out.set(t.name, db.prepare(`SELECT count(*) FROM ${ident(t.name)}`).pluck().get() as number);
  return out;
}

function fileSize(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

interface Upload {
  file: string;
  header: BackupHeader;
}

export class BackupService {
  readonly dataDir: string;
  readonly backupRoot: string;
  private readonly workspaces: WorkspaceService;
  private readonly clock: Clock;
  private readonly logger: Logger;
  readonly keys: KeyManager;
  private readonly fault: BackupFault | undefined;
  private readonly onChange: (ids: string[]) => void;
  private readonly busy = new Set<string>();
  private readonly uploads = new Map<string, Upload>();
  private readonly last = new Map<string, JobResult>();
  private readonly jobLog: string;
  private checking = false;

  constructor(options: BackupServiceOptions) {
    this.dataDir = options.dataDir;
    this.backupRoot = options.backupRoot;
    this.workspaces = options.workspaces;
    this.clock = options.clock;
    this.logger = options.logger;
    this.keys = options.keys;
    this.fault = options.fault;
    this.onChange = options.onChange ?? (() => undefined);
    this.jobLog = path.join(this.dataDir, JOB_LOG_FILE);
    // Leftovers of a run that a stop cut off: temporary copies and uploads hold user data in plain form.
    for (const d of [BACKUP_TMP_DIR, RESTORE_TMP_DIR]) rmSync(path.join(this.dataDir, d), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    this.readJobLog();
  }

  // --- the job log -----------------------------------------------------------------------------

  private readJobLog(): void {
    if (!existsSync(this.jobLog)) return;
    let lines: string[];
    try {
      lines = readFileSync(this.jobLog, 'utf8').split('\n');
    } catch {
      return;
    }
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as JobResult;
        this.last.set(`${r.job}:${r.scope}`, r);
      } catch {
        // A cut-off last line: ignored.
      }
    }
    // Keep the file small: the last 2 000 runs.
    if (lines.length > 4000) writeFileSync(this.jobLog, `${lines.filter((l) => l.trim()).slice(-2000).join('\n')}\n`);
  }

  private record(result: JobResult): void {
    this.last.set(`${result.job}:${result.scope}`, result);
    try {
      appendFileSync(this.jobLog, `${JSON.stringify(result)}\n`);
    } catch (err) {
      this.logger.warn('backup job log not written', errorFields(err));
    }
    this.onChange([result.scope]);
  }

  lastResult(job: JobResult['job'], scope: string): JobResult | null {
    return this.last.get(`${job}:${scope}`) ?? null;
  }

  isBusy(scope: string): boolean {
    return this.busy.has(scope);
  }

  // --- targets ---------------------------------------------------------------------------------

  /** The backup and export settings of a workspace (columns of workspace schema 12). */
  settingsOf(workspaceId: string): BackupSettings | null {
    let handle: ReturnType<WorkspaceService['open']>;
    try {
      handle = this.workspaces.open(workspaceId);
    } catch {
      return null;
    }
    return readBackupSettings(handle.db);
  }

  private folderState(dir: string, isDefault: boolean): FolderState {
    let exists = false;
    try {
      exists = statSync(dir).isDirectory();
    } catch {
      exists = false;
    }
    return { dir, isDefault, exists, synced: isSyncedFolder(dir), sameDisk: sameDisk(dir, this.dataDir) };
  }

  /** The warning codes of the status data of `scope` (a workspace ID or `instance`). */
  async warnings(scope: string): Promise<BackupWarning[]> {
    const out: BackupWarning[] = [];
    if (this.target(scope).sameDisk) out.push('target-same-disk');
    const key = await this.keys.status();
    if (!key.persistent) out.push('key-not-kept');
    if (key.configured && !key.confirmed) out.push('passphrase-not-confirmed');
    return out;
  }

  /** The backup target of `scope` (a workspace ID or `instance`). */
  target(scope: string): FolderState {
    if (scope === 'instance') return this.folderState(path.join(this.backupRoot, 'instance'), true);
    const configured = this.settingsOf(scope)?.backupDir ?? null;
    return configured ? this.folderState(configured, false) : this.folderState(path.join(this.backupRoot, scope), true);
  }

  exportTarget(workspaceId: string): FolderState | null {
    const dir = this.settingsOf(workspaceId)?.exportDir ?? null;
    return dir ? this.folderState(dir, false) : null;
  }

  /** Makes sure the target can take a backup: the default one is created; a configured one must exist. */
  private prepareTarget(target: FolderState): void {
    if (!existsSync(target.dir)) {
      if (!target.isDefault) throw new ApiError('backup-target-missing', 'the backup folder does not exist');
      try {
        mkdirSync(target.dir, { recursive: true });
      } catch (err) {
        throw targetError(err, 'backup') ?? err;
      }
    }
    if (!statSync(target.dir).isDirectory()) throw new ApiError('backup-target-not-folder', 'the backup target is not a folder');
    if (isSameOrInside(target.dir, this.dataDir) && !isSameOrInside(target.dir, this.backupRoot)) {
      // A target inside a workspace folder would be copied along with it and mixed with live files.
      throw new ApiError('backup-target-not-folder', 'the backup target may not be inside the data directory, except under the backup folder');
    }
  }

  /** The test fault: a write to the target fails like a full or read-only disk. */
  private beforeTargetWrite = (): void => {
    if (!this.fault) return;
    const err = new Error(this.fault === 'enospc' ? 'ENOSPC: no space left on device (test fault)' : 'EACCES: permission denied (test fault)') as NodeJS.ErrnoException;
    err.code = this.fault.toUpperCase();
    throw err;
  };

  // --- listing ---------------------------------------------------------------------------------

  /** The backups of `scope` in `dir`, newest first. Files whose header cannot be read are left out. */
  async listBackups(scope: string, dir = this.target(scope).dir): Promise<BackupFile[]> {
    if (!existsSync(dir)) return [];
    const out: BackupFile[] = [];
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    for (const name of names) {
      const m = BACKUP_NAME.exec(name);
      if (!m || m[1] !== scope) continue;
      const file = path.join(dir, name);
      try {
        const h = await readBackupHeader(file);
        if (h.meta.kind === 'attachment') continue;
        out.push({
          name,
          kind: h.meta.kind,
          workspaceId: h.meta.workspaceId ?? null,
          createdAt: h.meta.createdAt ?? fromStamp(m[2] ?? ''),
          size: fileSize(file),
          schemaVersion: h.meta.schemaVersion ?? 0,
          appVersion: h.meta.appVersion ?? '',
          verification: h.meta.verification ?? null,
          ownKey: this.keys.opens(h.keyCheck),
        });
      } catch {
        // Not a readable backup: not listed, and never removed by the retention.
      }
    }
    // Newest first: by time, then (a fixed test clock gives equal times) by the collision number of the name.
    const seq = (name: string) => Number(BACKUP_NAME.exec(name)?.[3] ?? '1');
    return out.sort((a, b) => (a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? 1 : -1) : seq(b.name) - seq(a.name)));
  }

  /** Pre-update and pre-restore snapshots next to the database of `scope`, newest first. */
  listSnapshots(scope: string): SnapshotFile[] {
    const dir = scope === 'instance' ? this.dataDir : this.workspaceFolder(scope);
    if (!dir || !existsSync(dir)) return [];
    const out: SnapshotFile[] = [];
    for (const s of listSnapshots(dir)) out.push({ name: s.name, kind: 'pre-update', createdAt: fromStamp(s.stamp), size: fileSize(path.join(dir, s.name)) });
    for (const name of readdirSync(dir)) {
      const m = RESTORE_SNAPSHOT_NAME.exec(name);
      if (!m) continue;
      if (scope === 'instance' ? !name.startsWith('pre-restore-instance-') : name.startsWith('pre-restore-instance-')) continue;
      out.push({ name, kind: 'pre-restore', createdAt: fromStamp(m[1] ?? ''), size: fileSize(path.join(dir, name)) });
    }
    return out.sort((a, b) => (a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? 1 : -1) : a.name < b.name ? 1 : -1));
  }

  private workspaceFolder(workspaceId: string): string | null {
    const dir = this.workspaces.registeredDir(workspaceId);
    return dir === undefined ? null : path.join(this.dataDir, dir);
  }

  /** The file of a backup of `scope` in its target, or a 404. */
  backupFile(scope: string, name: string): string {
    const m = BACKUP_NAME.exec(name);
    const file = path.join(this.target(scope).dir, name);
    if (!m || m[1] !== scope || !existsSync(file)) throw new ApiError('not-found', 'no such backup');
    return file;
  }

  // --- backup ----------------------------------------------------------------------------------

  private claim(scope: string): void {
    if (this.busy.has(scope)) throw new ApiError('backup-busy', 'a backup or restore of this database runs already');
    this.busy.add(scope);
  }

  /**
   * Backs up the database of `scope` (a workspace ID or `instance`) into its target. Resolves with
   * the new backup; on failure records the error code and throws it.
   */
  async backup(scope: string, trigger: JobResult['trigger']): Promise<BackupFile> {
    this.claim(scope);
    const startedAt = this.clock.now();
    let tmp: string | undefined;
    try {
      const { key, kdf } = await this.keys.writingKey(trigger);
      const target = this.target(scope);
      this.prepareTarget(target);
      const instance = scope === 'instance';
      const handle = instance ? undefined : this.workspaces.open(scope);
      const db = instance ? this.workspaces.instanceDb : (handle as NonNullable<typeof handle>).db;
      const tmpDir = path.join(this.dataDir, BACKUP_TMP_DIR);
      mkdirSync(tmpDir, { recursive: true });
      tmp = path.join(tmpDir, `${scope}-${randomBytes(8).toString('hex')}.db`);

      // 1. The copy and the source's row counts, in one synchronous step.
      vacuumInto(db, tmp);
      const sourceCounts = rowCounts(db);

      // 2. Verification of the copy.
      const ctx: Omit<InvariantContext, 'db'> = instance
        ? { kind: 'instance', dataDir: this.dataDir }
        : { kind: 'workspace', dataDir: this.dataDir, instanceDb: this.workspaces.instanceDb, workspaceId: scope, workspaceDir: handle?.dir ?? '' };
      const copy = new Database(tmp, { readonly: true, fileMustExist: true });
      let verification: NonNullable<BackupFile['verification']>;
      let schemaVersion: number;
      let hashes: string[] = [];
      try {
        const problems = integrityProblems(copy);
        const invariants = checkInvariants({ ...ctx, db: copy });
        problems.push(...invariants.violations.map((v) => `invariant ${v.invariant}`));
        const copyCounts = rowCounts(copy);
        let rows = 0;
        for (const [table, n] of sourceCounts) {
          rows += n;
          if (copyCounts.get(table) !== n) problems.push(`table ${table}: ${n} rows in the database, ${copyCounts.get(table) ?? 'none'} in the copy`);
        }
        if (copyCounts.size !== sourceCounts.size) problems.push('the copy has other tables than the database');
        if (problems.length > 0) {
          // IDs and table names only (spec § 11).
          this.logger.warn('backup copy failed its verification', { scope, problems: problems.slice(0, 10) });
          throw new ApiError('backup-verification-failed', 'the copy did not pass its verification; no backup was written');
        }
        verification = { integrity: 'ok', invariants: invariants.checked, tables: copyCounts.size, rows };
        schemaVersion = readStoredState(copy).version;
        if (!instance && copyCounts.has('attachment')) {
          hashes = copy.prepare("SELECT DISTINCT sha256 FROM attachment WHERE storage = 'copy' AND sha256 IS NOT NULL ORDER BY sha256").pluck().all() as string[];
        }
      } finally {
        copy.close();
      }

      // 3. The copied attachments, each file once (spec § 3 "incrementally (by sha256)").
      if (hashes.length > 0) {
        const filesDir = path.join(target.dir, 'files');
        try {
          mkdirSync(filesDir, { recursive: true });
        } catch (err) {
          throw targetError(err, 'backup') ?? err;
        }
        for (const sha of hashes) {
          const object = path.join(filesDir, `${attachmentObjectName(key, sha)}${ATTACHMENT_EXTENSION}`);
          if (existsSync(object)) continue;
          const source = storedFilePath(this.dataDir, handle?.dir ?? '', sha);
          if (!source) throw new ApiError('backup-verification-failed', 'an attachment file is missing');
          const partial = path.join(filesDir, `.${path.basename(object)}.partial`);
          try {
            await encryptFile(source, partial, key, kdf, { app: 'valmu', kind: 'attachment' }, { beforeWrite: this.beforeTargetWrite });
            renameSync(partial, object);
          } catch (err) {
            rmSync(partial, { force: true });
            throw targetError(err, 'backup') ?? err;
          }
        }
      }

      // 4. The database, encrypted under a temporary name, then renamed.
      const base = `valmu-${scope}-${stamp(startedAt)}`;
      let name = `${base}${BACKUP_EXTENSION}`;
      for (let n = 2; existsSync(path.join(target.dir, name)); n++) name = `${base}-${n}${BACKUP_EXTENSION}`;
      const final = path.join(target.dir, name);
      const partial = path.join(target.dir, `.${name}.partial`);
      const meta = {
        app: 'valmu' as const,
        kind: instance ? ('instance' as const) : ('workspace' as const),
        ...(instance ? {} : { workspaceId: scope }),
        createdAt: startedAt.toISOString(),
        appVersion: VERSION,
        schemaVersion,
        size: fileSize(tmp),
        verification,
      };
      try {
        await encryptFile(tmp, partial, key, kdf, meta, { beforeWrite: this.beforeTargetWrite });
        renameSync(partial, final);
      } catch (err) {
        rmSync(partial, { force: true });
        throw targetError(err, 'backup') ?? err;
      }

      // 5. Retention.
      const pruned = await this.prune(scope, target.dir);
      const oldCopies = await this.removeOldAttachmentCopies(scope, target.dir, new Set(hashes.map((sha) => `${attachmentObjectName(key, sha)}${ATTACHMENT_EXTENSION}`)));
      this.logger.info('backup written', { scope, file: name, bytes: fileSize(final), attachments: hashes.length, pruned: pruned.length, oldCopies });
      this.record({ job: 'backup', scope, trigger, startedAt: startedAt.toISOString(), finishedAt: this.clock.now().toISOString(), ok: true, error: null, file: name });
      const listed = (await this.listBackups(scope, target.dir)).find((b) => b.name === name);
      if (!listed) throw new Error('the new backup cannot be read back');
      return listed;
    } catch (err) {
      const code = err instanceof ApiError ? err.code : 'internal';
      if (code === 'internal') this.logger.error('backup failed', { scope, ...errorFields(err) });
      else this.logger.warn('backup failed', { scope, error: code });
      this.record({ job: 'backup', scope, trigger, startedAt: startedAt.toISOString(), finishedAt: this.clock.now().toISOString(), ok: false, error: code, file: null });
      throw err;
    } finally {
      if (tmp) rmSync(tmp, { force: true, maxRetries: 3, retryDelay: 50 });
      this.busy.delete(scope);
    }
  }

  /**
   * Keeps the newest {@link BACKUPS_KEPT} backups of `scope` in `dir`. The newest verified backup is
   * never removed, whatever else the list says. Unreadable files are not touched.
   */
  async prune(scope: string, dir: string): Promise<string[]> {
    const all = await this.listBackups(scope, dir);
    const newestVerified = all.find((b) => b.verification !== null)?.name;
    const remove = all.slice(BACKUPS_KEPT).filter((b) => b.name !== newestVerified);
    for (const b of remove) rmSync(path.join(dir, b.name), { force: true });
    return remove.map((b) => b.name);
  }

  /**
   * Removes the attachment copies in `dir` that were written with an earlier key of this install, once
   * no backup in the folder names that key (T-069 O4). Nothing is removed when the header of any
   * backup there cannot be read, or while another database is backed up: its backup may name the key
   * only when it is finished. A key this install never had is another install's: not touched.
   * `current`: names written with the key in use, not read again. Returns the number removed.
   */
  private async removeOldAttachmentCopies(scope: string, dir: string, current: ReadonlySet<string>): Promise<number> {
    const meta = this.keys.meta();
    const filesDir = path.join(dir, 'files');
    const old = new Set((meta?.previous ?? []).map((k) => k.keyCheck).filter((k) => k !== meta?.keyCheck));
    const othersRun = () => [...this.busy].some((s) => s !== scope);
    if (old.size === 0 || !existsSync(filesDir) || othersRun()) return 0;
    let removed = 0;
    try {
      const candidates: { file: string; keyCheck: string }[] = [];
      for (const name of readdirSync(filesDir)) {
        if (!name.endsWith(ATTACHMENT_EXTENSION) || name.startsWith('.') || current.has(name)) continue;
        const file = path.join(filesDir, name);
        const header = await readBackupHeader(file).catch(() => null);
        if (header?.meta.kind === 'attachment' && old.has(header.keyCheck)) candidates.push({ file, keyCheck: header.keyCheck });
      }
      if (candidates.length === 0) return 0;
      const used = new Set<string>();
      for (const name of readdirSync(dir)) {
        // Any backup file, also a renamed copy.
        if (name.toLowerCase().endsWith(BACKUP_EXTENSION)) used.add((await readBackupHeader(path.join(dir, name))).keyCheck);
      }
      if (othersRun()) return 0;
      for (const c of candidates) {
        if (used.has(c.keyCheck)) continue;
        rmSync(c.file, { force: true });
        removed++;
      }
    } catch (err) {
      // The backup itself is written; the copies stay until a later run.
      this.logger.warn('old attachment copies not removed', { scope, ...errorFields(err) });
    }
    return removed;
  }

  // --- the passphrase (T-069) --------------------------------------------------------------------

  /** `instance` and every registered workspace. */
  private scopes(): string[] {
    return this.workspaces.databaseStates().map((d) => d.id);
  }

  /** The newest backup file of `scope` by its name, so that one with an unreadable header is found too. */
  private newestBackup(scope: string): { file: string; createdAt: string } | null {
    const { dir } = this.target(scope);
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return null;
    }
    const found = names
      .flatMap((name) => {
        const m = BACKUP_NAME.exec(name);
        return m && m[1] === scope ? [{ file: path.join(dir, name), createdAt: fromStamp(m[2] ?? ''), seq: Number(m[3] ?? '1') }] : [];
      })
      .sort((a, b) => (a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? 1 : -1) : b.seq - a.seq))[0];
    return found ?? null;
  }

  /** The keys named by the backups of `scope`, newest first. */
  private async keysInFolder(scope: string): Promise<KeyParams[]> {
    const { dir } = this.target(scope);
    const out: KeyParams[] = [];
    for (const b of await this.listBackups(scope, dir)) {
      const header = await readBackupHeader(path.join(dir, b.name)).catch(() => null);
      if (header) out.push({ kdf: header.kdf, keyCheck: header.keyCheck });
    }
    return out;
  }

  /**
   * Checks `passphrase` against the newest backup of every database: the key is derived from what was
   * typed, never taken from memory, and the whole file is decrypted into `.backup-tmp/`, so every
   * authentication tag is verified; the copy is removed at once. Changes no key, backup or database.
   */
  async checkPassphrase(passphrase: string): Promise<CheckPassphraseResponse> {
    if (this.checking) throw new ApiError('backup-busy', 'a check of the passphrase runs already');
    this.checking = true;
    const tmpDir = path.join(this.dataDir, BACKUP_TMP_DIR);
    const tmp = path.join(tmpDir, `check-${randomBytes(8).toString('hex')}.db`);
    try {
      const meta = this.keys.meta();
      const scopes = this.scopes();
      const own: KeyParams[] = meta ? [meta, ...(meta.previous ?? [])] : [];
      const foreign: KeyParams[] = [];
      for (const scope of scopes) {
        for (const k of await this.keysInFolder(scope)) {
          if (foreign.length < CHECK_FOREIGN_KEYS && ![...own, ...foreign].some((x) => x.keyCheck === k.keyCheck)) foreign.push(k);
        }
      }
      const fits = new Map((await this.keys.match(passphrase, [...own, ...foreign])).map((f) => [f.keyCheck, f.key]));
      const backups: CheckPassphraseResponse['backups'] = [];
      for (const scope of scopes) {
        const newest = this.newestBackup(scope);
        if (!newest) {
          backups.push({ scope, createdAt: null, result: 'none' });
          continue;
        }
        let result: CheckPassphraseResponse['backups'][number]['result'] = 'ok';
        try {
          mkdirSync(tmpDir, { recursive: true });
          await decryptFile(newest.file, tmp, (header) => {
            const key = fits.get(header.keyCheck);
            if (!key) throw new BackupFormatError('wrong-key', 'the backup has another passphrase');
            return key;
          });
        } catch (err) {
          if (!(err instanceof BackupFormatError)) throw targetError(err, 'backup') ?? err;
          result = err.code === 'wrong-key' ? 'other-passphrase' : 'damaged';
        } finally {
          rmSync(tmp, { force: true, maxRetries: 3, retryDelay: 50 });
        }
        backups.push({ scope, createdAt: newest.createdAt, result });
      }
      return { passphrase: meta && fits.has(meta.keyCheck) ? 'current' : 'older', backups };
    } finally {
      this.checking = false;
    }
  }

  /** After a change of the key: a new backup of every database that is open. Never throws; a failure is in its result and in the job log. */
  async backupAll(): Promise<KeyBackupResult[]> {
    const out: KeyBackupResult[] = [];
    for (const scope of ['instance', ...this.workspaces.openWorkspaces().map((w) => w.id)]) {
      // A job that started before the change finishes with the old key first.
      for (let waited = 0; this.busy.has(scope) && waited < BUSY_WAIT_MS; waited += 100) await new Promise((r) => setTimeout(r, 100));
      try {
        await this.backup(scope, 'manual');
        out.push({ scope, ok: true, error: null });
      } catch (err) {
        out.push({ scope, ok: false, error: err instanceof ApiError ? err.code : 'internal' });
      }
    }
    return out;
  }

  // --- uploads ---------------------------------------------------------------------------------

  /** Keeps an uploaded file (already written to `file` inside the data directory) after its header is checked. */
  async acceptUpload(file: string): Promise<{ id: string; header: BackupHeader }> {
    let header: BackupHeader;
    try {
      header = await readBackupHeader(file);
    } catch (err) {
      rmSync(file, { force: true });
      throw formatError(err);
    }
    if (header.meta.kind === 'attachment') {
      rmSync(file, { force: true });
      throw new ApiError('backup-invalid', 'the file is an attachment of a backup, not a backup');
    }
    const id = randomBytes(16).toString('hex');
    this.uploads.set(id, { file, header });
    return { id, header };
  }

  uploadDir(): string {
    const dir = path.join(this.dataDir, RESTORE_TMP_DIR);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  ownKey(header: BackupHeader): boolean {
    return this.keys.opens(header.keyCheck);
  }

  // --- restore ---------------------------------------------------------------------------------

  /** The backup file a restore request names, its header, and the folder of its attachment objects. */
  private async source(scope: string, request: BackupRestoreRequest): Promise<{ file: string; header: BackupHeader; objectsDir: string; uploadId?: string }> {
    if (request.upload !== undefined) {
      const upload = this.uploads.get(request.upload);
      if (!upload) throw new ApiError('not-found', 'no such upload; upload the file again');
      return { file: upload.file, header: upload.header, objectsDir: request.dir ?? this.target(scope).dir, uploadId: request.upload };
    }
    const dir = request.dir ?? this.target(scope).dir;
    const name = request.file ?? '';
    const m = BACKUP_NAME.exec(name);
    const file = path.join(dir, name);
    if (!m || m[1] !== scope || !existsSync(file)) throw new ApiError('not-found', 'no such backup');
    try {
      return { file, header: await readBackupHeader(file), objectsDir: dir };
    } catch (err) {
      throw formatError(err);
    }
  }

  /**
   * Spec § 6 "Restore (snapshots the current state first, then verifies)" for one workspace.
   * `intoEmpty` (T-039, the restore of the first-start screen): only a workspace whose database file
   * is not there may be restored; checked before anything is written and again right before the swap.
   */
  async restoreWorkspace(workspaceId: string, request: BackupRestoreRequest, options: { intoEmpty?: boolean } = {}): Promise<BackupRestoreResponse> {
    const dir = this.workspaces.registeredDir(workspaceId);
    if (dir === undefined) throw new ApiError('not-found', 'no such workspace');
    const assertEmpty = (): void => {
      if (!options.intoEmpty) return;
      const file = path.join(this.dataDir, dir, WORKSPACE_DB_FILE);
      if (this.workspaces.openIfPresent(workspaceId) || [file, `${file}-wal`, `${file}-journal`].some((f) => existsSync(f))) {
        throw new ApiError('workspace-file-exists', 'the workspace has a database file; this restore never overwrites one');
      }
    };
    assertEmpty();
    this.claim(workspaceId);
    const startedAt = this.clock.now();
    let stage: string | undefined;
    let fileName: string | null = null;
    let uploadId: string | undefined;
    try {
      // Writes are refused from here on; requests that were writing finish first.
      this.workspaces.setBusy(workspaceId, true);
      await this.workspaces.waitForWrites(workspaceId, 30_000);
      const src = await this.source(workspaceId, request);
      uploadId = src.uploadId;
      fileName = request.file ?? null;
      const meta = src.header.meta;
      if (meta.kind !== 'workspace') throw new ApiError('backup-invalid', 'the file is not a workspace backup');
      if (meta.workspaceId !== workspaceId) throw new ApiError('backup-wrong-workspace', 'the backup belongs to another workspace');
      if ((meta.schemaVersion ?? 0) > SCHEMA_VERSION.workspace) throw new ApiError('backup-newer', 'the backup was written by a newer version of the app');
      let key: Buffer;
      try {
        key = await this.keys.readingKey(src.header, request.passphrase);
      } catch (err) {
        throw formatError(err);
      }

      // 1. The snapshot of the current state.
      const live = this.workspaces.openIfPresent(workspaceId);
      const snapshot = live ? this.snapshotBeforeRestore(live.db, path.join(this.dataDir, dir), false) : null;

      // 2. Decrypt into a temporary folder inside the data directory.
      stage = path.join(this.dataDir, RESTORE_TMP_DIR, `restore-${randomBytes(8).toString('hex')}`);
      const stagedFolder = path.join(stage, dir);
      const stagedFiles = path.join(stagedFolder, ATTACHMENT_DIR);
      mkdirSync(stagedFiles, { recursive: true });
      const stagedDb = path.join(stagedFolder, WORKSPACE_DB_FILE);
      try {
        await decryptFile(src.file, `${stagedDb}.part`, () => key);
      } catch (err) {
        throw formatError(err);
      }
      renameSync(`${stagedDb}.part`, stagedDb);

      // 3. The attachment files the backup needs: from the live folder, else from the backup's objects.
      const reader = new Database(stagedDb, { readonly: true, fileMustExist: true });
      let hashes: string[] = [];
      try {
        if (listTables(reader).some((t) => t.name === 'attachment')) {
          hashes = reader.prepare("SELECT DISTINCT sha256 FROM attachment WHERE storage = 'copy' AND sha256 IS NOT NULL ORDER BY sha256").pluck().all() as string[];
        }
      } finally {
        reader.close();
      }
      for (const sha of hashes) {
        const target = path.join(stagedFiles, sha);
        const liveFile = storedFilePath(this.dataDir, dir, sha);
        if (liveFile && hashFile(liveFile) === sha) {
          try {
            linkSync(liveFile, target);
          } catch {
            copyFileSync(liveFile, target);
          }
          continue;
        }
        const object = path.join(src.objectsDir, 'files', `${attachmentObjectName(key, sha)}${ATTACHMENT_EXTENSION}`);
        if (!existsSync(object)) throw new ApiError('backup-verification-failed', 'an attachment file of the backup is missing from its backup folder');
        try {
          await decryptFile(object, `${target}.part`, () => key);
        } catch (err) {
          throw formatError(err);
        }
        if (hashFile(`${target}.part`) !== sha) throw new ApiError('backup-damaged', 'an attachment file of the backup has another SHA-256');
        renameSync(`${target}.part`, target);
      }

      // 4. Migrate an older copy (with the update safeguards), then verify it.
      const ctx = { dataDir: stage, instanceDb: this.workspaces.instanceDb, workspaceId, workspaceDir: dir };
      const upgraded = upgradeDatabase(stagedDb, { kind: 'workspace', now: () => this.clock.now(), context: ctx });
      try {
        if (upgraded.status === 'failed') throw new ApiError('backup-verification-failed', 'the backup could not be brought to the current schema');
        const problems = integrityProblems(upgraded.db);
        const invariants = checkInvariants({ kind: 'workspace', db: upgraded.db, ...ctx });
        problems.push(...invariants.violations.map((v) => `invariant ${v.invariant}`));
        if (problems.length > 0) {
          this.logger.warn('restore copy failed its verification', { scope: workspaceId, problems: problems.slice(0, 10) });
          throw new ApiError('backup-verification-failed', 'the restored copy did not pass its verification; nothing was changed');
        }
      } finally {
        upgraded.db.close();
      }
      removeSidecarFiles(stagedDb);

      // 5. The swap, in one synchronous step.
      assertEmpty();
      this.workspaces.swapInDatabase(workspaceId, stagedDb, stagedFiles, snapshot);
      this.logger.info('workspace restored', { scope: workspaceId, file: fileName, snapshot: snapshot ? path.basename(snapshot) : null });
      this.record({ job: 'restore', scope: workspaceId, trigger: 'manual', startedAt: startedAt.toISOString(), finishedAt: this.clock.now().toISOString(), ok: true, error: null, file: fileName });
      return { kind: 'workspace', workspaceId, snapshot: snapshot ? path.basename(snapshot) : null, restartRequired: false };
    } catch (err) {
      const code = err instanceof ApiError ? err.code : 'internal';
      if (code === 'internal') this.logger.error('restore failed', { scope: workspaceId, ...errorFields(err) });
      else this.logger.warn('restore failed', { scope: workspaceId, error: code });
      this.record({ job: 'restore', scope: workspaceId, trigger: 'manual', startedAt: startedAt.toISOString(), finishedAt: this.clock.now().toISOString(), ok: false, error: code, file: fileName });
      throw err;
    } finally {
      if (stage) rmSync(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      if (uploadId) this.dropUpload(uploadId);
      this.workspaces.setBusy(workspaceId, false);
      this.busy.delete(workspaceId);
    }
  }

  private dropUpload(id: string): void {
    const u = this.uploads.get(id);
    if (u) rmSync(u.file, { force: true });
    this.uploads.delete(id);
  }

  /** `VACUUM INTO pre-restore-<time>.db` next to the database, checked with `integrity_check`; keeps the newest 10. */
  snapshotBeforeRestore(db: Db, dir: string, instance: boolean): string {
    const base = `pre-restore-${instance ? 'instance-' : ''}${stamp(this.clock.now())}`;
    let file = path.join(dir, `${base}.db`);
    for (let n = 2; existsSync(file); n++) file = path.join(dir, `${base}-${n}.db`);
    vacuumInto(db, file);
    const check = new Database(file, { readonly: true, fileMustExist: true });
    try {
      const problems = integrityProblems(check);
      if (problems.length > 0) throw new Error('the pre-restore snapshot fails integrity_check');
    } finally {
      check.close();
    }
    pruneRestoreSnapshots(dir, instance);
    return file;
  }

  /**
   * Stages a restore of the instance database: decrypted and verified into `restore-pending/`; the
   * next start snapshots the current instance database and puts this one in its place.
   */
  async stageInstanceRestore(request: BackupRestoreRequest): Promise<BackupRestoreResponse> {
    this.claim('instance');
    const startedAt = this.clock.now();
    let uploadId: string | undefined;
    const pending = path.join(this.dataDir, PENDING_RESTORE_DIR);
    try {
      const src = await this.source('instance', request);
      uploadId = src.uploadId;
      if (src.header.meta.kind !== 'instance') throw new ApiError('backup-invalid', 'the file is not a backup of the instance database');
      if ((src.header.meta.schemaVersion ?? 0) > SCHEMA_VERSION.instance) throw new ApiError('backup-newer', 'the backup was written by a newer version of the app');
      let key: Buffer;
      try {
        key = await this.keys.readingKey(src.header, request.passphrase);
      } catch (err) {
        throw formatError(err);
      }
      rmSync(pending, { recursive: true, force: true });
      mkdirSync(pending, { recursive: true });
      const staged = path.join(pending, INSTANCE_DB_FILE);
      try {
        await decryptFile(src.file, `${staged}.part`, () => key);
      } catch (err) {
        throw formatError(err);
      }
      const check = new Database(`${staged}.part`, { readonly: true, fileMustExist: true });
      try {
        // Without the data directory: the workspaces it names may not be restored yet.
        const problems = integrityProblems(check);
        problems.push(...checkInvariants({ kind: 'instance', db: check }).violations.map((v) => `invariant ${v.invariant}`));
        if (problems.length > 0) throw new ApiError('backup-verification-failed', 'the instance backup did not pass its verification');
      } finally {
        check.close();
      }
      renameSync(`${staged}.part`, staged);
      // Written last: a start applies only a complete stage.
      writeFileSync(path.join(pending, 'manifest.json'), `${JSON.stringify({ stagedAt: startedAt.toISOString(), file: request.file ?? null })}\n`);
      this.logger.info('instance restore staged', { file: request.file ?? null });
      this.record({ job: 'restore', scope: 'instance', trigger: 'manual', startedAt: startedAt.toISOString(), finishedAt: this.clock.now().toISOString(), ok: true, error: null, file: request.file ?? null });
      return { kind: 'instance', workspaceId: null, snapshot: null, restartRequired: true };
    } catch (err) {
      rmSync(pending, { recursive: true, force: true });
      const code = err instanceof ApiError ? err.code : 'internal';
      if (code === 'internal') this.logger.error('restore failed', { scope: 'instance', ...errorFields(err) });
      else this.logger.warn('restore failed', { scope: 'instance', error: code });
      this.record({ job: 'restore', scope: 'instance', trigger: 'manual', startedAt: startedAt.toISOString(), finishedAt: this.clock.now().toISOString(), ok: false, error: code, file: request.file ?? null });
      throw err;
    } finally {
      if (uploadId) this.dropUpload(uploadId);
      this.busy.delete('instance');
    }
  }

  restartRequired(): boolean {
    return existsSync(path.join(this.dataDir, PENDING_RESTORE_DIR, 'manifest.json'));
  }

  // --- export ----------------------------------------------------------------------------------

  async export(workspaceId: string, trigger: JobResult['trigger']): Promise<{ result: JobResult; files: number; synced: boolean }> {
    const startedAt = this.clock.now();
    const finish = (ok: boolean, error: string | null): JobResult => {
      const result: JobResult = { job: 'export', scope: workspaceId, trigger, startedAt: startedAt.toISOString(), finishedAt: this.clock.now().toISOString(), ok, error, file: null };
      this.record(result);
      return result;
    };
    try {
      const target = this.exportTarget(workspaceId);
      if (!target?.exists) throw new ApiError('export-target-missing', 'the export folder is not set or does not exist');
      if (isSameOrInside(target.dir, this.dataDir) || isSameOrInside(this.dataDir, target.dir)) {
        throw new ApiError('export-target-not-writable', 'the export folder may not be the data directory, inside it or around it');
      }
      const handle = this.workspaces.open(workspaceId);
      let files: string[];
      try {
        this.beforeTargetWrite();
        files = exportWorkspace(handle.db, this.dataDir, handle.dir, workspaceId, target.dir, startedAt).files;
      } catch (err) {
        throw targetError(err, 'export') ?? err;
      }
      this.logger.info('export written', { scope: workspaceId, files: files.length, synced: target.synced });
      return { result: finish(true, null), files: files.length, synced: target.synced };
    } catch (err) {
      const code = err instanceof ApiError ? err.code : 'internal';
      if (code === 'internal') this.logger.error('export failed', { scope: workspaceId, ...errorFields(err) });
      else this.logger.warn('export failed', { scope: workspaceId, error: code });
      finish(false, code);
      throw err;
    }
  }

  // --- the nightly jobs ------------------------------------------------------------------------

  /** The scheduled jobs: a backup of the instance database and of each workspace; the export of each workspace that has it on. */
  scheduledJobs(): ScheduledJob[] {
    const lastOk = (job: JobResult['job'], scope: string) => () => {
      const r = this.lastResult(job, scope);
      // The newest successful run in the job log; a failure does not count.
      return r?.ok ? new Date(r.startedAt) : this.lastSuccessFromLog(job, scope);
    };
    const quiet = (p: Promise<unknown>) => p.catch(() => undefined);
    const jobs: ScheduledJob[] = [
      { key: 'backup:instance', timeZone: DEFAULT_TIME_ZONE, lastSuccess: lastOk('backup', 'instance'), run: () => quiet(this.backup('instance', 'scheduled')) },
    ];
    for (const w of this.workspaces.openWorkspaces()) {
      let timeZone = DEFAULT_TIME_ZONE;
      try {
        timeZone = readSettings(w.db).timeZone;
      } catch {
        // A file without settings keeps the default zone.
      }
      jobs.push({ key: `backup:${w.id}`, timeZone, lastSuccess: lastOk('backup', w.id), run: () => quiet(this.backup(w.id, 'scheduled')) });
      if (readBackupSettings(w.db).exportEnabled) {
        jobs.push({ key: `export:${w.id}`, timeZone, lastSuccess: lastOk('export', w.id), run: () => quiet(this.export(w.id, 'scheduled')) });
      }
    }
    return jobs;
  }

  private readonly successes = new Map<string, Date>();

  private lastSuccessFromLog(job: string, scope: string): Date | null {
    const key = `${job}:${scope}`;
    if (this.successes.has(key)) return this.successes.get(key) ?? null;
    let newest: Date | null = null;
    try {
      for (const line of readFileSync(this.jobLog, 'utf8').split('\n')) {
        if (!line.includes(`"scope":"${scope}"`)) continue;
        try {
          const r = JSON.parse(line) as JobResult;
          if (r.job === job && r.ok && (!newest || new Date(r.startedAt) > newest)) newest = new Date(r.startedAt);
        } catch {
          // ignored
        }
      }
    } catch {
      newest = null;
    }
    if (newest) this.successes.set(key, newest);
    return newest;
  }
}

/** The backup and export columns of the settings row (workspace schema 12). */
export function readBackupSettings(db: Db): BackupSettings {
  const row = db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get() as
    | { backup_dir?: string | null; export_dir?: string | null; export_enabled?: number; version: number }
    | undefined;
  return {
    backupDir: row?.backup_dir ?? null,
    exportDir: row?.export_dir ?? null,
    exportEnabled: row?.export_enabled === 1,
    version: row?.version ?? 1,
  };
}

function pruneRestoreSnapshots(dir: string, instance: boolean): void {
  const names = readdirSync(dir)
    .filter((n) => RESTORE_SNAPSHOT_NAME.test(n) && n.startsWith('pre-restore-instance-') === instance)
    .sort();
  for (const n of names.slice(0, Math.max(0, names.length - RESTORE_SNAPSHOTS_KEPT))) rmSync(path.join(dir, n), { force: true });
}

/**
 * Applies a staged restore of the instance database (`stageInstanceRestore`) at start, before any
 * database is opened; the caller holds the instance lock. The current instance database is kept as a
 * `pre-restore-instance-<time>.db` snapshot. An incomplete stage (no manifest) is removed.
 */
export function applyPendingRestore(dataDir: string, now: Date, log: Logger): boolean {
  const pending = path.join(dataDir, PENDING_RESTORE_DIR);
  if (!existsSync(pending)) return false;
  const manifest = path.join(pending, 'manifest.json');
  const staged = path.join(pending, INSTANCE_DB_FILE);
  if (!existsSync(manifest) || !existsSync(staged)) {
    rmSync(pending, { recursive: true, force: true });
    log.warn('incomplete instance restore removed');
    return false;
  }
  const live = path.join(dataDir, INSTANCE_DB_FILE);
  let snapshot: string | null = null;
  if (existsSync(live)) {
    const db = new Database(live);
    try {
      const base = `pre-restore-instance-${stamp(now)}`;
      snapshot = path.join(dataDir, `${base}.db`);
      for (let n = 2; existsSync(snapshot); n++) snapshot = path.join(dataDir, `${base}-${n}.db`);
      db.exec(`VACUUM INTO ${literal(snapshot)}`);
    } finally {
      db.close();
    }
    pruneRestoreSnapshots(dataDir, true);
  }
  removeSidecarFiles(live);
  renameSync(staged, live);
  rmSync(pending, { recursive: true, force: true });
  log.info('instance database restored', { snapshot: snapshot ? path.basename(snapshot) : null });
  return true;
}

