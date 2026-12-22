// The rank rewrite of T-011 O7 in the move routes of projects, areas and folders (T-010; spec UC30
// "reordered", § 12.5 "many reorders in one spot still give a stable order"). Moving the same two
// rows again and again right after a fixed first row makes each new rank longer; after about 760
// moves none fits in 128 characters, and the route rewrites the ranks of every sibling.
import path from 'node:path';
import { FolderResponse, ItemWriteResponse, TreeResponse, WorkspaceListResponse } from '@valmu/schema';
import { dumpDatabaseFile, isErrorLine, type IsolatedInstance, startIsolatedInstance } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const MOVES = 1000;
/**
 * The time limit of each test (T-042 L25). A test sends 2 000 requests one after another and waits
 * for nothing else. On 2026-12-19 each took about 4 s alone on the development PC and more than the
 * suite's 30 s on the GitHub Windows runner, where the file ran beside the 300-kill test of
 * `durability.test.ts` and `container-create-ranks.test.ts`. 120 s is four times the limit that
 * the runner exceeded. D-097: 3 times that, over 4 times the 66.7 s the folder test took on the
 * Windows runner in `ci` run 51017114943.
 */
const TIMEOUT = 360_000;
const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

async function setup() {
  const instance = await startIsolatedInstance({ workspaces: 1 });
  instances.push(instance);
  const [w] = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces.map((x) => x.id);
  if (!w) throw new Error('workspace');
  const tree = async () => TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body);
  const health = async () => (await call<{ invariants: { ok: boolean } }>(instance, 'GET', '/api/health')).body.invariants.ok;
  /** Summary codes of the audit rows of one row, in version order. */
  const history = (id: string) => {
    const audit = dumpDatabaseFile(path.join(instance.dataDir, w, 'data.db')).tables['audit_log'];
    if (!audit) throw new Error('no audit_log');
    const col = (name: string) => audit.columns.indexOf(name);
    return audit.rows
      .filter((r) => r[col('entity_id')] === `'${id}'`)
      .sort((a, b) => Number(a[col('version_no')]) - Number(b[col('version_no')]))
      .map((r) => String(r[col('summary_code')]));
  };
  return { instance, w, tree, health, history };
}

describe('T-011 O7: the move routes of projects, areas and folders rewrite the ranks when no rank fits', () => {
  it(`projects: the same two moved ${MOVES} times right after the first keep a stable order; a project never moved gets new ranks`, async () => {
    const { instance, w, tree, health, history } = await setup();
    const folder = FolderResponse.parse((await call(instance, 'POST', `/api/w/${w}/folders`, { name: 'Järjestys' })).body).folder;
    const make = async (name: string) =>
      ItemWriteResponse.parse((await call(instance, 'POST', `/api/w/${w}/items`, { kind: 'project', name, folderId: folder.id })).body).item;
    const first = await make('F');
    const a = await make('A');
    const b = await make('B');
    const last = await make('Z');
    const names = async () => (await tree()).items.filter((i) => i.folderId === folder.id).map((i) => i.name);
    for (let n = 0; n < MOVES; n++) {
      const moving = n % 2 === 0 ? b : a;
      const current = (await tree()).items.find((i) => i.id === moving.id);
      const res = await call(instance, 'POST', `/api/w/${w}/items/${moving.id}/move`, { expectedVersion: current?.version, folderId: folder.id, afterId: first.id });
      expect(res.status, `move ${n + 1}: ${JSON.stringify(res.body)}`).toBe(200);
      if (n % 100 === 99) expect(await names(), `after ${n + 1} moves`).toEqual(n % 2 === 0 ? ['F', 'B', 'A', 'Z'] : ['F', 'A', 'B', 'Z']);
    }
    expect(await names()).toEqual(['F', 'A', 'B', 'Z']);
    const ranks = (await tree()).items.filter((i) => i.folderId === folder.id).map((i) => i.rank ?? '');
    expect(Math.max(...ranks.map((r) => r.length))).toBeLessThanOrEqual(128);
    // Z never moved: its new ranks came through the write path, one history row each.
    const z = history(last.id);
    expect(z.length).toBeGreaterThan(1);
    expect(z.slice(1).every((s) => s === "'update:rank'")).toBe(true);
    expect(await health()).toBe(true);
  }, TIMEOUT);

  it(`folders: the same two moved ${MOVES} times right after the first keep a stable order; a folder never moved gets new ranks`, async () => {
    const { instance, w, tree, health, history } = await setup();
    const parent = FolderResponse.parse((await call(instance, 'POST', `/api/w/${w}/folders`, { name: 'Ylä' })).body).folder;
    const make = async (name: string) =>
      FolderResponse.parse((await call(instance, 'POST', `/api/w/${w}/folders`, { name, parentFolderId: parent.id })).body).folder;
    const first = await make('F');
    const a = await make('A');
    const b = await make('B');
    const last = await make('Z');
    const children = async () => (await tree()).folders.filter((f) => f.parentFolderId === parent.id);
    for (let n = 0; n < MOVES; n++) {
      const moving = n % 2 === 0 ? b : a;
      const current = (await children()).find((f) => f.id === moving.id);
      const res = await call(instance, 'POST', `/api/w/${w}/folders/${moving.id}/move`, {
        expectedVersion: current?.version,
        parentFolderId: parent.id,
        afterId: first.id,
      });
      expect(res.status, `move ${n + 1}: ${JSON.stringify(res.body)}`).toBe(200);
      if (n % 100 === 99) expect((await children()).map((f) => f.name), `after ${n + 1} moves`).toEqual(n % 2 === 0 ? ['F', 'B', 'A', 'Z'] : ['F', 'A', 'B', 'Z']);
    }
    const final = await children();
    expect(final.map((f) => f.name)).toEqual(['F', 'A', 'B', 'Z']);
    expect(Math.max(...final.map((f) => f.rank.length))).toBeLessThanOrEqual(128);
    const z = history(last.id);
    expect(z.length).toBeGreaterThan(1);
    expect(z.slice(1).every((s) => s === "'update:rank'")).toBe(true);
    expect(await health()).toBe(true);
  }, TIMEOUT);
});
