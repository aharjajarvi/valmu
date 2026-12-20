// The Node.js runtime of a package (D-020): the official archive from nodejs.org, checked against
// the published SHASUMS256.txt and against the SHA-256 pinned in packaging/runtime.json, then
// cached in dist/runtime-cache/. Only `node(.exe)` and `LICENSE` are taken from it, unchanged.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readTarGz, readZip } from './archive.ts';

export type Target = 'win-x64' | 'linux-x64' | 'linux-arm64';
export const TARGETS: readonly Target[] = ['win-x64', 'linux-x64', 'linux-arm64'];

export interface RuntimeTarget {
  archive: string;
  sha256: string;
  binary: string;
  licence: string;
  binarySumsName?: string;
  binarySha256?: string;
}

export interface RuntimePin {
  version: string;
  baseUrl: string;
  targets: Record<Target, RuntimeTarget>;
}

export interface Runtime {
  version: string;
  binary: Buffer;
  licence: Buffer;
  archiveSha256: string;
  binarySha256: string;
}

export const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/** The SHA-256 that a SHASUMS256.txt lists for `name`, or undefined. */
export function sumFor(sums: string, name: string): string | undefined {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line.trim());
    if (m?.[2] === name) return m[1];
  }
  return undefined;
}

export function readPin(root: string): RuntimePin {
  return JSON.parse(readFileSync(path.join(root, 'packaging', 'runtime.json'), 'utf8')) as RuntimePin;
}

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed: ${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Returns the runtime of `target`. Downloads the archive and SHASUMS256.txt when they are not in
 * `cacheDir`. Every call, cached or not, checks the archive against both checksums.
 */
export async function getRuntime(root: string, target: Target, cacheDir: string, log: (line: string) => void): Promise<Runtime> {
  const pin = readPin(root);
  const t = pin.targets[target];
  mkdirSync(cacheDir, { recursive: true });
  const sumsFile = path.join(cacheDir, `SHASUMS256-v${pin.version}.txt`);
  const archiveFile = path.join(cacheDir, t.archive);
  if (!existsSync(sumsFile)) {
    log(`downloading ${pin.baseUrl}SHASUMS256.txt`);
    writeFileSync(sumsFile, await download(`${pin.baseUrl}SHASUMS256.txt`));
  }
  if (!existsSync(archiveFile)) {
    log(`downloading ${pin.baseUrl}${t.archive}`);
    const data = await download(`${pin.baseUrl}${t.archive}`);
    writeFileSync(`${archiveFile}.part`, data);
    renameSync(`${archiveFile}.part`, archiveFile);
  }
  const sums = readFileSync(sumsFile, 'utf8');
  const archive = readFileSync(archiveFile);
  const actual = sha256(archive);
  const published = sumFor(sums, t.archive);
  if (published !== t.sha256) {
    throw new Error(`SHASUMS256.txt lists ${published ?? 'nothing'} for ${t.archive}; packaging/runtime.json pins ${t.sha256}`);
  }
  if (actual !== t.sha256) {
    throw new Error(`${archiveFile} has SHA-256 ${actual}, expected ${t.sha256}. Delete it and run the package command again.`);
  }
  const wanted = new Set([t.binary, t.licence]);
  const entries = t.archive.endsWith('.zip') ? readZip(archive, wanted) : readTarGz(archive, wanted);
  const binary = entries.find((e) => e.name === t.binary)?.data;
  const licence = entries.find((e) => e.name === t.licence)?.data;
  if (!binary || !licence) throw new Error(`${t.archive} lacks ${t.binary} or ${t.licence}`);
  const binarySha256 = sha256(binary);
  if (t.binarySha256 && t.binarySumsName) {
    // The Windows binary is also published on its own; it must be the same file.
    if (sumFor(sums, t.binarySumsName) !== t.binarySha256 || binarySha256 !== t.binarySha256) {
      throw new Error(`${t.binary} in ${t.archive} differs from the published ${t.binarySumsName}`);
    }
  }
  return { version: pin.version, binary, licence, archiveSha256: actual, binarySha256 };
}
