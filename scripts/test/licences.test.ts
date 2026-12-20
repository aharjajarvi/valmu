import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkLicences, isApproved } from '../licences.ts';

describe('isApproved (spec § 15)', () => {
  it.each(['MIT', 'Apache-2.0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '(MIT OR GPL-3.0)', 'MIT AND ISC'])(
    'approves %s',
    (expr) => expect(isApproved(expr)).toBe(true),
  );
  it.each(['GPL-3.0-only', 'AGPL-3.0', 'MPL-2.0', 'BlueOak-1.0.0', 'MIT AND GPL-2.0', 'UNLICENSED', 'SEE LICENSE IN x', ''])(
    'refuses %s',
    (expr) => expect(isApproved(expr)).toBe(false),
  );
  it('refuses an exception clause', () => {
    expect(isApproved('Apache-2.0 WITH LLVM-exception')).toBe(false);
  });
});

describe('checkLicences', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  });

  function fixtureRepo(packages: Record<string, Record<string, unknown>>, declared: string[]): string {
    const root = mkdtempSync(path.join(tmpdir(), 'valmu-licences-'));
    roots.push(root);
    const deps = Object.fromEntries(declared.map((d) => [d, '*']));
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture', dependencies: deps }));
    for (const [rel, pkg] of Object.entries(packages)) {
      const dir = path.join(root, 'node_modules', ...rel.split('/'));
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
    }
    return root;
  }

  it('passes a tree of approved licences, including scoped and nested packages', () => {
    const root = fixtureRepo(
      {
        a: { name: 'a', version: '1.0.0', license: 'MIT' },
        '@s/b': { name: '@s/b', version: '1.0.0', license: 'Apache-2.0' },
        'a/node_modules/c': { name: 'c', version: '1.0.0', licenses: [{ type: 'BSD-3-Clause' }] },
      },
      ['a', '@s/b'],
    );
    const report = checkLicences(root);
    expect(report.checked.map((p) => p.name).sort()).toEqual(['@s/b', 'a', 'c']);
    expect(report.violations).toEqual([]);
  });

  it('fails on a GPL package nested anywhere in the tree', () => {
    const root = fixtureRepo(
      {
        a: { name: 'a', version: '1.0.0', license: 'MIT' },
        'a/node_modules/gpl-dep': { name: 'gpl-dep', version: '2.0.0', license: 'GPL-3.0-or-later' },
      },
      ['a'],
    );
    expect(checkLicences(root).violations.map((v) => v.name)).toEqual(['gpl-dep']);
  });

  it('fails on a package with no licence field and on a declared but missing package', () => {
    const root = fixtureRepo({ a: { name: 'a', version: '1.0.0' } }, ['a', 'missing']);
    const reasons = checkLicences(root).violations.map((v) => `${v.name}: ${v.reason}`);
    expect(reasons).toEqual(['a: no licence field', 'missing: declared but not installed; run npm install']);
  });
});
