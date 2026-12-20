// `npm run timing:attachments -- --gb <n>` (task T-036, O1, C1): how long the server takes to answer
// `GET /api/health` when a workspace holds `<n>` GB of stored attachment files.
//
// It seeds one workspace in a new folder of the system temp folder, writes `<n>` GB of generated
// files into its attachment folder (`--file-mb`, default 10 MB per file, each with its own content),
// adds one attachment row per file through the write path, then starts the server from a bundle of
// the current sources and measures, from the spawn of the server process:
//   - `listening`: the server's "listening" line;
//   - `health`: the first answer of `GET /api/health`;
//   - `hashDone`: the end of the background hash of the attachment files (T-036), when the health
//     answer reports one.
// It refuses to start when the disk lacks the space plus 2 GB, and removes the folder at the end,
// also on failure. Not part of `check`: 10 GB take minutes to write. `--keep` leaves the folder.
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync, statfsSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ATTACHMENT_DIR, attachmentEntity, createEntity, openDatabase, WORKSPACE_DB_FILE, writeBatch } from '@valmu/server';
import { buildServerBundle, DEFAULT_TEST_CLOCK, SERVER_BUNDLE_ENV, seedDataDirectory, startIsolatedInstance } from '@valmu/testkit';

const { values } = parseArgs({
  options: {
    gb: { type: 'string', default: '1' },
    'file-mb': { type: 'string', default: '10' },
    keep: { type: 'boolean', default: false },
  },
});
const gb = Number(values.gb);
const fileMb = Number(values['file-mb']);
if (!(gb > 0) || !(fileMb > 0)) throw new Error('--gb and --file-mb must be positive numbers');
const MB = 1024 * 1024;
const totalBytes = Math.round(gb * 1024 * MB);
const fileBytes = Math.round(fileMb * MB);
const fileCount = Math.ceil(totalBytes / fileBytes);

const stats = statfsSync(tmpdir());
const free = stats.bavail * stats.bsize;
if (free < totalBytes + 2 * 1024 * MB) {
  throw new Error(`not enough free disk space in ${tmpdir()}: ${(free / 1024 ** 3).toFixed(1)} GB free, ${(gb + 2).toFixed(1)} GB needed`);
}

const dataDir = mkdtempSync(path.join(tmpdir(), 'valmu-timing-'));
const out = (line: Record<string, unknown>) => console.log(JSON.stringify(line));
out({ step: 'start', dataDir, gb, fileMb, fileCount, freeGb: Number((free / 1024 ** 3).toFixed(1)) });
const bundle = await buildServerBundle();
process.env[SERVER_BUNDLE_ENV] = bundle.file;
try {
  // One seeded workspace; its database gets one attachment row per generated file.
  const seeded = seedDataDirectory(dataDir, { seed: 1, clock: DEFAULT_TEST_CLOCK, workspaces: 1 });
  const workspace = seeded.workspaces[0];
  const owner = seeded.users[0];
  if (!workspace || !owner) throw new Error('seed: no workspace');
  const folder = path.join(dataDir, workspace.dir, ATTACHMENT_DIR);
  mkdirSync(folder, { recursive: true });

  const written = Date.now();
  const block = randomBytes(MB);
  const files: { sha256: string; size: number }[] = [];
  for (let i = 0; i < fileCount; i++) {
    const size = Math.min(fileBytes, totalBytes - i * fileBytes);
    const temporary = path.join(folder, `.timing-${i}`);
    const hash = createHash('sha256');
    const fd = openSync(temporary, 'w');
    try {
      // Every file differs: the first 8 bytes of each block hold the file number.
      block.writeUInt32LE(i, 0);
      for (let at = 0; at < size; at += MB) {
        const part = block.subarray(0, Math.min(MB, size - at));
        writeSync(fd, part);
        hash.update(part);
      }
    } finally {
      closeSync(fd);
    }
    const sha256 = hash.digest('hex');
    renameSync(temporary, path.join(folder, sha256));
    files.push({ sha256, size });
  }
  out({ step: 'files written', seconds: (Date.now() - written) / 1000 });

  const db = openDatabase(path.join(dataDir, workspace.dir, WORKSPACE_DB_FILE));
  try {
    const now = new Date(DEFAULT_TEST_CLOCK);
    const ctx = { db, clock: { now: () => now }, userId: owner.id };
    const inbox = db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string;
    writeBatch(ctx, () => {
      for (const [i, f] of files.entries()) {
        createEntity(ctx, attachmentEntity, {
          ownerEntity: 'container',
          ownerId: inbox,
          filename: `kuvakaappaus-${i}.png`,
          mime: 'image/png',
          size: f.size,
          sha256: f.sha256,
          storage: 'copy',
          fileRoot: null,
          path: null,
        });
      }
    });
  } finally {
    db.close();
  }

  const spawned = Date.now();
  let listening = 0;
  const instance = await startIsolatedInstance({
    dataDir,
    startTimeoutMs: 30 * 60_000,
    onLine: (line) => {
      if (!listening && line.text.includes('"msg":"listening"')) listening = Date.now();
    },
  });
  try {
    const first = await instance.api('/api/health');
    const health = Date.now();
    let body = (await first.json()) as { invariants: { ok: boolean }; attachmentHash?: { state: string; hashedBytes: number } };
    out({ step: 'health', status: first.status, listeningSeconds: (listening - spawned) / 1000, healthSeconds: (health - spawned) / 1000, invariantsOk: body.invariants.ok, attachmentHash: body.attachmentHash });
    if (body.attachmentHash) {
      while (body.attachmentHash?.state !== 'done') {
        await new Promise((r) => setTimeout(r, 250));
        body = (await (await instance.api('/api/health')).json()) as typeof body;
      }
      out({ step: 'background hash done', hashDoneSeconds: (Date.now() - spawned) / 1000, invariantsOk: body.invariants.ok, attachmentHash: body.attachmentHash });
    }
  } finally {
    await instance.stop();
  }
} finally {
  bundle.dispose();
  if (values.keep) out({ step: 'kept', dataDir });
  else rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
