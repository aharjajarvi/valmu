// T-029 O8, O9, O10: the read-only state after a failed update in `GET /api/health` and the status
// data (spec § 12.1 step 6, D-024); a clean refusal when the instance database is read-only and a
// request would write it (D-028); and the time of the last invariant check with a way to check now
// (`T-032` F14, spec § 12.8).
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { type ApiErrorBody, HealthResponse, InstanceBackupStatus, InvariantCheckResponse, WorkspaceListResponse } from '@valmu/schema';
import { DEFAULT_TEST_CLOCK, isErrorLine, type IsolatedInstance, startIsolatedInstance, waitForAttachmentHash, WORKSPACE_NAMES } from '@valmu/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { upgradeDatabase } from '../../src/db/index.ts';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];
const EXPECTED_ERRORS = /database opened read-only after a failed update|registered workspace database is missing/;

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine).filter((l) => !EXPECTED_ERRORS.test(l.text)), 'server error lines').toEqual([]);
    await i.stop();
  }
});

/**
 * Makes the instance database fail its next update: back to schema 2 (without `file_root` and the custom themes), with a
 * registry row whose folder does not exist, so the rehearsal of migration 3 fails its invariants and
 * the file opens read-only (spec § 12.1 step 6).
 */
function breakInstanceUpdate(dataDir: string): void {
  const db = new Database(path.join(dataDir, 'instance.db'));
  db.exec(`DROP TABLE file_root; ALTER TABLE user_setting DROP COLUMN custom_theme_id; DROP TABLE custom_theme;
    DELETE FROM schema_migration WHERE version >= 3;
    INSERT INTO workspace (id, dir, registered_at) VALUES ('01KF0E44M0ZZZZZZZZZZZZZZZZ', 'gone', '${DEFAULT_TEST_CLOCK}');`);
  db.close();
}

describe('T-029 O8, O9: the instance database read-only after a failed update', () => {
  it('O8: /api/health and the status data name the read-only database and the failed step', async () => {
    const i = await startIsolatedInstance({ beforeStart: breakInstanceUpdate });
    instances.push(i);
    const health = HealthResponse.parse((await call(i, 'GET', '/api/health')).body);
    expect(health.readOnly).toEqual([{ database: 'instance', id: 'instance', step: 'rehearsal' }]);
    const status = InstanceBackupStatus.parse((await call(i, 'GET', '/api/backup/status')).body);
    expect(status.databases[0]).toMatchObject({ id: 'instance', state: 'read-only', failedStep: 'rehearsal' });
    expect(i.log.some((l) => l.text.includes('"msg":"database opened read-only after a failed update"'))).toBe(true);
  });

  it('O9: creating or registering a workspace, the user settings and a file root are refused with 409 instance-read-only; nothing is written; the workspaces still take writes', async () => {
    const i = await startIsolatedInstance({ beforeStart: breakInstanceUpdate });
    instances.push(i);
    const folders = readdirSync(i.dataDir).sort();
    const create = await call<ApiErrorBody>(i, 'POST', '/api/workspaces', { name: 'Uusi' });
    expect([create.status, create.body.error]).toEqual([409, 'instance-read-only']);
    const register = await call<ApiErrorBody>(i, 'POST', '/api/workspaces/register', { dir: 'gone' });
    expect([register.status, register.body.error]).toEqual([409, 'instance-read-only']);
    const settings = await call<ApiErrorBody>(i, 'PATCH', '/api/me/settings', { theme: 'dark' });
    expect([settings.status, settings.body.error]).toEqual([409, 'instance-read-only']);
    const list = WorkspaceListResponse.parse((await call(i, 'GET', '/api/workspaces')).body).workspaces;
    const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
    const root = await call<ApiErrorBody>(i, 'PUT', `/api/w/${w?.id}/file-roots/x`, { path: i.dataDir });
    expect([root.status, root.body.error]).toEqual([409, 'instance-read-only']);
    expect(readdirSync(i.dataDir).sort()).toEqual(folders);
    const tree = (await call<{ inbox: { id: string } }>(i, 'GET', `/api/w/${w?.id}/tree`)).body;
    expect((await call(i, 'POST', `/api/w/${w?.id}/tasks`, { containerId: tree.inbox.id, title: 'still works' })).status).toBe(201);
  });

  it('O9: an instance database without a user, read-only after a failed update, stops the start with a clear message and exit code 2', async () => {
    const start = startIsolatedInstance({
      empty: true,
      beforeStart: (dataDir) => {
        const r = upgradeDatabase(path.join(dataDir, 'instance.db'), { kind: 'instance', now: () => new Date(DEFAULT_TEST_CLOCK), target: 2 });
        r.db.prepare('INSERT INTO workspace (id, dir, registered_at) VALUES (?, ?, ?)').run('01KF0E44M0ZZZZZZZZZZZZZZZZ', 'gone', DEFAULT_TEST_CLOCK);
        r.db.close();
      },
    });
    await expect(start).rejects.toThrow(/server exited with code 2 before listening/);
    await expect(start).rejects.toThrow(/the instance database is read-only after a failed update, and it names no local user/);
  });
});

describe('T-029 O10 (T-032 F14): when the invariants were last checked, and a check now', () => {
  it('health reports the check of the start with its time; POST /api/invariants/check runs them now and finds a change made since', async () => {
    const i = await startIsolatedInstance();
    instances.push(i);
    // T-036: the start's background hash of the attachment files ends first, so it does not see the file removed below.
    const atStart = await waitForAttachmentHash(i);
    expect(atStart.invariants).toMatchObject({ ok: true, source: 'start', checkedAt: DEFAULT_TEST_CLOCK, checkPath: '/api/invariants/check' });
    expect(atStart.readOnly).toEqual([]);
    const now = InvariantCheckResponse.parse((await call(i, 'POST', '/api/invariants/check')).body);
    expect(now).toMatchObject({ ok: true, violations: [] });
    expect(now.checked).toBe(atStart.invariants.checked);
    const after = HealthResponse.parse((await call(i, 'GET', '/api/health')).body);
    expect(after.invariants).toMatchObject({ ok: true, source: 'check' });
    // A stored attachment file disappears while the server runs: the start's result does not see it, a check does.
    const list = WorkspaceListResponse.parse((await call(i, 'GET', '/api/workspaces')).body).workspaces;
    const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
    const files = path.join(i.dataDir, w?.dir ?? '', 'files');
    const first = readdirSync(files)[0] ?? '';
    rmSync(path.join(files, first));
    expect(existsSync(path.join(files, first))).toBe(false);
    const found = InvariantCheckResponse.parse((await call(i, 'POST', '/api/invariants/check')).body);
    expect(found.ok).toBe(false);
    expect(found.violations.map((v) => [v.database, v.invariant])).toContainEqual([w?.id, 'attachment-files']);
    expect(HealthResponse.parse((await call(i, 'GET', '/api/health')).body).invariants.ok).toBe(false);
    // The check needs the install token, like every other API request except GET /api/health.
    expect((await fetch(new URL('/api/invariants/check', i.url), { method: 'POST' })).status).toBe(401);
  });
});
