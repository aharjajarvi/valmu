// Names and places of the packages (`T-018`). Kept apart from scripts/package.ts, which loads Vite:
// the release command imports only this file, because a loaded Rollup native module would lock
// node_modules on Windows and make its `npm ci` fail with EPERM.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { type Target, TARGETS } from './runtime.ts';

export const ROOT = path.resolve(import.meta.dirname, '..', '..');
export const PACKAGE_DIR = path.join(ROOT, 'dist', 'package');

export const APP_VERSION: string = (JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
export const packageName = (target: Target, version = APP_VERSION): string => `valmu-${version}-${target}`;
export const archiveName = (target: Target, version = APP_VERSION): string =>
  `${packageName(target, version)}${target.startsWith('win') ? '.zip' : '.tar.gz'}`;

export function hostTarget(): Target {
  const t = `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;
  if (!(TARGETS as readonly string[]).includes(t)) throw new Error(`no package target for ${process.platform}-${process.arch}`);
  return t as Target;
}
