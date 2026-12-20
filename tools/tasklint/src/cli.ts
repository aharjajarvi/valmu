// Entry point: node src/cli.ts <lint | generate [--check] | next-id | viewer [--out <file>]> [--root <dir>]
// Exit codes: 0 success; 1 lint violation or (with --check) index out of date; 2 usage or file error.

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate, tableDiff } from './generate.ts';
import { formatViolation, lintRepo } from './lint.ts';
import { nextIds } from './nextid.ts';
import { defaultRoot, loadTasks } from './repo.ts';
import { VIEWER_OUT, writeViewerData } from './viewer.ts';

const USAGE = 'usage: node src/cli.ts <lint | generate [--check] | next-id | viewer [--out <file>]> [--root <repository root>]';

export function main(argv: string[], log: (s: string) => void = console.log, err: (s: string) => void = console.error): number {
  const args = [...argv];
  let root = defaultRoot();
  const ri = args.indexOf('--root');
  if (ri >= 0) {
    if (!args[ri + 1]) {
      err(USAGE);
      return 2;
    }
    root = resolve(args[ri + 1]);
    args.splice(ri, 2);
  }
  let out = VIEWER_OUT;
  const oi = args.indexOf('--out');
  if (oi >= 0) {
    if (!args[oi + 1]) {
      err(USAGE);
      return 2;
    }
    out = args[oi + 1];
    args.splice(oi, 2);
  }
  const check = args.includes('--check');
  const rest = args.filter((a) => a !== '--check');
  const cmd = rest[0];
  if (rest.length !== 1 || (check && cmd !== 'generate') || (oi >= 0 && cmd !== 'viewer')) {
    err(USAGE);
    return 2;
  }
  try {
    switch (cmd) {
      case 'lint': {
        const vs = lintRepo(root);
        for (const v of vs) log(formatViolation(v));
        const errors = vs.filter((v) => v.severity === 'error').length;
        const warnings = vs.length - errors;
        log(`tasklint: ${loadTasks(root).length} task files checked, ${errors} errors, ${warnings} warnings`);
        return errors > 0 ? 1 : 0;
      }
      case 'generate': {
        const r = generate(root, { check });
        if (check) {
          if (!r.changed) {
            log('tasklint: docs/TASKS.md index is up to date');
            return 0;
          }
          log('tasklint: docs/TASKS.md index differs from the task files (- current, + generated):');
          for (const l of tableDiff(r.before, r.after)) log(l);
          return 1;
        }
        log(r.changed ? 'tasklint: docs/TASKS.md index rewritten' : 'tasklint: docs/TASKS.md index already up to date');
        // The viewer's data follows every generate, so it is as new as the index (D-069). A failure here
        // does not fail the index, which is already written.
        try {
          const v = writeViewerData(root);
          log(`tasklint: ${v.path} written: ${v.docs} documents, ${v.files} files, ${Math.round(v.bytes / 1024)} KB`);
        } catch (e) {
          err(`tasklint: viewer data not written: ${(e as Error).message}`);
        }
        return 0;
      }
      case 'next-id': {
        const n = nextIds(root);
        log(n.task);
        log(n.question);
        log(n.decision);
        return 0;
      }
      case 'viewer': {
        const r = writeViewerData(root, out);
        log(`tasklint: ${r.path} written: ${r.docs} documents, ${r.files} files, ${Math.round(r.bytes / 1024)} KB`);
        return 0;
      }
      default:
        err(USAGE);
        return 2;
    }
  } catch (e) {
    err(`tasklint: ${(e as Error).message}`);
    return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
