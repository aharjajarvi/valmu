// Licence check (spec § 15, AGENTS.md § 8): every installed package must carry a licence
// from the approved list. Used by `npm run licences`, `npm run build` and `npm run check`.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/** SPDX identifiers approved by spec § 15 and AGENTS.md § 8 (MIT, Apache-2.0, BSD, ISC). */
export const APPROVED_LICENCES: readonly string[] = [
  'MIT',
  'Apache-2.0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
];

export interface PackageLicence {
  name: string;
  version: string;
  licence: string;
  path: string;
}

export interface LicenceViolation extends PackageLicence {
  reason: string;
}

export interface LicenceReport {
  checked: PackageLicence[];
  violations: LicenceViolation[];
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function licenceOf(pkg: Record<string, unknown>): string {
  const field = pkg['license'] ?? pkg['licenses'];
  if (typeof field === 'string') return field.trim();
  if (Array.isArray(field)) {
    const types = field
      .map((entry: unknown) =>
        typeof entry === 'object' && entry !== null ? (entry as { type?: unknown }).type : entry,
      )
      .filter((t): t is string => typeof t === 'string');
    return types.length > 0 ? `(${types.join(' OR ')})` : '';
  }
  if (typeof field === 'object' && field !== null) {
    const type = (field as { type?: unknown }).type;
    if (typeof type === 'string') return type.trim();
  }
  return '';
}

/**
 * Evaluates an SPDX licence expression against the approved list.
 * `A OR B` passes when either side passes; `A AND B` needs both; `WITH` exceptions are refused.
 */
export function isApproved(expression: string, approved: readonly string[] = APPROVED_LICENCES): boolean {
  const tokens = expression.replace(/[()]/g, (p) => ` ${p} `).split(/\s+/).filter(Boolean);
  let pos = 0;
  const peek = (): string | undefined => tokens[pos];
  const parsePrimary = (): boolean => {
    const token = tokens[pos++];
    if (token === undefined) return false;
    if (token === '(') {
      const value = parseOr();
      if (tokens[pos++] !== ')') throw new Error('unbalanced parentheses');
      return value;
    }
    if (peek()?.toUpperCase() === 'WITH') {
      pos += 2;
      return false;
    }
    return approved.includes(token);
  };
  const parseAnd = (): boolean => {
    let value = parsePrimary();
    while (peek()?.toUpperCase() === 'AND') {
      pos++;
      const right = parsePrimary();
      value = value && right;
    }
    return value;
  };
  const parseOr = (): boolean => {
    let value = parseAnd();
    while (peek()?.toUpperCase() === 'OR') {
      pos++;
      const right = parseAnd();
      value = value || right;
    }
    return value;
  };
  try {
    const result = parseOr();
    return pos === tokens.length && result;
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Lists every package directory under a `node_modules` folder, including nested ones. */
function collectPackages(nodeModules: string, out: string[]): void {
  if (!isDirectory(nodeModules)) return;
  for (const entry of readdirSync(nodeModules)) {
    if (entry.startsWith('.')) continue;
    const full = join(nodeModules, entry);
    if (entry.startsWith('@')) {
      if (!isDirectory(full)) continue;
      for (const scoped of readdirSync(full)) {
        const pkgDir = join(full, scoped);
        if (isDirectory(pkgDir)) {
          out.push(pkgDir);
          collectPackages(join(pkgDir, 'node_modules'), out);
        }
      }
    } else if (isDirectory(full)) {
      out.push(full);
      collectPackages(join(full, 'node_modules'), out);
    }
  }
}

/** Names of this repository's own workspace packages, which are not third-party dependencies. */
function workspaceNames(root: string): Set<string> {
  const names = new Set<string>();
  const rootPkg = readJson(join(root, 'package.json'));
  const patterns = Array.isArray(rootPkg?.['workspaces']) ? (rootPkg['workspaces'] as string[]) : [];
  for (const pattern of patterns) {
    const base = pattern.replace(/\/\*$/, '');
    const dirs = pattern.endsWith('/*') && isDirectory(join(root, base))
      ? readdirSync(join(root, base)).map((d) => join(root, base, d))
      : [join(root, base)];
    for (const dir of dirs) {
      const pkg = readJson(join(dir, 'package.json'));
      if (typeof pkg?.['name'] === 'string') names.add(pkg['name']);
    }
  }
  return names;
}

/** Declared dependency names of the root and every workspace, to catch a declared but missing package. */
function declaredDependencies(root: string): Map<string, string> {
  const declared = new Map<string, string>();
  const rootFile = join(root, 'package.json');
  const files = [rootFile];
  const rootPkg = readJson(rootFile);
  const patterns = Array.isArray(rootPkg?.['workspaces']) ? (rootPkg['workspaces'] as string[]) : [];
  for (const pattern of patterns) {
    const base = pattern.replace(/\/\*$/, '');
    if (!isDirectory(join(root, base))) continue;
    if (pattern.endsWith('/*')) {
      for (const d of readdirSync(join(root, base))) files.push(join(root, base, d, 'package.json'));
    } else {
      files.push(join(root, base, 'package.json'));
    }
  }
  for (const file of files) {
    const pkg = readJson(file);
    if (!pkg) continue;
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const deps = pkg[field];
      if (deps && typeof deps === 'object') {
        for (const name of Object.keys(deps)) declared.set(name, file);
      }
    }
  }
  return declared;
}

export function checkLicences(root: string): LicenceReport {
  const own = workspaceNames(root);
  const dirs: string[] = [];
  collectPackages(join(root, 'node_modules'), dirs);
  const checked: PackageLicence[] = [];
  const violations: LicenceViolation[] = [];
  const installed = new Set<string>();
  for (const dir of dirs) {
    const pkg = readJson(join(dir, 'package.json'));
    if (!pkg || typeof pkg['name'] !== 'string') continue;
    const name = pkg['name'];
    installed.add(name);
    if (own.has(name)) continue;
    const entry: PackageLicence = {
      name,
      version: typeof pkg['version'] === 'string' ? pkg['version'] : '?',
      licence: licenceOf(pkg),
      path: dir,
    };
    checked.push(entry);
    if (entry.licence === '') {
      violations.push({ ...entry, reason: 'no licence field' });
    } else if (!isApproved(entry.licence)) {
      violations.push({ ...entry, reason: `licence "${entry.licence}" is not on the approved list` });
    }
  }
  for (const [name, file] of declaredDependencies(root)) {
    if (!installed.has(name) && !existsSync(join(root, 'node_modules', name))) {
      violations.push({ name, version: '?', licence: '', path: file, reason: 'declared but not installed; run npm install' });
    }
  }
  return { checked, violations };
}
