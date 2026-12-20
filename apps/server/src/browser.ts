// Opening the user's browser, behind an interface (spec § 12.8 "Operating-system parts have
// stand-ins"). `VALMU_BROWSER_OPENER=log` selects the stand-in, which only writes a log line;
// the test kit sets it for every server it starts.
import { spawn } from 'node:child_process';
import type { Logger } from './logger.ts';

export type BrowserOpenerKind = 'system' | 'log';

export interface BrowserOpener {
  open(url: string): void;
}

/** The stand-in: records the URL in the log as `{"msg":"open browser","opener":"log","url":...}`. */
export function logOpener(logger: Logger): BrowserOpener {
  return { open: (url) => logger.info('open browser', { opener: 'log', url }) };
}

/** The real opener: the platform's default browser. Not exercised by the automated suites. */
export function systemOpener(logger: Logger): BrowserOpener {
  return {
    open(url) {
      const [command, args] =
        process.platform === 'win32'
          ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
          : process.platform === 'darwin'
            ? ['open', [url]]
            : ['xdg-open', [url]];
      logger.info('open browser', { opener: 'system', url });
      try {
        const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
        child.once('error', (err) => logger.warn('could not open the browser', { error: err.message }));
        child.unref();
      } catch (err) {
        logger.warn('could not open the browser', { error: String(err) });
      }
    },
  };
}

export function createBrowserOpener(kind: BrowserOpenerKind, logger: Logger): BrowserOpener {
  return kind === 'log' ? logOpener(logger) : systemOpener(logger);
}

/**
 * Opening a referenced file with the operating system's default program (task T-016, spec § 3.2),
 * behind the same stand-in: `VALMU_BROWSER_OPENER=log` writes a log line and starts nothing. The log
 * line names the attachment ID only, never the file name or the path (spec § 11). T-023: a file or
 * folder link is opened the same way; its log line names the link ID (`link`).
 */
export interface FileOpener {
  open(file: string, attachmentId: string, what?: 'attachment' | 'link'): void;
}

export function createFileOpener(kind: BrowserOpenerKind, logger: Logger): FileOpener {
  if (kind === 'log') return { open: (_file, id, what = 'attachment') => logger.info('open file', { opener: 'log', [what]: id }) };
  return {
    open(file, id, what = 'attachment') {
      const attachmentId = id;
      // `explorer.exe <file>` opens the file with its default program; no shell parses the path.
      const [command, args] = process.platform === 'win32' ? ['explorer.exe', [file]] : process.platform === 'darwin' ? ['open', [file]] : ['xdg-open', [file]];
      logger.info('open file', { opener: 'system', [what]: attachmentId });
      try {
        const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
        child.once('error', (err: NodeJS.ErrnoException) => logger.warn('could not open the file', { [what]: attachmentId, code: err.code ?? null }));
        child.unref();
      } catch (err) {
        logger.warn('could not open the file', { [what]: attachmentId, code: (err as NodeJS.ErrnoException).code ?? null });
      }
    },
  };
}
