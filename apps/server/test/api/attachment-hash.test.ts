// Task T-036 C2 (spec § 12.3, `D-045`): the server's start checks the stored attachment files by
// existence and size, hashes every file in the background, and reports a file with the wrong content
// in `GET /api/health` (`invariants.ok` false, `attachmentHash.problems`) and in the server log.
//
// Trap T1: the damaged file keeps its size and its modification date (`changeOneByte`).
import { existsSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { HealthResponse, InvariantCheckResponse } from '@valmu/schema';
import { isErrorLine, type IsolatedInstance, SEED_ATTACHMENTS, SEED_PNG, startIsolatedInstance, waitForAttachmentHash } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const SHA = createHash('sha256').update(SEED_PNG).digest('hex');
const instances: IsolatedInstance[] = [];
afterEach(async () => {
  for (const i of instances.splice(0)) await i.stop();
});

/** Changes the last byte of `file` and puts its modification and access dates back (trap T1). */
function changeOneByte(file: string): void {
  const before = statSync(file);
  const bytes = readFileSync(file);
  bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
  writeFileSync(file, bytes);
  utimesSync(file, before.atimeMs / 1000, before.mtimeMs / 1000);
  const after = statSync(file);
  expect([after.size, Math.floor(after.mtimeMs)]).toEqual([before.size, Math.floor(before.mtimeMs)]);
}

/** The workspace folders of a data directory that hold the seeded PNG file, by name. */
function pngFolders(dataDir: string): string[] {
  return readdirSync(dataDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(path.join(dataDir, e.name, 'files', SHA)))
    .map((e) => e.name)
    .sort();
}

describe('T-036 C1, C2: the start reads no attachment file content; the background hash reads every file', () => {
  const HOLD = { VALMU_TEST_ROUTES: '1', VALMU_TEST_ATTACHMENT_HASH: 'manual' };

  it('with the background hash held, the start alone does not see a changed byte (it read no content); the hash then finds the change', async () => {
    let damaged = '';
    const i = await startIsolatedInstance({
      env: HOLD,
      beforeStart: (dataDir) => {
        damaged = pngFolders(dataDir)[0] ?? '';
        changeOneByte(path.join(dataDir, damaged, 'files', SHA));
      },
    });
    instances.push(i);
    const atStart = HealthResponse.parse((await call(i, 'GET', '/api/health')).body);
    expect(atStart.attachmentHash).toMatchObject({ state: 'waiting', hashedFiles: 0, hashedBytes: 0, problems: 0 });
    expect(atStart.invariants.ok).toBe(true);
    const done = HealthResponse.shape.attachmentHash.parse((await call(i, 'POST', '/api/test/attachment-hash/start')).body);
    expect(done).toMatchObject({ state: 'done', files: 4, hashedFiles: 4, problems: 3 });
    expect(HealthResponse.parse((await call(i, 'GET', '/api/health')).body).invariants.ok).toBe(false);
    expect(i.log.filter(isErrorLine).map((l) => (JSON.parse(l.text) as { msg: string }).msg)).toEqual(['attachment file check failed']);
  });

  it('with the background hash held, a stored file that is missing is found by the start itself', async () => {
    const i = await startIsolatedInstance({
      env: HOLD,
      beforeStart: (dataDir) => {
        const folder = pngFolders(dataDir)[0] ?? '';
        rmSync(path.join(dataDir, folder, 'files', SHA));
      },
    });
    instances.push(i);
    const atStart = HealthResponse.parse((await call(i, 'GET', '/api/health')).body);
    expect(atStart.attachmentHash.state).toBe('waiting');
    expect(atStart.invariants.ok).toBe(false);
  });
});

describe('T-036 C2: the background hash of the attachment files', () => {
  it('hashes every stored file after the start and reports nothing on the seeded data', async () => {
    const i = await startIsolatedInstance();
    instances.push(i);
    const health = await waitForAttachmentHash(i);
    // Two workspaces, each with the PNG and the CSV file.
    expect(health.attachmentHash).toMatchObject({ state: 'done', files: 4, hashedFiles: 4, problems: 0 });
    expect(health.attachmentHash.hashedBytes).toBe(health.attachmentHash.bytes);
    expect(health.invariants.ok).toBe(true);
    const lines = i.log.map((l) => l.text);
    const finished = lines.find((t) => t.includes('"msg":"attachment hash finished"'));
    expect(finished && JSON.parse(finished)).toMatchObject({ files: 4, bytes: health.attachmentHash.bytes, problems: 0 });
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
  });

  it('a stored file whose content changed while its size and date did not is reported once its hash is done: invariants.ok false, the problems counted, an error line with attachment IDs and no file name or path', async () => {
    let damaged = '';
    const i = await startIsolatedInstance({
      beforeStart: (dataDir) => {
        damaged = pngFolders(dataDir)[0] ?? '';
        changeOneByte(path.join(dataDir, damaged, 'files', SHA));
      },
    });
    instances.push(i);
    const health = await waitForAttachmentHash(i);
    // The PNG file has three rows in its workspace: a log entry, a task and a copy in the trash.
    expect(health.attachmentHash).toMatchObject({ state: 'done', files: 4, hashedFiles: 4, problems: 3 });
    expect(health.invariants.ok).toBe(false);
    const errors = i.log.filter(isErrorLine).map((l) => JSON.parse(l.text) as { msg: string; workspace: string; invariant: string; problems: string[] });
    expect(errors.map((e) => [e.msg, e.workspace, e.invariant, e.problems.length])).toEqual([['attachment file check failed', damaged, 'attachment-files', 3]]);
    for (const p of errors[0]?.problems ?? []) expect(p).toMatch(new RegExp(`^attachment [0-9A-Z]{26}: the file ${SHA} has the sha256 [0-9a-f]{64}$`));
    // The lines of the hash: IDs and hashes only.
    const text = i.log.map((l) => l.text).filter((t) => t.includes('"msg":"attachment ')).join('\n');
    expect(text).toContain('"msg":"attachment hash finished"');
    for (const name of [SEED_ATTACHMENTS.screenshot, SEED_ATTACHMENTS.diagram, SEED_ATTACHMENTS.trashed, JSON.stringify(i.dataDir).slice(1, -1)]) expect(text).not.toContain(name);

    // A check now (T-029 O10) hashes every file too and finds the same; with the content put back it passes.
    const found = InvariantCheckResponse.parse((await call(i, 'POST', '/api/invariants/check')).body);
    expect(found.violations.filter((v) => v.invariant === 'attachment-files').map((v) => v.database)).toEqual([damaged, damaged, damaged]);
    writeFileSync(path.join(i.dataDir, damaged, 'files', SHA), SEED_PNG);
    const fixed = InvariantCheckResponse.parse((await call(i, 'POST', '/api/invariants/check')).body);
    expect(fixed).toMatchObject({ ok: true, violations: [] });
    expect(HealthResponse.parse((await call(i, 'GET', '/api/health')).body).invariants.ok).toBe(true);
  });
});
