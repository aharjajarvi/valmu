// The HTTP application: the API under `/api`, and the built client for every other path.
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { Hono } from 'hono';
import { SCHEMA_VERSION, type HealthResponse } from '@valmu/schema';
import { BUILD_KIND, VERSION } from './build-info.ts';
import { type Clock, isSettableClock } from './clock.ts';
import type { Logger } from './logger.ts';
import type { ServerConfig } from './config.ts';
import { TOKEN_META_NAME } from '@valmu/schema';
import { type ChangeBus, registerEventRoutes } from './events.ts';
import { errorFields } from './logger.ts';
import { type SecurityConfig, securityMiddleware } from './security.ts';
import { registerTestRoutes } from './test-routes.ts';
import { type ApiDeps, registerApiRoutes, registerAuth } from './api/routes.ts';
import { apiErrorResponse } from './api/errors.ts';
import { registerTestWorkspaceRoutes } from './test-workspace-routes.ts';
import { registerContainerRoutes } from './containers/routes.ts';
import { registerTaskRoutes } from './tasks/routes.ts';
import { registerPeopleRoutes } from './people/routes.ts';
import { registerTrashRoutes } from './trash/routes.ts';
import { registerCaptureRoutes } from './capture/routes.ts';
import { registerSearchRoutes } from './search/routes.ts';
import { registerNoteRoutes } from './notes/routes.ts';
import { registerSiteRoutes } from './sites/routes.ts';
import { registerMeetingRoutes } from './meetings/routes.ts';
import { registerStandaloneRoutes } from './standalone/routes.ts';
import { registerCalendarRoutes } from './calendar/routes.ts';
import { registerAttachmentRoutes } from './attachments/routes.ts';
import { registerTagRoutes } from './tags/routes.ts';
import { registerViewRoutes } from './views/routes.ts';
import { registerGridRoutes } from './grid/routes.ts';
import { registerOverviewRoutes } from './overview/routes.ts';
import { registerHistoryRoutes } from './history/routes.ts';
import { registerCustomFieldRoutes } from './custom-fields/routes.ts';
import { registerDependencyRoutes } from './dependencies/routes.ts';
import { registerRecurringRoutes } from './recurring/routes.ts';
import type { RecurringJobs } from './recurring/jobs.ts';
import { createFileOpener } from './browser.ts';
import { DEFAULT_ATTACHMENT_MAX_BYTES, INVARIANT_CHECK_PATH } from '@valmu/schema';
import { registerBackupRoutes } from './backup/routes.ts';
import type { Scheduler } from './backup/scheduler.ts';
import type { BackupService } from './backup/service.ts';
import type { FirstStartRestore } from './backup/first-start.ts';
import { registerFirstStartRoutes } from './backup/first-start-routes.ts';

export interface AppDeps {
  config: ServerConfig;
  clock: Clock;
  logger: Logger;
  /** Result of the invariant check (spec § 12.3) on every open database; when and by what it ran (T-029 O10). */
  invariants: () => { ok: boolean; checked: number; checkedAt?: string; source?: 'start' | 'check' };
  /** Token and own hosts (`T-008`, spec § 3). */
  security: SecurityConfig;
  /** Change events for live refresh (`T-008`, spec § 3.3). Feature routes publish here. */
  bus: ChangeBus;
  /** The local user, the workspaces and their routing (`T-007`). Without it only health, events and test routes exist. */
  api?: ApiDeps;
  /** T-029: backups, restore and the export, and the nightly jobs (whose `tick` the test routes can call). */
  backups?: { service: BackupService; scheduler: Scheduler; firstStart?: FirstStartRestore };
  /** T-022: the recurring-task generator and its nightly scheduler (whose `tick` the test routes can call). */
  recurring?: { jobs: RecurringJobs; scheduler: Scheduler };
  /** T-029 O8: the databases open read-only after a failed update. */
  readOnly?: () => HealthResponse['readOnly'];
  /** T-036: the background hash of the stored attachment files. */
  attachmentHash?: () => HealthResponse['attachmentHash'];
  /** T-036: starts the background hash (once) and resolves when it is done; a test route only. */
  startAttachmentHash?: () => Promise<HealthResponse['attachmentHash']>;
}

/** Gives the client page its token: a `<meta name="valmu-token">` before `</head>`. */
function withToken(html: string, token: string): string {
  return html.replace('</head>', `<meta name="${TOKEN_META_NAME}" content="${token}" />\n</head>`);
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

export function createApp({ config, clock, logger, invariants, security, bus, api, backups, recurring, readOnly, attachmentHash, startAttachmentHash }: AppDeps): Hono {
  const app = new Hono();
  const startedAt = clock.now().toISOString();

  // The path only, never the query string: content must not reach the log (spec § 11).
  app.use(async (c, next) => {
    await next();
    logger.info('request', { method: c.req.method, path: c.req.path, status: c.res.status });
  });
  app.use(securityMiddleware(security, logger));
  if (api) registerAuth(app, api);
  registerEventRoutes(app, bus);
  if (config.testRoutes) registerTestRoutes(app, bus);
  // T-036: with VALMU_TEST_ATTACHMENT_HASH=manual the background hash waits for this route; it answers when the hash is done.
  if (config.testRoutes && startAttachmentHash) app.post('/api/test/attachment-hash/start', async (c) => c.json(await startAttachmentHash()));
  if (api) {
    registerApiRoutes(app, api);
    registerContainerRoutes(app);
    registerGridRoutes(app); // T-019: before the task routes, so `tasks/bulk` is never read as a task ID
    registerTaskRoutes(app);
    registerPeopleRoutes(app);
    registerTrashRoutes(app, api.workspaces);
    registerCaptureRoutes(app);
    registerNoteRoutes(app);
    registerSiteRoutes(app);
    registerMeetingRoutes(app);
    registerStandaloneRoutes(app); // T-020
    registerCalendarRoutes(app); // T-030
    registerTagRoutes(app); // T-019
    registerViewRoutes(app); // T-019
    registerSearchRoutes(app); // T-028
    registerOverviewRoutes(app, { bus }); // T-021
    registerHistoryRoutes(app, api.workspaces); // T-027
    registerAttachmentRoutes(app, {
      workspaces: api.workspaces,
      maxBytes: config.attachmentMaxBytes ?? DEFAULT_ATTACHMENT_MAX_BYTES,
      opener: createFileOpener(config.browserOpener ?? 'system', logger),
    });
    // T-023: custom fields and links (the feature `custom-fields`).
    registerCustomFieldRoutes(app, { workspaces: api.workspaces, opener: createFileOpener(config.browserOpener ?? 'system', logger) });
    // T-022: task dependencies and recurring tasks (the features `task-dependencies` and `recurring-tasks`).
    registerDependencyRoutes(app);
    registerRecurringRoutes(app);
    if (config.testRoutes) registerTestWorkspaceRoutes(app);
    // T-022: a test moves the injected clock, and runs the recurring-task generator's scheduler or the generator itself.
    if (config.testRoutes && isSettableClock(clock)) {
      app.post('/api/test/clock', async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as { now?: unknown };
        if (typeof body.now !== 'string' || Number.isNaN(Date.parse(body.now))) return c.json({ error: 'invalid-input', message: 'give now: an ISO 8601 time' }, 400);
        clock.set(body.now);
        return c.json({ now: clock.now().toISOString() });
      });
    }
    if (config.testRoutes && recurring) {
      app.post('/api/test/recurring/tick', async (c) => c.json({ ran: await recurring.scheduler.tick() }));
      app.post('/api/test/recurring/run', (c) => c.json({ created: recurring.jobs.runAll() }));
    }
    if (backups) {
      registerBackupRoutes(app, { backups: backups.service, workspaces: api.workspaces, clock, logger, bus });
      // T-039: the restore on the first-start screen.
      if (backups.firstStart) registerFirstStartRoutes(app, { restore: backups.firstStart, bus });
      // T-029: the nightly jobs run when a test says so, from the injected clock (spec § 12.8).
      if (config.testRoutes) app.post('/api/test/schedule/tick', async (c) => c.json({ ran: await backups.scheduler.tick() }));
    }
  }

  app.get('/api/health', (c) => {
    const result = invariants();
    const body: HealthResponse = {
      status: 'ok',
      version: VERSION,
      build: BUILD_KIND,
      schemaVersion: SCHEMA_VERSION,
      dataDir: config.dataDir,
      invariants: {
        ok: result.ok,
        checked: result.checked,
        checkedAt: result.checkedAt ?? startedAt,
        source: result.source ?? 'start',
        checkPath: INVARIANT_CHECK_PATH,
      },
      readOnly: readOnly?.() ?? [],
      attachmentHash: attachmentHash?.() ?? { state: 'done', files: 0, bytes: 0, hashedFiles: 0, hashedBytes: 0, startedAt: null, finishedAt: null, problems: 0 },
      now: clock.now().toISOString(),
    };
    return c.json(body);
  });

  app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

  app.get('*', async (c) => {
    const webDir = config.webDir;
    if (!webDir) return c.text('No client build is configured (VALMU_WEB_DIR).', 404);
    let urlPath: string;
    try {
      urlPath = decodeURIComponent(c.req.path);
    } catch {
      return c.text('Bad request', 400);
    }
    const requested = path.resolve(webDir, `.${urlPath}`);
    if (requested !== webDir && !requested.startsWith(webDir + path.sep)) return c.text('Not found', 404);
    // Single-page app: unknown paths get index.html, and the client router decides.
    const file = (await isFile(requested)) ? requested : path.join(webDir, 'index.html');
    if (!(await isFile(file))) {
      logger.warn('client build missing', { webDir });
      return c.text('The client is not built. Run npm run build:web.', 404);
    }
    const type = CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream';
    if (path.basename(file) === 'index.html') {
      const html = withToken(await readFile(file, 'utf8'), security.token);
      return c.body(html, 200, { 'content-type': type, 'cache-control': 'no-store' });
    }
    return c.body(await readFile(file), 200, { 'content-type': type });
  });

  app.onError((err, c) => {
    // A refused request (ApiError, WriteError): its status and code, and no error log line.
    const refused = apiErrorResponse(err, c);
    if (refused) return refused;
    logger.error('unhandled error', { method: c.req.method, path: c.req.path, ...errorFields(err) });
    return c.json({ error: 'internal error' }, 500);
  });

  return app;
}
