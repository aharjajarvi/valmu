// THIRD-PARTY-NOTICES.md of a package (`T-018` C2): every npm package whose code is in the
// package, found from the module list of the bundler, plus the packages copied as files
// (better-sqlite3) and the Node.js runtime. A package without an approved licence or without a
// licence text stops the build.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isApproved } from '../licences.ts';

export interface NoticePackage {
  name: string;
  version: string;
  licence: string;
  /** Where the code is used: `server`, `client`, `runtime`, … */
  usedIn: string[];
  homepage: string | undefined;
  licenceFiles: { file: string; text: string }[];
  /** True when the package has no licence file and the standard text of its licence is given instead. */
  standardText?: boolean;
  /** True when the package has no licence file and a text kept for it in `packaging/licences/` is given instead (T-028). */
  repositoryText?: boolean;
}

/**
 * The standard text of an SPDX licence, for a package that ships no licence file
 * (`drizzle-orm` 0.45 ships none). Only licences without a copyright line in their text qualify.
 */
export type StandardTexts = Readonly<Record<string, string>>;

/**
 * Licence texts kept in the repository for one package version (`name@version`) that ships no
 * licence file and whose licence has a copyright line (`snowball-stemmers` 0.6.0, ISC; T-028).
 */
export type PackageTexts = Readonly<Record<string, { file: string; text: string }>>;

const LICENCE_FILE = /^(licen[cs]e|copying|notice)([-._].*)?$/i;

/**
 * The package root of a module ID, or undefined for the app's own code. Uses the last
 * `node_modules` segment of the path, so a nested `package.json` inside a package is not taken
 * for a package of its own.
 */
export function packageRootOf(moduleId: string): string | undefined {
  const id = moduleId.replace(/^\0/, '').split('?')[0]?.replace(/\\/g, '/') ?? '';
  const at = id.lastIndexOf('/node_modules/');
  if (at < 0) return undefined;
  const rest = id.slice(at + '/node_modules/'.length).split('/');
  const nameParts = rest[0]?.startsWith('@') ? rest.slice(0, 2) : rest.slice(0, 1);
  if (nameParts.length === 0 || nameParts.some((p) => !p)) return undefined;
  return `${id.slice(0, at)}/node_modules/${nameParts.join('/')}`;
}

function homepageOf(pkg: Record<string, unknown>): string | undefined {
  if (typeof pkg['homepage'] === 'string') return pkg['homepage'];
  const repo = pkg['repository'];
  if (typeof repo === 'string') return repo;
  if (repo && typeof repo === 'object' && typeof (repo as { url?: unknown }).url === 'string') return (repo as { url: string }).url;
  return undefined;
}

/** Reads one package's name, version, licence and licence files. */
export function readNoticePackage(root: string, usedIn: string): NoticePackage {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
  const licence = typeof pkg['license'] === 'string' ? pkg['license'] : '';
  const licenceFiles = readdirSync(root)
    .filter((f) => LICENCE_FILE.test(f))
    .sort()
    .map((file) => ({ file, text: readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n').trim() }));
  return {
    name: String(pkg['name']),
    version: String(pkg['version']),
    licence,
    usedIn: [usedIn],
    homepage: homepageOf(pkg),
    licenceFiles,
  };
}

/** Adds the standard licence text, or the text kept for it, to a package that has no licence file of its own. */
export function withStandardText(p: NoticePackage, standardTexts: StandardTexts, packageTexts: PackageTexts = {}): NoticePackage {
  const own = packageTexts[`${p.name}@${p.version}`];
  if (p.licenceFiles.length === 0 && own !== undefined) return { ...p, repositoryText: true, licenceFiles: [{ file: own.file, text: own.text.replace(/\r\n/g, '\n').trim() }] };
  const text = standardTexts[p.licence];
  if (p.licenceFiles.length > 0 || text === undefined) return p;
  return { ...p, standardText: true, licenceFiles: [{ file: `standard text of ${p.licence}`, text: text.trim() }] };
}

/** Collects the packages of `moduleIds`, merged by name and version. */
export function collectPackages(
  groups: { usedIn: string; moduleIds: Iterable<string> }[],
  standardTexts: StandardTexts = {},
  packageTexts: PackageTexts = {},
): NoticePackage[] {
  const byKey = new Map<string, NoticePackage>();
  for (const { usedIn, moduleIds } of groups) {
    const roots = new Set<string>();
    for (const id of moduleIds) {
      const r = packageRootOf(id);
      if (r) roots.add(r);
    }
    for (const r of roots) {
      if (!existsSync(path.join(r, 'package.json'))) throw new Error(`no package.json in ${r}`);
      const p = withStandardText(readNoticePackage(r, usedIn), standardTexts, packageTexts);
      const key = `${p.name}@${p.version}`;
      const seen = byKey.get(key);
      if (seen) {
        if (!seen.usedIn.includes(usedIn)) seen.usedIn.push(usedIn);
      } else byKey.set(key, p);
    }
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/** Problems that stop the build: an unapproved licence, or no licence text. */
export function noticeProblems(packages: readonly NoticePackage[]): string[] {
  const problems: string[] = [];
  for (const p of packages) {
    if (p.name === 'Node.js') continue; // The runtime: its own licence file, checked by the caller.
    if (!p.licence || !isApproved(p.licence)) problems.push(`${p.name}@${p.version}: licence "${p.licence}" is not approved`);
    if (p.licenceFiles.length === 0 || p.licenceFiles.every((f) => f.text.length === 0)) {
      problems.push(`${p.name}@${p.version}: no licence text in the package`);
    }
  }
  return problems;
}

export function renderNotices(appVersion: string, packages: readonly NoticePackage[]): string {
  const lines: string[] = [
    '# Third-party notices',
    '',
    `Valmu ${appVersion} contains the third-party software listed here. Each part is used under its own licence, whose full text follows.`,
    'Valmu itself is proprietary (see the licence of the Valmu repository).',
    '',
    '| Package | Version | Licence | Used in |',
    '|---|---|---|---|',
  ];
  for (const p of packages) lines.push(`| ${p.name} | ${p.version} | ${p.licence} | ${p.usedIn.join(', ')} |`);
  for (const p of packages) {
    lines.push('', `## ${p.name} ${p.version}`, '', `Licence: ${p.licence}.${p.homepage ? ` Source: ${p.homepage}` : ''}`);
    if (p.standardText) lines.push('', `The package contains no licence file; the standard text of ${p.licence} follows.`);
    if (p.repositoryText) lines.push('', 'The package contains no licence file; the text kept for it in the Valmu repository follows.');
    for (const f of p.licenceFiles) lines.push('', `\`${f.file}\`:`, '', '````text', f.text, '````');
  }
  lines.push('');
  return lines.join('\n');
}

/** The folder of the texts kept for `snowball-stemmers` 0.6.0 (T-028), relative to the repository root. */
export const SNOWBALL_STEMMERS_TEXTS = 'packaging/licences/snowball-stemmers-0.6.0';
/** Its upstream files, copied exactly, with their SHA-256 (line ends as LF). */
export const SNOWBALL_STEMMERS_FILES = {
  'jssnowball-LICENSE': 'd89170e8d128512d4ae832ead7ad3816ed13f000a9170661a84f1314af6a7f11',
  'snowball-COPYING': '880802872ce34f313df826e96131b1b147dcfa09c76fc82129f25503a922a678',
} as const;

const lf = (text: string): string => text.replace(/\r\n/g, '\n');

/** The notice text of `snowball-stemmers` 0.6.0: where the texts come from, then each text as retrieved. */
export function snowballStemmersNotice(root: string): { file: string; text: string } {
  const dir = path.join(root, SNOWBALL_STEMMERS_TEXTS);
  const parts = [lf(readFileSync(path.join(dir, 'SOURCES.txt'), 'utf8')).trim()];
  for (const name of Object.keys(SNOWBALL_STEMMERS_FILES)) parts.push(`${name}:`, lf(readFileSync(path.join(dir, name), 'utf8')).trim());
  return { file: `${SNOWBALL_STEMMERS_TEXTS}/`, text: parts.join('\n\n') };
}
