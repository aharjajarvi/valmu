// The restore on the first-start screen (task T-039, spec § 12.4, § 3.1). A new machine, or a lost
// data directory: an empty install restores a whole backup set, the instance database first, then
// each workspace. Every restore step is the one of T-029 (`BackupService`): decrypt into a temporary
// folder with every tag verified, migrate an older copy, check every invariant, then swap. This
// module only chooses the backups, keeps the order, and remembers the step that was reached.
//
// A run, and what each step leaves when it fails:
//   1. A source: a folder of this machine that the user names (it and its direct subfolders are
//      read, nothing else), or files uploaded into `<data dir>/first-start-restore/uploads/`. Only
//      the unencrypted headers are read: what was found is shown before the passphrase is asked.
//      Only an empty install (no workspace registered) can start a run.
//   2. The instance database: checked with the passphrase and staged (`stageInstanceRestore`).
//      A failure leaves the install empty.
//   3. The restart: the staged instance database is applied by the next start, with the instance
//      lock held (`applyPendingRestore`). `main.ts` restarts the server inside its own process.
//   4. The backup key of the install (O5): set up from the same passphrase, as the key of the
//      restored instance backup: its KDF parameters, salt and key check go into `backup-key.json`,
//      so new backups share one master key with the restored ones; counted as confirmed. A failure
//      (other than a wrong passphrase) is recorded and leaves every restored database valid: the
//      user sets up backup encryption by hand.
//   5. Each workspace that the restored instance database registers: restored from its backup,
//      only while its database file is not there (`intoEmpty`). A failure keeps every database that
//      was restored and verified before it, and leaves this workspace without a file.
//   6. The end: the run's folder (its state and the uploads) is removed. Uploads are removed as soon
//      as every workspace is restored, too.
// The step reached is `state.json` in the run's folder, with no secret (the KDF parameters, salts
// and key checks of the chosen backups are their unencrypted header fields): a stop between steps (or a
// restart that the user does by hand) continues from it at the next start.
import { randomBytes } from 'node:crypto';
import { type Dirent, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  ATTACHMENT_OBJECT_NAME,
  type FirstStartPhase,
  type FirstStartRestoreState,
  type FirstStartRun,
  type FoundBackup,
  type FoundSet,
  SCHEMA_VERSION,
  type WorkspaceStep,
} from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import { isSameOrInside } from '../config.ts';
import { errorFields, type Logger } from '../logger.ts';
import type { WorkspaceService } from '../workspaces/service.ts';
import { readSettings } from '../workspaces/settings.ts';
import { type KdfParams, readBackupHeader } from './format.ts';
import { BACKUP_NAME, type BackupService, PENDING_RESTORE_DIR } from './service.ts';

/** The run's folder in the data directory: `state.json` and `uploads/`. */
export const FIRST_START_DIR = 'first-start-restore';
const STATE_FILE = 'state.json';
const UPLOADS = 'uploads';
const ATTACHMENT_OBJECT = ATTACHMENT_OBJECT_NAME;
/** Limits of a scan: a folder with more is not a backup folder. */
const MAX_SUBFOLDERS = 1000;
const MAX_CANDIDATES = 20_000;

/** A found backup and the folder it is in (that folder's `files/` holds its attachment objects). */
interface Chosen extends FoundBackup {
  dir: string;
  keyCheck: string;
  /** The KDF parameters and salt of the backup's key (its header); absent in a run stored before O5. */
  kdf?: KdfParams;
}

interface StoredRun {
  version: 1;
  source: { kind: 'folder'; dir: string } | { kind: 'upload' };
  phase: FirstStartPhase;
  instance: Chosen | null;
  workspaces: Chosen[];
  skipped: number;
  instanceStep: { state: 'pending' | 'staged' | 'applied' | 'failed'; error: string | null };
  /** Results of the workspace steps by workspace ID. */
  results: Record<string, { state: 'restored' | 'failed'; error: string | null }>;
  /** The backup key step (O5); absent in a run stored before it (then `pending`). */
  key?: { state: 'pending' | 'set-up' | 'failed'; error: string | null };
}

function errorCode(err: unknown): string {
  return err instanceof ApiError ? err.code : 'internal';
}

/** Newest first: by creation time, then by the collision number of the name. */
function newer(a: Chosen, b: Chosen): boolean {
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt;
  const seq = (n: string) => Number(BACKUP_NAME.exec(n)?.[3] ?? '1');
  return seq(a.name) > seq(b.name);
}

function strictlyInside(candidate: string, dir: string): boolean {
  const rel = path.relative(dir, candidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function list(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * The backups in `root` and in its direct subfolders (the layout of a backup root: `instance/` and
 * one folder per workspace). Symbolic links and junctions are not followed, and every folder read
 * is checked to be inside `root` by its real path. Only the unencrypted headers are read.
 */
export async function scanBackups(root: string): Promise<{ instance: Chosen | null; workspaces: Chosen[]; skipped: number }> {
  const folders = [root];
  for (const e of list(root)) {
    if (!e.isDirectory()) continue;
    if (folders.length > MAX_SUBFOLDERS) throw new ApiError('backup-folder-invalid', 'the folder has too many subfolders to be a backup folder');
    const sub = path.join(root, e.name);
    let real: string;
    try {
      real = realpathSync.native(sub);
    } catch {
      continue;
    }
    if (strictlyInside(real, root)) folders.push(real);
  }
  const candidates: { dir: string; name: string }[] = [];
  for (const dir of folders) {
    for (const e of list(dir)) {
      if (e.isFile() && BACKUP_NAME.test(e.name)) candidates.push({ dir, name: e.name });
      if (candidates.length > MAX_CANDIDATES) throw new ApiError('backup-folder-invalid', 'the folder has too many files to be a backup folder');
    }
  }
  const objects = new Map<string, number>();
  const attachmentsIn = (dir: string): number => {
    let n = objects.get(dir);
    if (n === undefined) {
      n = list(path.join(dir, 'files')).filter((e) => e.isFile() && ATTACHMENT_OBJECT.test(e.name)).length;
      objects.set(dir, n);
    }
    return n;
  };
  const newest = new Map<string, Chosen>();
  let skipped = 0;
  for (const c of candidates) {
    const scope = BACKUP_NAME.exec(c.name)?.[1] ?? '';
    const file = path.join(c.dir, c.name);
    try {
      const header = await readBackupHeader(file);
      const m = header.meta;
      const fits = scope === 'instance' ? m.kind === 'instance' : m.kind === 'workspace' && m.workspaceId === scope;
      if (!fits) {
        skipped++;
        continue;
      }
      const schemaVersion = m.schemaVersion ?? 0;
      const found: Chosen = {
        name: c.name,
        kind: m.kind === 'instance' ? 'instance' : 'workspace',
        workspaceId: m.kind === 'instance' ? null : scope,
        createdAt: m.createdAt ?? '',
        appVersion: m.appVersion ?? '',
        schemaVersion,
        size: statSync(file).size,
        verification: m.verification ?? null,
        newer: schemaVersion > (m.kind === 'instance' ? SCHEMA_VERSION.instance : SCHEMA_VERSION.workspace),
        attachments: attachmentsIn(c.dir),
        dir: c.dir,
        keyCheck: header.keyCheck,
        kdf: header.kdf,
      };
      const before = newest.get(scope);
      if (!before || newer(found, before)) newest.set(scope, found);
    } catch {
      skipped++;
    }
  }
  const instance = newest.get('instance') ?? null;
  newest.delete('instance');
  return { instance, workspaces: [...newest.values()].sort((a, b) => ((a.workspaceId ?? '') < (b.workspaceId ?? '') ? -1 : 1)), skipped };
}

function publicBackup(c: Chosen | null): FoundBackup | null {
  if (!c) return null;
  const { dir: _dir, keyCheck: _key, kdf: _kdf, ...rest } = c;
  return rest;
}

/**
 * True when the data directory holds a run past its source (read at start, before the databases are
 * open): a registered workspace without its file then waits for its restore; it is not a fault.
 */
export function restoreRunUnderWay(dataDir: string): boolean {
  try {
    const run = JSON.parse(readFileSync(path.join(dataDir, FIRST_START_DIR, STATE_FILE), 'utf8')) as Partial<StoredRun>;
    return run.version === 1 && run.phase !== undefined && run.phase !== 'chosen';
  } catch {
    return false;
  }
}

export interface FirstStartRestoreOptions {
  dataDir: string;
  backups: BackupService;
  workspaces: WorkspaceService;
  logger: Logger;
  /** Restarts the server inside its process (`main.ts`); undefined when this run mode cannot. */
  restart: (() => void) | undefined;
  /** Called after every change of the run (the screen refetches). */
  onChange?: () => void;
}

export class FirstStartRestore {
  private readonly dir: string;
  private readonly uploads: string;
  private readonly file: string;
  private run: StoredRun | null;
  private busy = false;

  constructor(private readonly options: FirstStartRestoreOptions) {
    this.dir = path.join(options.dataDir, FIRST_START_DIR);
    this.uploads = path.join(this.dir, UPLOADS);
    this.file = path.join(this.dir, STATE_FILE);
    this.run = this.load();
    this.advanceAfterStart();
  }

  // --- the stored step ---------------------------------------------------------------------------

  private load(): StoredRun | null {
    if (!existsSync(this.file)) {
      // Uploads without a state (a stop cut off the first upload): nothing refers to them.
      if (existsSync(this.dir)) rmSync(this.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      return null;
    }
    try {
      const run = JSON.parse(readFileSync(this.file, 'utf8')) as StoredRun;
      return run.version === 1 ? run : null;
    } catch {
      return null;
    }
  }

  private save(): void {
    if (!this.run) return;
    mkdirSync(this.dir, { recursive: true });
    const temp = `${this.file}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(temp, `${JSON.stringify(this.run, null, 2)}\n`);
    renameSync(temp, this.file);
    this.options.onChange?.();
  }

  /** Removes the run's folder: the stored step and every upload. */
  private drop(): void {
    this.run = null;
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    this.options.onChange?.();
  }

  private pendingStaged(): boolean {
    return existsSync(path.join(this.options.dataDir, PENDING_RESTORE_DIR, 'manifest.json'));
  }

  private registered(): string[] {
    return this.options.workspaces
      .databaseStates()
      .filter((d) => d.id !== 'instance')
      .map((d) => d.id);
  }

  /** At start: a staged instance database that the start applied moves the run on; a stale run is dropped. */
  private advanceAfterStart(): void {
    const run = this.run;
    if (!run) return;
    const empty = this.options.workspaces.isFirstStart();
    if (run.phase === 'chosen' && !empty) {
      this.options.logger.info('first-start restore dropped: the install is not empty');
      this.drop();
      return;
    }
    if (run.phase === 'instance-staged' && !this.pendingStaged()) {
      if (!empty) {
        run.phase = 'instance-applied';
        run.instanceStep = { state: 'applied', error: null };
        this.options.logger.info('first-start restore: instance database applied', { workspaces: this.registered().length });
      } else {
        // The stage is gone and nothing was applied: the install is still empty.
        run.phase = 'chosen';
        run.instanceStep = { state: 'failed', error: 'internal' };
        this.options.logger.warn('first-start restore: the staged instance database was not applied');
      }
      this.save();
    }
  }

  /** A workspace was created or registered: a run that only chose its source is over (the install is not empty). */
  workspaceAdded(): void {
    if (this.run?.phase === 'chosen' && !this.busy) {
      this.options.logger.info('first-start restore dropped: a workspace was created');
      this.drop();
    }
  }

  /** True while a run is under way past its source: the first start is not over (`/api/me` `firstStart`). */
  active(): boolean {
    return this.run !== null && (this.run.phase !== 'chosen' || this.busy);
  }

  /** Refuses creating or registering a workspace while a run restores (the instance database would replace it). */
  assertNoRun(): void {
    if (this.active()) throw new ApiError('restore-in-progress', 'a restore from a backup runs; finish or end it first');
  }

  // --- the state shown ---------------------------------------------------------------------------

  private steps(run: StoredRun): WorkspaceStep[] {
    const byId = new Map(run.workspaces.map((w) => [w.workspaceId ?? '', w]));
    const step = (id: string, state: WorkspaceStep['state'], backup: Chosen | null): WorkspaceStep => {
      const result = run.results[id];
      const open = this.options.workspaces.openIfPresent(id);
      let name: string | null = null;
      if (open) {
        try {
          name = readSettings(open.db).name;
        } catch {
          name = null;
        }
      }
      const shown = result?.state === 'restored' ? 'restored' : state === 'pending' && result?.state === 'failed' ? 'failed' : state;
      return { workspaceId: id, state: shown, error: shown === 'failed' ? (result?.error ?? null) : null, backup: publicBackup(backup), name };
    };
    if (run.phase !== 'instance-applied') return run.workspaces.map((w) => step(w.workspaceId ?? '', 'pending', w));
    const registered = this.registered();
    const out: WorkspaceStep[] = [];
    for (const id of registered) {
      const backup = byId.get(id) ?? null;
      const present = this.options.workspaces.openIfPresent(id) !== undefined;
      const state = run.results[id]?.state === 'restored' ? 'restored' : present ? 'exists' : backup ? 'pending' : 'no-backup';
      out.push(step(id, state, backup));
    }
    for (const w of run.workspaces) if (!registered.includes(w.workspaceId ?? '')) out.push(step(w.workspaceId ?? '', 'not-registered', w));
    return out;
  }

  state(): FirstStartRestoreState {
    const run = this.run;
    const restart = this.options.restart ? 'automatic' : 'manual';
    if (!run) return { offered: this.options.workspaces.isFirstStart(), restart, run: null };
    const chosen = [run.instance, ...run.workspaces].filter((c): c is Chosen => c !== null);
    const found: FoundSet = {
      instance: publicBackup(run.instance),
      workspaces: run.workspaces.map((w) => publicBackup(w) as FoundBackup),
      skipped: run.skipped,
      sameKey: new Set(chosen.map((c) => c.keyCheck)).size <= 1,
    };
    const body: FirstStartRun = {
      source: run.source,
      phase: run.phase,
      found,
      instance: run.instanceStep,
      workspaces: this.steps(run),
      key: run.key ?? { state: 'pending', error: null },
      uploadsKept: existsSync(this.uploads),
    };
    return { offered: true, restart, run: body };
  }

  // --- the source ----------------------------------------------------------------------------

  /** A source may be chosen on an empty install before the instance step, or after it for the workspaces still missing. */
  private assertSourceAllowed(): void {
    if (this.busy) throw new ApiError('backup-busy', 'a step of the restore runs already');
    const phase = this.run?.phase ?? 'chosen';
    if (phase === 'instance-staged') throw new ApiError('restore-step-order', 'the instance database waits for the restart');
    if (phase === 'chosen' && !this.options.workspaces.isFirstStart()) throw new ApiError('install-not-empty', 'the install has a workspace; a restore from the first-start screen needs an empty install');
  }

  private setSource(source: StoredRun['source'], scan: Awaited<ReturnType<typeof scanBackups>>): void {
    const run = this.run;
    if (run?.phase === 'instance-applied') {
      // The instance database is restored: the new source serves the workspaces that are still missing.
      run.source = source;
      run.workspaces = scan.workspaces;
      run.skipped = scan.skipped;
      for (const [id, r] of Object.entries(run.results)) if (r.state === 'failed') delete run.results[id];
    } else {
      this.run = {
        version: 1,
        source,
        phase: 'chosen',
        instance: scan.instance,
        workspaces: scan.workspaces,
        skipped: scan.skipped,
        instanceStep: { state: 'pending', error: null },
        results: {},
        key: { state: 'pending', error: null },
      };
    }
    this.save();
  }

  /**
   * A folder that the user named: resolved to its real path; refused when it is missing, not a
   * folder, or is the data directory, inside it or around it (a restore never reads live files).
   */
  async chooseFolder(dir: string): Promise<FirstStartRestoreState> {
    this.assertSourceAllowed();
    let real: string;
    try {
      real = realpathSync.native(path.resolve(dir));
      if (!statSync(real).isDirectory()) throw new Error('not a folder');
      readdirSync(real);
    } catch {
      throw new ApiError('backup-folder-invalid', 'the folder does not exist, is not a folder or cannot be read');
    }
    const dataDir = this.options.dataDir;
    if (isSameOrInside(real, dataDir) || isSameOrInside(dataDir, real)) {
      throw new ApiError('backup-folder-in-data-dir', 'the backup folder may not be the data directory, inside it or around it');
    }
    // A folder source replaces uploads of an earlier choice.
    rmSync(this.uploads, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    const scan = await scanBackups(real);
    this.setSource({ kind: 'folder', dir: real }, scan);
    this.options.logger.info('first-start restore: folder scanned', { instance: scan.instance !== null, workspaces: scan.workspaces.length, skipped: scan.skipped });
    return this.state();
  }

  /** Where an uploaded file goes, by its name; refused for any other name. */
  uploadTarget(name: string): { file: string; kind: 'backup' | 'attachment' } {
    this.assertSourceAllowed();
    if (BACKUP_NAME.test(name)) return { file: path.join(this.uploads, name), kind: 'backup' };
    if (ATTACHMENT_OBJECT.test(name)) return { file: path.join(this.uploads, 'files', name), kind: 'attachment' };
    throw new ApiError('invalid-input', 'the file is not a backup (.vbak) or an attachment of a backup (.venc)');
  }

  /** The folder an upload is written into first (inside the run's folder, so a stop leaves nothing elsewhere). */
  uploadPartDir(): string {
    mkdirSync(path.join(this.uploads, 'files'), { recursive: true });
    return this.uploads;
  }

  /**
   * Keeps an uploaded file, written to `part`, after its header is checked: a backup's header must
   * fit its name, an attachment object's must be an attachment's. Then the uploads are the source.
   */
  async acceptUpload(part: string, target: { file: string; kind: 'backup' | 'attachment' }): Promise<FirstStartRestoreState> {
    try {
      const header = await readBackupHeader(part);
      const scope = BACKUP_NAME.exec(path.basename(target.file))?.[1];
      const fits =
        target.kind === 'attachment'
          ? header.meta.kind === 'attachment'
          : scope === 'instance'
            ? header.meta.kind === 'instance'
            : header.meta.kind === 'workspace' && header.meta.workspaceId === scope;
      if (!fits) throw new ApiError('backup-invalid', 'the file does not fit its name');
    } catch (err) {
      rmSync(part, { force: true });
      if (err instanceof ApiError) throw err;
      throw new ApiError('backup-invalid', 'the file is not a backup of this app');
    }
    // A folder source of an earlier choice gives way to the uploads.
    if (this.run?.source.kind === 'folder' && this.run.phase === 'chosen') this.run = null;
    renameSync(part, target.file);
    const scan = await scanBackups(this.uploads);
    this.setSource({ kind: 'upload' }, scan);
    return this.state();
  }

  // --- the steps -------------------------------------------------------------------------------

  private async step<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy) throw new ApiError('backup-busy', 'a step of the restore runs already');
    this.busy = true;
    try {
      return await work();
    } finally {
      this.busy = false;
    }
  }

  /** Step 2: the instance database, checked with the passphrase and staged for the next start. */
  async restoreInstance(passphrase: string): Promise<FirstStartRestoreState> {
    return this.step(async () => {
      const run = this.run;
      if (run?.phase !== 'chosen') throw new ApiError('restore-step-order', 'choose a backup folder or upload the backup files first');
      if (!this.options.workspaces.isFirstStart()) throw new ApiError('install-not-empty', 'the install has a workspace; a restore from the first-start screen needs an empty install');
      if (!run.instance) throw new ApiError('no-instance-backup', 'the backups hold no backup of the instance database');
      try {
        await this.options.backups.stageInstanceRestore({ file: run.instance.name, dir: run.instance.dir, passphrase });
      } catch (err) {
        run.instanceStep = { state: 'failed', error: errorCode(err) };
        this.save();
        this.options.logger.warn('first-start restore: instance step failed; the install is still empty', { error: errorCode(err) });
        throw err;
      }
      run.phase = 'instance-staged';
      run.instanceStep = { state: 'staged', error: null };
      this.save();
      this.options.logger.info('first-start restore: instance database staged');
      return this.state();
    });
  }

  /** Step 3: the restart that applies the staged instance database. */
  requestRestart(): 'automatic' | 'manual' {
    if (this.run?.phase !== 'instance-staged' || !this.pendingStaged()) throw new ApiError('restore-step-order', 'no instance database waits for a restart');
    if (this.busy) throw new ApiError('backup-busy', 'a step of the restore runs already');
    const restart = this.options.restart;
    if (!restart) return 'manual';
    this.options.logger.info('first-start restore: restarting to apply the instance database');
    // After the answer is sent.
    setTimeout(restart, 150);
    return 'automatic';
  }

  /**
   * Step 4 (O5): the backup key of the install, from the passphrase that restores the set, after the
   * instance database is applied. The key is the one of the restored instance backup: the backup
   * the run always restores, whose passphrase the instance step checked. When the set was written
   * with several keys, a workspace backup with another key still opens with its own passphrase, and
   * every new backup uses the instance backup's key. A wrong passphrase (or the attempt limit) is
   * answered as everywhere and leaves the step `pending`; any other failure is recorded as `failed`,
   * and the databases restored before and after it stay valid.
   */
  async setUpKey(passphrase: string): Promise<FirstStartRestoreState> {
    return this.step(async () => {
      const run = this.run;
      if (run?.phase !== 'instance-applied') throw new ApiError('restore-step-order', 'the instance database is not restored yet');
      if (run.key?.state === 'set-up') throw new ApiError('restore-step-order', 'the backup key is set up already');
      const instance = run.instance;
      try {
        if (!instance) throw new ApiError('backup-key-missing', 'the run has no instance backup');
        const kdf = instance.kdf ?? (await readBackupHeader(path.join(instance.dir, instance.name)).catch(() => null))?.kdf;
        if (!kdf) throw new ApiError('backup-key-missing', 'the key parameters of the instance backup cannot be read');
        await this.options.backups.keys.adopt(passphrase, kdf, instance.keyCheck);
      } catch (err) {
        const code = errorCode(err);
        if (code === 'wrong-passphrase' || code === 'too-many-attempts') throw err;
        run.key = { state: 'failed', error: code };
        this.save();
        this.options.logger.warn('first-start restore: the backup key was not set up; the restored databases are kept', { error: code, ...(code === 'internal' ? errorFields(err) : {}) });
        return this.state();
      }
      run.key = { state: 'set-up', error: null };
      this.save();
      this.options.logger.info('first-start restore: backup key set up from the restore passphrase', { keystore: (await this.options.backups.keys.status()).keystore });
      return this.state();
    });
  }

  /** Step 5: one workspace of the restored instance, from its backup, only while its file is not there. */
  async restoreWorkspace(userId: string, workspaceId: string, passphrase: string): Promise<FirstStartRestoreState> {
    return this.step(async () => {
      const run = this.run;
      if (run?.phase !== 'instance-applied') throw new ApiError('restore-step-order', 'the instance database is not restored yet');
      const role = this.options.workspaces.membership(userId, workspaceId);
      if (!role) throw new ApiError('not-a-member', 'no such workspace for this user');
      if (role !== 'owner') throw new ApiError('forbidden-role', `this needs the role owner; the user is ${role}`);
      if (run.results[workspaceId]?.state === 'restored') throw new ApiError('workspace-file-exists', 'the workspace is restored already; this restore never overwrites it');
      const backup = run.workspaces.find((w) => w.workspaceId === workspaceId);
      if (!backup) throw new ApiError('not-found', 'the backups hold no backup of this workspace');
      try {
        await this.options.backups.restoreWorkspace(workspaceId, { workspaceId, file: backup.name, dir: backup.dir, passphrase }, { intoEmpty: true });
      } catch (err) {
        run.results[workspaceId] = { state: 'failed', error: errorCode(err) };
        this.save();
        this.options.logger.warn('first-start restore: workspace step failed; the databases restored before it are kept', { workspace: workspaceId, error: errorCode(err) });
        throw err;
      }
      run.results[workspaceId] = { state: 'restored', error: null };
      // Every workspace that has a backup is restored: the uploads are no longer needed.
      const steps = this.steps(run);
      if (run.source.kind === 'upload' && !steps.some((s) => s.state === 'pending' || s.state === 'failed')) {
        rmSync(this.uploads, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      }
      this.save();
      this.options.logger.info('first-start restore: workspace restored', { workspace: workspaceId });
      return this.state();
    });
  }

  /**
   * Step 6, or a cancel: ends the run and removes its folder. Before the instance database is
   * applied, a staged one is removed too: the install stays empty. Afterwards, every database that
   * was restored stays.
   */
  end(): 'empty' | 'kept' {
    if (this.busy) throw new ApiError('backup-busy', 'a step of the restore runs already');
    const run = this.run;
    const applied = run?.phase === 'instance-applied';
    if (!applied) {
      try {
        rmSync(path.join(this.options.dataDir, PENDING_RESTORE_DIR), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      } catch (err) {
        this.options.logger.warn('first-start restore: the staged instance database could not be removed', errorFields(err));
        throw err;
      }
    }
    this.drop();
    this.options.logger.info('first-start restore ended', { outcome: applied ? 'kept' : 'empty' });
    return applied ? 'kept' : 'empty';
  }
}
