// `npm run typecheck`: runs the TypeScript compiler (no output files) on every project.
// A new workspace adds its folder to PROJECTS.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const PROJECTS: readonly string[] = ['.', 'apps/server', 'apps/web', 'packages/schema', 'packages/testkit', 'packages/i18n', 'apps/web/test'];

export interface TscError {
  project: string;
  file: string;
  line: number;
  message: string;
}

export interface TypecheckResult {
  projects: number;
  errors: TscError[];
  output: string;
}

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');

export function runTypecheck(): TypecheckResult {
  const errors: TscError[] = [];
  let output = '';
  for (const project of PROJECTS) {
    const result = spawnSync(process.execPath, [tsc, '-p', project, '--pretty', 'false'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    const text = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    output += `## tsc -p ${project} (exit ${result.status})\n${text}\n`;
    for (const line of text.split(/\r?\n/)) {
      const m = /^(.+?)\((\d+),\d+\): error (TS\d+: .*)$/.exec(line);
      if (m?.[1] && m[2] && m[3]) {
        errors.push({ project, file: m[1].split(path.sep).join("/"), line: Number(m[2]), message: m[3] });
      }
    }
    if (result.status !== 0 && !errors.some((e) => e.project === project)) {
      errors.push({ project, file: project, line: 0, message: `tsc exited with ${result.status}: ${text.trim().slice(0, 500)}` });
    }
  }
  return { projects: PROJECTS.length, errors, output };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const result = runTypecheck();
  for (const e of result.errors) console.error(`${e.file}:${e.line}: ${e.message}`);
  console.log(`typecheck: ${result.projects} projects, ${result.errors.length} errors`);
  process.exit(result.errors.length === 0 ? 0 : 1);
}
