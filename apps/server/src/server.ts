import { mkdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { BACKUP_ENTITY, FIRST_START_ENTITY } from '@valmu/schema';
import { FirstStartRestore, restoreRunUnderWay } from './backup/first-start.ts';
import { KeyManager } from './backup/key.ts';
import { createKeystore, createLocalKeystore } from './backup/keystore.ts';
import { createScheduler } from './backup/scheduler.ts';
import { applyPendingRestore, BackupService } from './backup/service.ts';
import { errorFields } from './logger.ts';
import { serve, type ServerType } from '@hono/node-server';
import { createApp } from './app.ts';
import { openDataDirectory } from './db/index.ts';
import { fixedClock, settableClock, systemClock } from './clock.ts';
import { createRecurringJobs } from './recurring/jobs.ts';
import type { ServerConfig } from './config.ts';
import { type ChangeBus, createChangeBus } from './events.ts';
import type { Logger } from './logger.ts';
import { createLogger } from './logger.ts';
import { loadOrCreateToken, loopbackHosts } from './security.ts';
import { ensureLocalUser } from './api/auth.ts';
import { WorkspaceService } from './workspaces/service.ts';
import { removeUploadLeftovers } from './attachments/store.ts';
import { BackgroundAttachmentHash } from './attachments/background-hash.ts';

export interface RunningServer {
  url: string;
  port: number;
  address: AddressInfo;
  /** The change bus; feature code publishes changes here. */
  bus: ChangeBus;
  close(): Promise<void>;
}

export interface ServerHooks {
  /**
   * T-039: restarts the server inside its process (main.ts): closes it, then starts it again on the
   * same port with the instance lock still held. Undefined when the caller cannot.
   */
  restart?: () => void;
}

/**
 * Starts the HTTP server. The caller holds the instance lock of the data directory first
 * (main.ts); this function creates the per-install token there on the first start.
 */
export async function startServer(config: ServerConfig, logger?: Logger, hooks: ServerHooks = {}): Promise<RunningServer> {
  // T-022: with the test routes, a test can move the fixed clock (`POST /api/test/clock`).
  const clock = config.fixedClock ? (config.testRoutes ? settableClock(config.fixedClock) : fixedClock(config.fixedClock)) : systemClock;
  const log = logger ?? createLogger(clock);
  mkdirSync(config.dataDir, { recursive: true });
  const { token, created } = loadOrCreateToken(config.dataDir);
  if (created) log.info('install token created');
  // T-029: a restore of the instance database staged by the previous run, before any database opens.
  applyPendingRestore(config.dataDir, clock.now(), log);
  // Opens and, when needed, migrates every database with the update safeguards (spec § 12.1).
  // Throws a MigrationError when the start must stop.
  const data = openDataDirectory(config.dataDir, {
    now: () => clock.now(),
    // T-036: a workspace without a migration checks its attachment files by existence and size; the
    // background hash below reads them after the server listens. A migration's verification reads them all.
    attachmentCheck: 'size',
    // `failed` and `refused` are followed by their own error line below or in main.ts.
    onEvent: (event, fields) =>
      event === 'failed' || event === 'refused' ? log.warn(`database ${event}`, fields) : log.info(`database ${event}`, fields),
  });
  for (const r of [data.instance, ...data.workspaces.flatMap((w) => (w.result ? [w.result] : []))]) {
    if (r.status === 'failed') {
      log.error('database opened read-only after a failed update', {
        file: r.file,
        step: r.failedStep,
        restored: r.restored ?? false,
        problems: r.problems,
        log: r.logFile,
      });
    }
  }
  // T-039: during a restore from the first-start screen, a workspace of the restored instance
  // database has no file until its own restore step; that is expected, not a fault.
  const restoring = restoreRunUnderWay(config.dataDir);
  for (const w of data.workspaces.filter((w) => !w.result)) {
    if (restoring) log.warn('registered workspace database awaits its restore from a backup', { workspace: w.id, dir: w.dir });
    else log.error('registered workspace database is missing', { workspace: w.id, dir: w.dir });
  }
  // VALMU_AUTH=none (T-007): the local user, created at the first start. A first start creates no workspace.
  let localUser: ReturnType<typeof ensureLocalUser>;
  try {
    localUser = ensureLocalUser(data.instance.db, clock);
  } catch (err) {
    data.close();
    throw err;
  }
  if (localUser.created) log.info('local user set', { created: localUser.created });
  const attachmentHash = new BackgroundAttachmentHash({ dataDir: config.dataDir, clock, logger: log });
  const workspaces = new WorkspaceService({
    dataDir: config.dataDir,
    clock,
    data,
    attachmentHash,
    onDatabaseEvent: (event, fields) => log.info(`database ${event}`, fields),
  });
  // T-014: the local user's person ("me") in each of its workspaces that has none yet.
  // T-016: an upload cut off by a stop leaves its temporary file; nothing refers to it.
  for (const w of data.workspaces) if (w.result) removeUploadLeftovers(config.dataDir, w.dir);
  const withPerson = workspaces.ensureUserPeople(localUser.user);
  if (withPerson.length > 0) log.info('person of the local user created', { workspaces: withPerson });
  // T-019: the built-in saved views of each workspace that lacks them (a file of an earlier version).
  const withViews = workspaces.ensureBuiltinViews(localUser.user);
  if (withViews.length > 0) log.info('built-in views created', { workspaces: withViews });
  // Filled with the real port once the server listens; until then every request is refused.
  const allowedHosts = new Set<string>();
  const bus = createChangeBus();
  // T-029: backups, restore, the export and the nightly jobs.
  const keys = new KeyManager(
    config.dataDir,
    createKeystore({
      keystore: config.keystore ?? 'system',
      dataDir: config.dataDir,
      passphraseFile: config.backupPassphraseFile ?? '',
    }),
    () => clock.now(),
    undefined,
    {
      localStore: createLocalKeystore({ keystore: config.keystore ?? 'system', dataDir: config.dataDir }),
      // T-069: for example the keyring of a Linux desktop is locked; the key is in memory until an attempt works.
      onProblem: (problem, reason) => log.warn('backup key: the key store cannot be used', { problem, reason }),
      onChange: () => bus.publish({ entity: BACKUP_ENTITY, ids: ['instance'], op: 'update' }),
    },
  );
  const backups = new BackupService({
    dataDir: config.dataDir,
    backupRoot: config.backupDir ?? path.join(config.dataDir, 'backups'),
    workspaces,
    clock,
    logger: log,
    keys,
    fault: config.backupFault,
    onChange: (ids) => bus.publish({ entity: BACKUP_ENTITY, ids, op: 'update' }),
  });
  // T-039: the restore on the first-start screen, with the step reached by an earlier run.
  const firstStart = new FirstStartRestore({
    dataDir: config.dataDir,
    backups,
    workspaces,
    logger: log,
    restart: hooks.restart,
    onChange: () => bus.publish({ entity: FIRST_START_ENTITY, ids: [], op: 'update' }),
  });
  const scheduler = createScheduler(clock, () => backups.scheduledJobs(), (key, err) => log.error('scheduled job failed', { job: key, ...errorFields(err) }));
  // T-022: the recurring-task generator, once a night per workspace and at the first tick after a start.
  const recurring = createRecurringJobs({ workspaces, clock, bus });
  const recurringScheduler = createScheduler(clock, () => recurring.jobs(), (key, err) => log.error('scheduled job failed', { job: key, ...errorFields(err) }));
  const app = createApp({
    config,
    clock,
    logger: log,
    invariants: () => workspaces.invariants(),
    readOnly: () => workspaces.readOnlyDatabases(),
    attachmentHash: () => workspaces.attachmentHashStatus(),
    startAttachmentHash: async () => {
      await attachmentHash.start(workspaces.openWorkspaces());
      return workspaces.attachmentHashStatus();
    },
    security: { token, allowedHosts },
    bus,
    api: { localUser: localUser.user, workspaces, clock, bus, firstStartRestore: firstStart },
    backups: { service: backups, scheduler, firstStart },
    recurring: { jobs: recurring, scheduler: recurringScheduler },
  });

  let server: ServerType;
  try {
    server = await new Promise<ServerType>((resolve, reject) => {
      const s = serve({ fetch: app.fetch, port: config.port, hostname: config.bind }, () => resolve(s));
      s.once('error', reject);
    });
  } catch (err) {
    // T-039: the port is taken (a restart tries again): nothing of this start stays open.
    workspaces.close();
    data.close();
    bus.close();
    throw err;
  }
  const address = server.address() as AddressInfo;
  for (const h of loopbackHosts(address.port)) allowedHosts.add(h);
  const host = address.family === 'IPv6' ? `[${address.address}]` : address.address;
  const url = `http://${host}:${address.port}/`;
  // The first tick a minute after the start (a backup missed while the machine was off), then every 10 minutes.
  if (config.schedule !== 'off') {
    scheduler.start(10 * 60_000, 60_000);
    recurringScheduler.start(10 * 60_000, 60_000);
  }
  // T-036: every stored attachment file is hashed now, in the background (a test may hold it: `VALMU_TEST_ATTACHMENT_HASH`).
  if (config.attachmentHash !== 'manual') void attachmentHash.start(workspaces.openWorkspaces());
  return {
    url,
    port: address.port,
    address,
    bus,
    close: () =>
      new Promise<void>((resolve, reject) => {
        scheduler.stop();
        recurringScheduler.stop();
        server.close((err) => {
          // T-036: no attachment file stays open (Windows), and no hash runs on a closed server.
          void attachmentHash.stop().then(() => {
            workspaces.close();
            data.close();
            if (err) reject(err);
            else resolve();
          });
        });
        // Open event streams would keep `close` waiting for ever.
        bus.close();
        if ('closeAllConnections' in server) server.closeAllConnections();
      }),
  };
}
