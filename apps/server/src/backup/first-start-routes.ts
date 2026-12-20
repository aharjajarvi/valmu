// The routes of the restore on the first-start screen (task T-039). The contract is
// packages/schema/src/first-start-restore-api.ts; the steps are in first-start.ts.
//
// A passphrase comes only in a JSON body; it is never in a URL, never logged (the request log has
// the path only) and never stored: each step that needs it gets it again.
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import {
  BACKUP_ENTITY,
  FIRST_START_RESTORE_PATH,
  FIRST_START_UPLOAD_PATH,
  FirstStartFolderRequest,
  FirstStartInstanceRequest,
  FirstStartKeyRequest,
  type FirstStartEndResponse,
  type FirstStartRestartResponse,
  type FirstStartRestoreState,
  FirstStartWorkspaceRequest,
  UPLOAD_FILE_NAME_HEADER,
} from '@valmu/schema';
import type { Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import type { ChangeBus } from '../events.ts';
import type { FirstStartRestore } from './first-start.ts';
import { saveBody } from './routes.ts';
import { UPLOAD_MAX_BYTES } from './service.ts';

export function registerFirstStartRoutes(app: Hono, deps: { restore: FirstStartRestore; bus: ChangeBus }): void {
  const { restore, bus } = deps;
  const json = (state: FirstStartRestoreState): FirstStartRestoreState => state;

  app.get(FIRST_START_RESTORE_PATH, (c) => c.json(json(restore.state())));

  app.post(`${FIRST_START_RESTORE_PATH}/folder`, async (c) => {
    const { dir } = await parseBody(c, FirstStartFolderRequest);
    return c.json(json(await restore.chooseFolder(dir)));
  });

  app.post(FIRST_START_UPLOAD_PATH, async (c) => {
    let name: string;
    try {
      name = decodeURIComponent(c.req.header(UPLOAD_FILE_NAME_HEADER) ?? '');
    } catch {
      throw new ApiError('invalid-input', 'the file name header is not URI-encoded');
    }
    if (name !== path.basename(name)) throw new ApiError('invalid-input', 'give a file name, not a path');
    const target = restore.uploadTarget(name);
    // Written inside the run's folder under a temporary name; kept only when its header fits its name.
    const part = path.join(restore.uploadPartDir(), `.upload-${randomBytes(12).toString('hex')}.part`);
    await saveBody(c.req.raw.body, part, UPLOAD_MAX_BYTES);
    return c.json(json(await restore.acceptUpload(part, target)), 201);
  });

  app.post(`${FIRST_START_RESTORE_PATH}/instance`, async (c) => {
    const { passphrase } = await parseBody(c, FirstStartInstanceRequest);
    return c.json(json(await restore.restoreInstance(passphrase)));
  });

  app.post(`${FIRST_START_RESTORE_PATH}/restart`, (c) => {
    const body: FirstStartRestartResponse = { restart: restore.requestRestart() };
    return c.json(body, 202);
  });

  // O5: the backup key of the install from the restore passphrase, after the instance database is applied.
  app.post(`${FIRST_START_RESTORE_PATH}/key`, async (c) => {
    const { passphrase } = await parseBody(c, FirstStartKeyRequest);
    const state = await restore.setUpKey(passphrase);
    bus.publish({ entity: BACKUP_ENTITY, ids: ['instance'], op: 'update' });
    return c.json(json(state));
  });

  app.post(`${FIRST_START_RESTORE_PATH}/workspace`, async (c) => {
    const { workspaceId, passphrase } = await parseBody(c, FirstStartWorkspaceRequest);
    const state = await restore.restoreWorkspace(c.get('user').id, workspaceId, passphrase);
    bus.publish({ entity: 'workspace', ids: [workspaceId], op: 'update' });
    return c.json(json(state));
  });

  app.post(`${FIRST_START_RESTORE_PATH}/end`, (c) => {
    const body: FirstStartEndResponse = { outcome: restore.end() };
    // `firstStart` of `/api/me` may change with the end of a run.
    bus.publish({ entity: 'workspace', ids: [], op: 'update' });
    return c.json(body);
  });
}
