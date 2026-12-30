// T-029: the retention of backups (spec § 3 "Keep the last 30 copies"; never the newest verified one),
// the nightly scheduler on an injected clock (no test waits for wall-clock time, spec § 12.8), the
// synced-folder warning of the export (spec § 3.3) and the keystore of Windows behind its interface
// (a stand-in runner: no test reaches the real DPAPI or Credential Manager).
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveMasterKey, type BackupMeta, encryptFile, type KdfParams, newKdfParams } from '../../src/backup/format.ts';
import { isSyncedFolder } from '../../src/backup/export.ts';
import { createKeystore, dpapiKeystore, dpapiScript, memoryKeystore } from '../../src/backup/keystore.ts';
import { createScheduler, isDue, lastNightlySlot, type ScheduledJob } from '../../src/backup/scheduler.ts';
import { BackupService, sameDisk } from '../../src/backup/service.ts';
import type { KeyManager } from '../../src/backup/key.ts';
import { createLogger } from '../../src/logger.ts';
import type { WorkspaceService } from '../../src/workspaces/service.ts';

const WS = '01KF0E44M0KV7ZPC9NYXPXTX31';
let dir: string;
let kdf: KdfParams;
let key: Buffer;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'valmu-backup-jobs-'));
  kdf = newKdfParams();
  key = await deriveMasterKey('test passphrase', kdf);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function service(dataDir: string): BackupService {
  const clock = { now: () => new Date('2026-01-15T09:00:00.000Z') };
  return new BackupService({
    dataDir,
    backupRoot: path.join(dataDir, 'backups'),
    workspaces: {} as WorkspaceService,
    clock,
    logger: createLogger(clock, () => undefined),
    keys: { meta: () => null, opens: () => false } as unknown as KeyManager,
  });
}

/** `count` backup files, one minute apart, oldest first; `verified(i)` says which carry a verification. */
async function backups(target: string, count: number, verified: (i: number) => boolean): Promise<string[]> {
  const plain = path.join(target, '..', `plain-${count}.db`);
  writeFileSync(plain, 'not a database');
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    const at = new Date(Date.UTC(2026, 0, 1, 0, i));
    const name = `valmu-${WS}-${at.toISOString().replace(/[-:.]/g, '')}.vbak`;
    const meta: BackupMeta = {
      app: 'valmu',
      kind: 'workspace',
      workspaceId: WS,
      createdAt: at.toISOString(),
      ...(verified(i) ? { verification: { integrity: 'ok', invariants: 1, tables: 1, rows: 1 } } : {}),
    };
    await encryptFile(plain, path.join(target, name), key, kdf, meta, { chunkSize: 64 });
    names.push(name);
  }
  return names;
}

describe('T-029 retention: the newest 30 backups are kept, never the newest verified one', () => {
  it('33 verified backups: the 3 oldest are removed', async () => {
    const data = mkdtempSync(path.join(dir, 'data-'));
    const target = mkdtempSync(path.join(dir, 'target-'));
    const names = await backups(target, 33, () => true);
    writeFileSync(path.join(target, `valmu-${WS}-20250101T000000000Z.vbak`), 'unreadable: never listed, never removed');
    const removed = await service(data).prune(WS, target);
    expect(removed.sort()).toEqual(names.slice(0, 3).sort());
    expect(readdirSync(target).filter((n) => names.includes(n)).sort()).toEqual(names.slice(3).sort());
    expect(readdirSync(target)).toContain(`valmu-${WS}-20250101T000000000Z.vbak`);
  });

  it('the newest verified backup stays even when 30 newer ones are not verified', async () => {
    const data = mkdtempSync(path.join(dir, 'data-'));
    const target = mkdtempSync(path.join(dir, 'target-'));
    // Oldest first: #0 and #1 verified, #2 … #32 (31 files) not. The newest 30 are #3 … #32.
    const names = await backups(target, 33, (i) => i < 2);
    const removed = await service(data).prune(WS, target);
    expect(removed.sort()).toEqual([names[0], names[2]].sort());
    expect(readdirSync(target)).toContain(names[1]);
    expect(readdirSync(target)).toHaveLength(31);
  });
});

describe('T-029 the nightly scheduler (injected clock)', () => {
  it('the nightly slot is 02:00 in the workspace time zone, also across a daylight-saving change', () => {
    expect(lastNightlySlot(new Date('2026-01-15T09:00:00Z'), 'Europe/Helsinki').toISOString()).toBe('2026-01-15T00:00:00.000Z');
    expect(lastNightlySlot(new Date('2026-01-14T23:59:00Z'), 'Europe/Helsinki').toISOString()).toBe('2026-01-14T00:00:00.000Z');
    expect(lastNightlySlot(new Date('2026-03-29T09:00:00Z'), 'Europe/Helsinki').toISOString()).toBe('2026-03-29T00:00:00.000Z');
    expect(lastNightlySlot(new Date('2026-03-30T09:00:00Z'), 'Europe/Helsinki').toISOString()).toBe('2026-03-29T23:00:00.000Z');
    expect(lastNightlySlot(new Date('2026-01-15T09:00:00Z'), 'UTC').toISOString()).toBe('2026-01-15T02:00:00.000Z');
  });

  it('a job is due once a night; a failed one is retried after an hour, not at every tick', () => {
    const job = (last: string | null) => ({ timeZone: 'UTC', lastSuccess: () => (last ? new Date(last) : null) });
    const now = new Date('2026-01-15T09:00:00Z');
    expect(isDue(now, job(null), null)).toBe(true);
    expect(isDue(now, job('2026-01-15T02:30:00Z'), null)).toBe(false);
    expect(isDue(now, job('2026-01-14T02:30:00Z'), null)).toBe(true);
    expect(isDue(now, job('2026-01-14T02:30:00Z'), new Date('2026-01-15T08:30:00Z'))).toBe(false);
    expect(isDue(now, job('2026-01-14T02:30:00Z'), new Date('2026-01-15T07:59:00Z'))).toBe(true);
  });

  it('tick() runs each due job once, by the clock it is given; moving the clock a day runs them again', async () => {
    let now = new Date('2026-01-15T09:00:00Z');
    const clock = { now: () => now };
    const runs: string[] = [];
    const success = new Map<string, Date>();
    const jobs = (): ScheduledJob[] =>
      ['backup:instance', 'backup:A', 'export:A'].map((key) => ({
        key,
        timeZone: 'Europe/Helsinki',
        lastSuccess: () => success.get(key) ?? null,
        run: async () => {
          runs.push(`${key}@${clock.now().toISOString()}`);
          if (key === 'export:A') throw new Error('target missing');
          success.set(key, clock.now());
        },
      }));
    const errors: string[] = [];
    const scheduler = createScheduler(clock, jobs, (key) => errors.push(key));
    expect(await scheduler.tick()).toEqual(['backup:instance', 'backup:A', 'export:A']);
    expect(await scheduler.tick()).toEqual([]);
    expect(errors).toEqual(['export:A']);
    now = new Date('2026-01-15T10:01:00Z');
    expect(await scheduler.tick()).toEqual(['export:A']);
    now = new Date('2026-01-16T09:00:00Z');
    expect(await scheduler.tick()).toEqual(['backup:instance', 'backup:A', 'export:A']);
    expect(runs).toHaveLength(7);
  });
});

describe('T-029 the same-disk warning of a backup target', () => {
  it('a target inside the data directory, or on the same volume, is on the same disk; another volume is not', () => {
    const data = path.join(dir, 'data');
    const other = path.join(dir, 'elsewhere');
    expect(sameDisk(path.join(data, 'backups', WS), data)).toBe(true);
    // The real device numbers: this temporary folder and the data directory share a volume.
    expect(sameDisk(other, data)).toBe(true);
    // A stand-in for the volume of each path: the OneDrive folder on another disk.
    const device = (p: string) => (p.startsWith(other) ? 2 : 1);
    expect(sameDisk(other, data, device)).toBe(false);
    expect(sameDisk(path.join(data, 'x'), data, device)).toBe(true);
    expect(sameDisk(path.join(dir, 'third'), data, device)).toBe(true);
  });
});

describe('T-029 the export warns about a synced folder (spec § 3.3)', () => {
  it('names of sync clients and the OneDrive folders of the environment count as synced; other folders do not', () => {
    expect(isSyncedFolder('C:\\Users\\a\\OneDrive - Yritys\\Valmu export', {})).toBe(true);
    expect(isSyncedFolder('C:\\Users\\a\\OneDrive\\x', {})).toBe(true);
    expect(isSyncedFolder('/home/a/Dropbox/export', {})).toBe(true);
    expect(isSyncedFolder('/home/a/Nextcloud/export', {})).toBe(true);
    expect(isSyncedFolder(path.join(dir, 'Työpaperit', 'x'), { OneDrive: path.join(dir, 'Työpaperit') })).toBe(true);
    expect(isSyncedFolder(path.join(dir, 'export'), {})).toBe(false);
    expect(isSyncedFolder('/home/a/onedrive-notes-backup', {})).toBe(false);
  });
});

describe('T-029 the keystore behind one interface (stand-ins only)', () => {
  it('the test stand-in keeps the key in memory only; a new one starts empty', async () => {
    const store = memoryKeystore();
    expect(await store.load()).toEqual([]);
    await store.save([Buffer.from('k'.repeat(32))]);
    expect((await store.load()).map(String)).toEqual(['k'.repeat(32)]);
    expect(await memoryKeystore().load()).toEqual([]);
    expect(createKeystore({ keystore: 'memory', dataDir: dir, passphraseFile: '' }).kind).toBe('memory');
  });

  it('the platform keystore is DPAPI on Windows, the secret file in Docker, the keyring on Linux without one', () => {
    expect(createKeystore({ keystore: 'system', dataDir: dir, passphraseFile: '', platform: 'win32' }).kind).toBe('dpapi');
    const secret = path.join(dir, 'secret');
    writeFileSync(secret, 'from the secret file\n');
    const docker = createKeystore({ keystore: 'system', dataDir: dir, passphraseFile: secret, platform: 'linux' });
    expect([docker.kind, docker.passphrase?.()]).toEqual(['secret-file', 'from the secret file']);
    expect(createKeystore({ keystore: 'system', dataDir: dir, passphraseFile: path.join(dir, 'none'), platform: 'linux', findSecretTool: () => null }).kind).toBe('libsecret');
  });

  it('DPAPI: the key goes to PowerShell on standard input only, never in the script; the file holds only the protected blob', async () => {
    const calls: { script: string; stdin: string }[] = [];
    const fake = async (script: string, stdin: string) => {
      calls.push({ script, stdin });
      // A stand-in for ProtectedData: reverses the base64 text (enough to show which side is which).
      return script.includes('::Protect(') ? Buffer.from(stdin).toString('base64').split('').reverse().join('') : Buffer.from(stdin.split('').reverse().join(''), 'base64').toString();
    };
    const data = mkdtempSync(path.join(dir, 'dpapi-'));
    const store = dpapiKeystore(data, fake);
    const secret = Buffer.from('0123456789abcdef0123456789abcdef');
    await store.save([secret]);
    expect(await store.load()).toEqual([secret]);
    for (const c of calls) {
      expect(c.script.includes(secret.toString('base64'))).toBe(false);
      expect(c.script).toContain('DataProtectionScope]::CurrentUser');
    }
    expect(calls[0]?.stdin).toBe(secret.toString('base64'));
    expect(readdirSync(data)).toEqual(['backup-key.dpapi']);
    expect(dpapiScript('Unprotect')).toContain('::Unprotect(');
  });
});
