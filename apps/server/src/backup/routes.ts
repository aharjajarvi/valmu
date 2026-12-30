// The HTTP routes of backups, restore, the export and the status screen (task T-029). The contract
// is packages/schema/src/backup-api.ts; docs/tasks/T-029.md (Design) lists the routes.
//
// The actions run under `/api/backup/` and not under `/api/w/:id/`: a backup or an export of a
// read-only workspace is allowed, and a restore must not count as a write of the workspace it
// replaces (the restore waits for the writes in flight). Each checks the membership itself: the
// owner of the workspace (spec § 3 "served only to the workspace owner").
import { randomBytes } from 'node:crypto';
import { existsSync, rmSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import {
  BACKUP_ENTITY,
  BACKUP_UPLOAD_PATH,
  type BackupSettings,
  type ExportResponse,
  type InstanceBackupStatus,
  INVARIANT_CHECK_PATH,
  type InvariantCheckResponse,
  type BackupRestoreResponse,
  BackupRestoreRequest,
  ChangeKeyRequest,
  CheckPassphraseRequest,
  ConfirmKeyRequest,
  type KeyChangeResponse,
  KeyStorageRequest,
  ResetKeyRequest,
  RunBackupRequest,
  RunExportRequest,
  SCHEMA_VERSION,
  SetUpKeyRequest,
  type SetUpKeyResponse,
  UnlockKeyRequest,
  UpdateBackupSettingsRequest,
  type UploadResponse,
  type WorkspaceBackupsResponse,
} from '@valmu/schema';
import type { Context, Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import { fileStream } from '../attachments/store.ts';
import { BUILD_KIND, VERSION } from '../build-info.ts';
import type { Clock } from '../clock.ts';
import { isSameOrInside } from '../config.ts';
import type { Db } from '../db/sqlite.ts';
import type { ChangeBus } from '../events.ts';
import { LOG_DIR_NAME } from '../log-files.ts';
import type { Logger } from '../logger.ts';
import { requireRole, WORKSPACE_ROUTE_PREFIX } from '../workspaces/routing.ts';
import type { WorkspaceService } from '../workspaces/service.ts';
import { readBackupSettings, UPLOAD_MAX_BYTES, type BackupService } from './service.ts';

export interface BackupRouteDeps {
  backups: BackupService;
  workspaces: WorkspaceService;
  clock: Clock;
  logger: Logger;
  bus: ChangeBus;
}

function size(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

/** The answer of a download: the encrypted file as it is on disk (spec § 3 "the same encrypted file as on disk"). */
function download(c: Context, file: string, name: string): Response {
  const bytes = size(file);
  return c.body(fileStream(file, bytes), 200, {
    'content-type': 'application/octet-stream',
    'content-length': String(bytes),
    'content-disposition': `attachment; filename="${name}"`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
}

/** Streams a request body into `file` (created); refuses with `file-too-large` past `max` bytes and removes the file on any failure. */
export async function saveBody(body: ReadableStream<Uint8Array> | null, file: string, max: number): Promise<number> {
  const out = await open(file, 'wx');
  let bytes = 0;
  try {
    if (body) {
      const reader = body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > max) {
          await reader.cancel().catch(() => undefined);
          throw new ApiError('file-too-large', 'the backup file is larger than the upload limit');
        }
        await out.write(value);
      }
    }
    await out.close();
    return bytes;
  } catch (err) {
    await out.close().catch(() => undefined);
    rmSync(file, { force: true });
    throw err;
  }
}

/** Changes the backup and export columns of the settings row, with the row's optimistic lock (as `updateSettings`). */
function updateBackupSettings(db: Db, patch: Omit<UpdateBackupSettingsRequest, 'expectedVersion'>, options: { userId: string; now: Date; expectedVersion: number }): { settings: BackupSettings; changed: boolean } {
  return db
    .transaction(() => {
      const before = readBackupSettings(db);
      if (before.version !== options.expectedVersion) {
        throw new ApiError('version-conflict', `the workspace settings are at version ${before.version}, the change was based on version ${options.expectedVersion}`, { current: before });
      }
      const next = {
        backup_dir: patch.backupDir === undefined ? before.backupDir : patch.backupDir,
        export_dir: patch.exportDir === undefined ? before.exportDir : patch.exportDir,
        export_enabled: (patch.exportEnabled === undefined ? before.exportEnabled : patch.exportEnabled) ? 1 : 0,
      };
      if (next.export_enabled === 1 && next.export_dir === null) throw new ApiError('invalid-input', 'the nightly export needs an export folder');
      if (next.backup_dir === before.backupDir && next.export_dir === before.exportDir && (next.export_enabled === 1) === before.exportEnabled) {
        return { settings: before, changed: false };
      }
      db.prepare(
        'UPDATE workspace_settings SET backup_dir = ?, export_dir = ?, export_enabled = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = 1',
      ).run(next.backup_dir, next.export_dir, next.export_enabled, options.now.toISOString(), options.userId);
      return { settings: readBackupSettings(db), changed: true };
    })
    .immediate();
}

export function registerBackupRoutes(app: Hono, deps: BackupRouteDeps): void {
  const { backups, workspaces, clock, logger, bus } = deps;
  const changed = (ids: string[]) => bus.publish({ entity: BACKUP_ENTITY, ids, op: 'update' });

  /** The owner of `workspaceId` (403 otherwise); a registered workspace whose file is missing counts. */
  const ownerOf = (c: Context, workspaceId: string): void => {
    const role = workspaces.membership(c.get('user').id, workspaceId);
    if (!role) throw new ApiError('not-a-member', 'no such workspace for this user');
    if (role !== 'owner') throw new ApiError('forbidden-role', `this needs the role owner; the user is ${role}`);
  };

  /** The key belongs to the install (`D-104`): its actions are for a user who owns every workspace of it. */
  const ownsInstall = (c: Context): boolean =>
    workspaces.databaseStates().every((d) => d.id === 'instance' || workspaces.membership(c.get('user').id, d.id) === 'owner');
  const assertOwnsInstall = (c: Context): void => {
    if (!ownsInstall(c)) throw new ApiError('forbidden-role', 'this needs the owner of every workspace of the install');
  };

  // --- the instance -----------------------------------------------------------------------------

  app.get('/api/backup/status', async (c) => {
    const health = workspaces.invariants();
    const body: InstanceBackupStatus = {
      key: await backups.keys.status(),
      keyActions: ownsInstall(c),
      backupRoot: backups.backupRoot,
      target: backups.target('instance'),
      backups: await backups.listBackups('instance'),
      snapshots: backups.listSnapshots('instance'),
      last: { backup: backups.lastResult('backup', 'instance'), restore: backups.lastResult('restore', 'instance') },
      app: { version: VERSION, build: BUILD_KIND },
      schemaVersion: SCHEMA_VERSION,
      databases: workspaces
        .databaseStates()
        .filter((d) => d.id === 'instance' || workspaces.membership(c.get('user').id, d.id) !== undefined)
        .map((d) => ({ id: d.id, size: size(d.file), state: d.state, failedStep: d.failedStep })),
      invariants: { ok: health.ok, checked: health.checked, checkedAt: health.checkedAt, source: health.source },
      lastRestoreCheck: null,
      logDir: path.join(backups.dataDir, LOG_DIR_NAME),
      restartRequired: backups.restartRequired(),
      warnings: await backups.warnings('instance'),
    };
    return c.json(body);
  });

  app.post('/api/backup/key', async (c) => {
    assertOwnsInstall(c);
    // The body is optional.
    const { passphrase: own } = (await c.req.text()) === '' ? {} : await parseBody(c, SetUpKeyRequest);
    const { passphrase } = await backups.keys.setUp(own);
    logger.info('backup key set up', { keystore: (await backups.keys.status()).keystore });
    changed(['instance']);
    const body: SetUpKeyResponse = { passphrase, key: await backups.keys.status() };
    return c.json(body, 201);
  });

  /** The answer once a new key is in use: every database is backed up with it now. */
  const keyReplaced = async (how: 'changed' | 'reset' | 'confirmed' | 'from-file'): Promise<KeyChangeResponse> => {
    logger.info('backup key replaced', { how });
    changed(['instance']);
    const results = await backups.backupAll();
    return { passphrase: null, change: null, backups: results, key: await backups.keys.status() };
  };

  // The user stored the passphrase shown once: backups may be written with it from now on.
  app.post('/api/backup/key/confirm', async (c) => {
    assertOwnsInstall(c);
    const { change } = (await c.req.text()) === '' ? {} : await parseBody(c, ConfirmKeyRequest);
    if (await backups.keys.confirm(change)) return c.json(await keyReplaced('confirmed'));
    logger.info('backup key confirmed');
    changed(['instance']);
    const body: KeyChangeResponse = { passphrase: null, change: null, backups: null, key: await backups.keys.status() };
    return c.json(body);
  });

  app.post('/api/backup/key/check', async (c) => {
    assertOwnsInstall(c);
    const { passphrase } = await parseBody(c, CheckPassphraseRequest);
    const result = await backups.checkPassphrase(passphrase);
    logger.info('backup passphrase checked', { fits: result.passphrase, results: result.backups.map((b) => b.result) });
    return c.json(result);
  });

  const replace = async (current: string | null, own: string | undefined): Promise<KeyChangeResponse> => {
    const { passphrase, change } = await backups.keys.replace(current, own);
    if (change === null) return keyReplaced(current === null ? 'reset' : 'changed');
    return { passphrase, change, backups: null, key: await backups.keys.status() };
  };

  app.post('/api/backup/key/change', async (c) => {
    assertOwnsInstall(c);
    const { current, passphrase } = await parseBody(c, ChangeKeyRequest);
    return c.json(await replace(current, passphrase));
  });

  app.post('/api/backup/key/reset', async (c) => {
    assertOwnsInstall(c);
    const { passphrase } = await parseBody(c, ResetKeyRequest);
    return c.json(await replace(null, passphrase));
  });

  // Docker: the passphrase file holds another passphrase than before.
  app.post('/api/backup/key/use-file', async (c) => {
    assertOwnsInstall(c);
    if (await backups.keys.useFile()) return c.json(await keyReplaced('from-file'));
    const body: KeyChangeResponse = { passphrase: null, change: null, backups: null, key: await backups.keys.status() };
    return c.json(body);
  });

  app.post('/api/backup/key/storage', async (c) => {
    assertOwnsInstall(c);
    const { storage } = await parseBody(c, KeyStorageRequest);
    await backups.keys.setStorage(storage);
    logger.info('backup key storage chosen', { storage });
    changed(['instance']);
    return c.json({ key: await backups.keys.status() });
  });

  // "Try again": one attempt at the keyring now.
  app.post('/api/backup/key/retry', async (c) => {
    assertOwnsInstall(c);
    await backups.keys.retry();
    changed(['instance']);
    return c.json({ key: await backups.keys.status() });
  });

  app.post('/api/backup/key/unlock', async (c) => {
    assertOwnsInstall(c);
    const { passphrase, remember } = await parseBody(c, UnlockKeyRequest);
    await backups.keys.unlock(passphrase, remember);
    logger.info('backup key unlocked');
    changed(['instance']);
    return c.json({ key: await backups.keys.status() });
  });

  app.post('/api/backup/run', async (c) => {
    const { scope } = await parseBody(c, RunBackupRequest);
    if (scope !== 'instance') ownerOf(c, scope);
    const backup = await backups.backup(scope, 'manual');
    return c.json({ backup }, 201);
  });

  app.post('/api/backup/export', async (c) => {
    const { workspaceId } = await parseBody(c, RunExportRequest);
    ownerOf(c, workspaceId);
    const body: ExportResponse = await backups.export(workspaceId, 'manual');
    return c.json(body, 201);
  });

  app.get('/api/backup/instance/:name', (c) => {
    const name = c.req.param('name');
    const file = backups.backupFile('instance', name);
    logger.info('backup downloaded', { scope: 'instance', file: name });
    return download(c, file, name);
  });

  app.post(BACKUP_UPLOAD_PATH, async (c) => {
    // Written inside the data directory (`.restore-tmp/`), never to its final place: the header is
    // checked now, every tag when it is restored.
    const file = path.join(backups.uploadDir(), `upload-${randomBytes(12).toString('hex')}.vbak`);
    const bytes = await saveBody(c.req.raw.body, file, UPLOAD_MAX_BYTES);
    const { id, header } = await backups.acceptUpload(file);
    await backups.keys.ready();
    const meta = header.meta;
    logger.info('backup uploaded', { kind: meta.kind, workspace: meta.workspaceId ?? null, bytes });
    const response: UploadResponse = {
      upload: {
        id,
        kind: meta.kind === 'instance' ? 'instance' : 'workspace',
        workspaceId: meta.workspaceId ?? null,
        createdAt: meta.createdAt ?? '',
        schemaVersion: meta.schemaVersion ?? 0,
        ownKey: backups.ownKey(header),
      },
    };
    return c.json(response, 201);
  });

  app.post('/api/backup/restore', async (c) => {
    const request = await parseBody(c, BackupRestoreRequest);
    let body: BackupRestoreResponse;
    if (request.workspaceId) {
      ownerOf(c, request.workspaceId);
      body = await backups.restoreWorkspace(request.workspaceId, request);
      bus.publish({ entity: 'workspace', ids: [request.workspaceId], op: 'update' });
    } else {
      body = await backups.stageInstanceRestore(request);
    }
    return c.json(body);
  });

  // O10 (`T-032` F14): run the invariants now.
  app.post(INVARIANT_CHECK_PATH, (c) => {
    const result = workspaces.recheckInvariants();
    logger.info('invariants checked', { ok: result.ok, checked: result.checked, violations: result.violations.length });
    const body: InvariantCheckResponse = result;
    return c.json(body);
  });

  // --- one workspace (owner) --------------------------------------------------------------------

  app.get(`${WORKSPACE_ROUTE_PREFIX}/backups`, requireRole('owner'), async (c) => {
    const w = c.get('workspace');
    // The list says which backups open without a passphrase.
    await backups.keys.ready();
    const state = workspaces.databaseStates().find((d) => d.id === w.id);
    const body: WorkspaceBackupsResponse = {
      settings: readBackupSettings(w.db),
      target: backups.target(w.id),
      exportTarget: backups.exportTarget(w.id),
      backups: await backups.listBackups(w.id),
      snapshots: backups.listSnapshots(w.id),
      last: { backup: backups.lastResult('backup', w.id), export: backups.lastResult('export', w.id), restore: backups.lastResult('restore', w.id) },
      database: { size: size(state?.file ?? ''), state: state?.state ?? 'ok', failedStep: state?.failedStep ?? null },
      busy: backups.isBusy(w.id),
      warnings: await backups.warnings(w.id),
    };
    return c.json(body);
  });

  app.get(`${WORKSPACE_ROUTE_PREFIX}/backups/:name`, requireRole('owner'), (c) => {
    const w = c.get('workspace');
    const name = c.req.param('name');
    const file = backups.backupFile(w.id, name);
    logger.info('backup downloaded', { scope: w.id, file: name });
    return download(c, file, name);
  });

  app.patch(`${WORKSPACE_ROUTE_PREFIX}/backup-settings`, requireRole('owner'), async (c) => {
    const { expectedVersion, ...patch } = await parseBody(c, UpdateBackupSettingsRequest);
    const w = c.get('workspace');
    for (const dir of [patch.backupDir, patch.exportDir]) {
      if (!dir) continue;
      // A target inside the data directory would be mixed with live files and copied with a workspace.
      if (isSameOrInside(dir, backups.dataDir) || isSameOrInside(backups.dataDir, dir)) {
        throw new ApiError('invalid-input', 'a backup or export folder may not be the data directory, inside it or around it');
      }
    }
    if (patch.exportEnabled && !existsSync(patch.exportDir ?? readBackupSettings(w.db).exportDir ?? '')) {
      throw new ApiError('export-target-missing', 'the export folder does not exist');
    }
    const result = updateBackupSettings(w.db, patch, { userId: c.get('user').id, now: clock.now(), expectedVersion });
    if (result.changed) {
      bus.publish({ entity: 'workspace', ids: [w.id], op: 'update' });
      changed([w.id]);
    }
    return c.json({ settings: result.settings, target: backups.target(w.id), exportTarget: backups.exportTarget(w.id) });
  });
}
