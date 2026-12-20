// Server log: one JSON object per line. `info` goes to stdout, `warn` and `error` to stderr.
// The end-to-end fixtures fail a test on any `error` line (spec § 12.8).
// The running server also writes every line to the log files of the data directory (log-files.ts).
// Fields are IDs, never note or task content (spec § 11).
import type { Clock } from './clock.ts';

export type LogLevel = 'info' | 'warn' | 'error';

export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

export function createLogger(clock: Clock, write: (level: LogLevel, line: string) => void = defaultWrite): Logger {
  const log = (level: LogLevel, msg: string, fields?: Record<string, unknown>): void => {
    write(level, JSON.stringify({ time: clock.now().toISOString(), level, msg, ...fields }));
  };
  return {
    info: (msg, fields) => log('info', msg, fields),
    warn: (msg, fields) => log('warn', msg, fields),
    error: (msg, fields) => log('error', msg, fields),
  };
}

/** Writes `info` to stdout, `warn` and `error` to stderr. */
export function defaultWrite(level: LogLevel, line: string): void {
  if (level === 'info') process.stdout.write(`${line}\n`);
  else process.stderr.write(`${line}\n`);
}

/** A write function that passes every line to each of `writers`. */
export function teeWrite(...writers: ((level: LogLevel, line: string) => void)[]): (level: LogLevel, line: string) => void {
  return (level, line) => {
    for (const w of writers) w(level, line);
  };
}

/**
 * Log fields for an error without its message. A message can quote user content (the JSON
 * parser's does), and the log holds IDs only (spec § 11). Name and stack frames are kept.
 */
export function errorFields(err: unknown): { error: string; stack: string[] } {
  if (!(err instanceof Error)) return { error: typeof err, stack: [] };
  const frames = (err.stack ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('at '));
  return { error: err.name, stack: frames };
}
