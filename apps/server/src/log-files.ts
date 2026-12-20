// Log files (spec § 11 "Logs"): `<data dir>/logs/valmu-YYYY-MM-DD.log`, one JSON line per event,
// a new file each day (UTC date of the server clock), files older than 14 days deleted.
// The same lines also go to stdout and stderr (logger.ts), which is what Docker collects.
import { closeSync, mkdirSync, openSync, readdirSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';
import type { Clock } from './clock.ts';

export const LOG_DIR_NAME = 'logs';
export const LOG_DAYS_KEPT = 14;
const LOG_FILE = /^valmu-(\d{4}-\d{2}-\d{2})\.log$/;

export interface LogFileSink {
  /** Appends one line to the file of the clock's current day. */
  write(line: string): void;
  close(): void;
  /** Path of the file written last. */
  currentFile(): string;
}

function day(clock: Clock): string {
  return clock.now().toISOString().slice(0, 10);
}

/** Deletes the log files more than {@link LOG_DAYS_KEPT} days older than `today` (YYYY-MM-DD). */
export function pruneLogFiles(dir: string, today: string, keep = LOG_DAYS_KEPT): string[] {
  const oldest = new Date(Date.parse(`${today}T00:00:00.000Z`) - (keep - 1) * 86_400_000).toISOString().slice(0, 10);
  const removed: string[] = [];
  for (const name of readdirSync(dir)) {
    const m = LOG_FILE.exec(name);
    if (m?.[1] && m[1] < oldest) {
      rmSync(path.join(dir, name), { force: true });
      removed.push(name);
    }
  }
  return removed;
}

export function createLogFileSink(dataDir: string, clock: Clock): LogFileSink {
  const dir = path.join(dataDir, LOG_DIR_NAME);
  mkdirSync(dir, { recursive: true });
  let openDay = '';
  let fd: number | undefined;
  let file = '';

  const ensure = (): number => {
    const today = day(clock);
    if (fd === undefined || today !== openDay) {
      if (fd !== undefined) closeSync(fd);
      openDay = today;
      file = path.join(dir, `valmu-${today}.log`);
      fd = openSync(file, 'a');
      pruneLogFiles(dir, today);
    }
    return fd;
  };

  return {
    write(line) {
      writeSync(ensure(), `${line}\n`);
    },
    close() {
      if (fd !== undefined) closeSync(fd);
      fd = undefined;
    },
    currentFile: () => {
      ensure();
      return file;
    },
  };
}
