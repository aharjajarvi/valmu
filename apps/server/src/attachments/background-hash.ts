// The background hash of the stored attachment files (task T-036, spec § 12.3, `D-045`).
//
// The normal start checks each stored file's existence and size only (`attachmentCheck: 'size'` of
// the invariant `attachment-files`), so that the server answers at once however many gigabytes of
// files there are. Right after the start this class reads every stored file of every open workspace
// once, without a shortcut by size or modification date (trap T1 of T-036: a file whose content
// changed and whose size and date did not), and reports each mismatch in `GET /api/health`
// (`invariants.ok` false, `attachmentHash.problems`) and in the server log, with attachment IDs and
// hashes only, never a file name or path (`D-045` "Logs").
//
// Files are read with asynchronous reads of 1 MB, one file at a time, so requests are served in
// between. The state is in memory only: each start hashes every file again.
import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import type { Clock } from '../clock.ts';
import { attachmentFileProblems, type StoredAttachmentRow, storedAttachmentRows } from '../db/invariants.ts';
import type { Db } from '../db/sqlite.ts';
import type { Logger } from '../logger.ts';
import { storedFilePath } from './store.ts';

/** Reads a whole file and returns its SHA-256; calls `onBytes` with the length of each read. */
export type FileHasher = (file: string, onBytes: (n: number) => void) => Promise<string>;

const CHUNK = 1 << 20;

/** SHA-256 of a whole file with asynchronous reads; the file is closed before the hash is returned (`D-046`). */
export const hashFileInBackground: FileHasher = async (file, onBytes) => {
  const hash = createHash('sha256');
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(CHUNK);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, CHUNK, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      onBytes(bytesRead);
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
};

/** What `GET /api/health` reports of the background hash (`HealthResponse.attachmentHash`). */
export interface AttachmentHashStatus {
  /** `waiting` until the start begins it, `running`, then `done`. */
  state: 'waiting' | 'running' | 'done';
  /** Stored files to hash (one per hash and workspace) and their bytes by the rows' sizes. */
  files: number;
  bytes: number;
  hashedFiles: number;
  hashedBytes: number;
  startedAt: string | null;
  finishedAt: string | null;
  /** Problems found so far; each makes `invariants.ok` false. */
  problems: number;
}

export interface AttachmentHashProblem {
  database: string;
  invariant: 'attachment-files';
  problem: string;
}

interface Job {
  workspaceId: string;
  workspaceDir: string;
  sha256: string;
  rows: StoredAttachmentRow[];
  /** Set by `forget`: the result is not used. */
  skip: boolean;
}

export interface BackgroundAttachmentHashOptions {
  dataDir: string;
  clock: Clock;
  logger?: Logger;
  /** The file hasher; tests inject one that waits or counts. */
  hasher?: FileHasher;
}

export class BackgroundAttachmentHash {
  private readonly dataDir: string;
  private readonly clock: Clock;
  private readonly logger: Logger | undefined;
  private readonly hasher: FileHasher;
  private jobs: Job[] = [];
  private found: AttachmentHashProblem[] = [];
  private state: AttachmentHashStatus['state'] = 'waiting';
  private bytes = 0;
  private hashedFiles = 0;
  private hashedBytes = 0;
  private startedAt: string | null = null;
  private finishedAt: string | null = null;
  private stopped = false;
  private run: Promise<void> | undefined;

  constructor(options: BackgroundAttachmentHashOptions) {
    this.dataDir = options.dataDir;
    this.clock = options.clock;
    this.logger = options.logger;
    this.hasher = options.hasher ?? hashFileInBackground;
  }

  /**
   * Reads the copied attachment rows of each workspace now (synchronously), then hashes their files
   * in the background. Returns the promise of the whole run; it never rejects. Called once.
   */
  start(workspaces: readonly { id: string; dir: string; db: Db }[]): Promise<void> {
    if (this.run) return this.run;
    for (const w of workspaces) {
      const hasTable = w.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'attachment'").get();
      if (!hasTable) continue;
      const bySha = new Map<string, StoredAttachmentRow[]>();
      for (const r of storedAttachmentRows(w.db)) bySha.set(r.sha256, [...(bySha.get(r.sha256) ?? []), r]);
      for (const [sha256, rows] of bySha) {
        this.jobs.push({ workspaceId: w.id, workspaceDir: w.dir, sha256, rows, skip: false });
        this.bytes += rows[0]?.size ?? 0;
      }
    }
    this.state = 'running';
    this.startedAt = this.clock.now().toISOString();
    this.logger?.info('attachment hash started', { files: this.jobs.length, bytes: this.bytes });
    this.run = this.hashAll();
    return this.run;
  }

  private async hashAll(): Promise<void> {
    const began = Date.now();
    for (const job of this.jobs) {
      if (this.stopped) return;
      if (job.skip) continue;
      const problems = await this.check(job);
      this.hashedFiles += 1;
      if (job.skip || problems.length === 0) continue;
      this.found.push(...problems.map((problem) => ({ database: job.workspaceId, invariant: 'attachment-files' as const, problem })));
      this.logger?.error('attachment file check failed', { workspace: job.workspaceId, invariant: 'attachment-files', problems });
    }
    if (this.stopped) return;
    this.state = 'done';
    this.finishedAt = this.clock.now().toISOString();
    this.logger?.info('attachment hash finished', {
      files: this.hashedFiles,
      bytes: this.hashedBytes,
      problems: this.found.length,
      durationMs: Date.now() - began,
    });
  }

  /** The problem lines of one stored file, the same as those of the invariant `attachment-files`. */
  private async check(job: Job): Promise<string[]> {
    const file = storedFilePath(this.dataDir, job.workspaceDir, job.sha256);
    if (!file) return job.rows.flatMap((r) => attachmentFileProblems(r, null));
    let size: number;
    try {
      size = (await stat(file)).size;
    } catch {
      // Removed since the path was resolved: the same line as a missing file.
      return job.rows.flatMap((r) => attachmentFileProblems(r, null));
    }
    try {
      const sha256 = await this.hasher(file, (n) => {
        this.hashedBytes += n;
      });
      return job.rows.flatMap((r) => attachmentFileProblems(r, { size, sha256 }));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? 'error';
      return job.rows.map((r) => `attachment ${r.id}: the file ${r.sha256} could not be read (${code})`);
    }
  }

  status(): AttachmentHashStatus {
    return {
      state: this.state,
      files: this.jobs.length,
      bytes: this.bytes,
      hashedFiles: this.hashedFiles,
      hashedBytes: this.hashedBytes,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      problems: this.found.length,
    };
  }

  /** The problems found so far, in the order found. */
  problems(): AttachmentHashProblem[] {
    return [...this.found];
  }

  /**
   * A full check of every file ran since (`POST /api/invariants/check`): its result replaces the
   * problems found so far. Files not hashed yet are still hashed.
   */
  clearProblems(): void {
    this.found = [];
  }

  /** A workspace was restored (T-029): its files were checked by the restore; nothing of it is hashed or reported from here. */
  forget(workspaceId: string): void {
    for (const job of this.jobs) if (job.workspaceId === workspaceId) job.skip = true;
    this.found = this.found.filter((p) => p.database !== workspaceId);
  }

  /** Stops after the file being read; resolves when no file is open. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.run;
  }
}
