// The rank rewrite of T-011 O7 in the create routes of projects, areas and folders and in the pin
// route (T-035; spec UC30, § 5). A create or a pin goes last. Each append at the end adds a character
// to the rank about every 18 appends, so after about 2 300 appends no rank fits in 128 characters and
// the route rewrites the ranks of every sibling in the same batch.
//
// 3 000 creates in one list take minutes in this suite (every create reads all its siblings), so the
// tests reach the limit a cheaper way: two rows are appended in turn by the routes that also put a row
// last (a move without `afterId`, or an unpin and a pin), until the longest rank has 128 characters.
// Then new rows are created or pinned until the route rewrites the list, and more after that. Trap
// T1: a sibling that no request wrote after its create must get an `update:rank` history row, so a
// test that stops before the limit fails.
import path from 'node:path';
import { FolderResponse, ItemWriteResponse, TreeResponse, WorkspaceListResponse } from '@valmu/schema';
import { isErrorLine, type IsolatedInstance, startIsolatedInstance } from '@valmu/testkit';
import { openDatabase } from '../../src/db/index.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

/** More appends than the limit needs (about 2 300); a turn loop that reaches it fails the test. */
const MAX_TURNS = 3000;
/** Rows created after the rewrite, to show that the order stays right after it. */
const AFTER = 50;
/**
 * The time limit of each test (T-018 L30). On 2026-11-13 the pin test, the slowest, took 35 s alone on
 * the development PC before the cheaper reads and 18 to 24 s after them, and more than 120 s on the
 * GitHub Windows runner inside the full suite. 240 s is 10 times the slowest local run, and twice
 * the 120 s that the runner exceeded with the slower test. D-097: 3 times that, over 4 times the
 * 170.6 s the pin test took on the Windows runner in `ci` run 50992222523.
 */
const TIMEOUT = 720_000;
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
  /**
   * The number of `update:rank` audit rows of one row. One count query on a read-only connection:
   * a canonical dump of the whole database here (as before T-018 L30) read every audit row, more
   * than 9 000 in the pin test, on each call.
   */
  const rankRewrites = (id: string) => {
    const db = openDatabase(path.join(instance.dataDir, w, 'data.db'), { readOnly: true });
    try {
      const row = db.prepare("SELECT count(*) AS n FROM audit_log WHERE entity_id = ? AND summary_code = 'update:rank'").get(id) as { n: number };
      return row.n;
    } finally {
      db.close();
    }
  };
  return { instance, w, tree, health, rankRewrites };
}

const nameOf = (n: number) => `Uusi ${String(n).padStart(4, '0')}`;
const longest = (ranks: readonly (string | null)[]) => Math.max(...ranks.map((r) => (r ?? '').length));

/**
 * Appends the rows `a` and `b` in turn with `append` until the longest rank of the list (`ranks`)
 * has 128 characters. Returns the number of appends and the IDs of a and b in their final order.
 */
async function appendInTurnToLimit(a: string, b: string, append: (id: string) => Promise<void>, ranks: () => Promise<(string | null)[]>) {
  for (let n = 1; n <= MAX_TURNS; n++) {
    await append(n % 2 === 1 ? a : b);
    // Read the list every 10 appends. An append at the end adds a character only every 18 appends
    // (`rankBetween`: a run of `i` to `z`, then one digit deeper), so the read sees 128 characters at
    // most 9 appends after the first such rank, and the 129th character, which would make the append
    // itself rewrite the list, is 18 appends away. Should that ever change, the test fails at "no
    // rewrite before the creates". (Before T-018 L30 every append from the 2 000th was followed by a
    // read.)
    if (n % 10 !== 0) continue;
    if (longest(await ranks()) >= 128) return { turns: n, order: n % 2 === 1 ? [b, a] : [a, b] };
  }
  throw new Error(`the longest rank did not reach 128 characters in ${MAX_TURNS} appends`);
}

/** Creates rows until `fixed` gets its first `update:rank` row, then `AFTER` more; returns their IDs in creation order. */
async function createPastRewrite(create: (name: string) => Promise<string>, rewrites: () => number) {
  const created: string[] = [];
  while (rewrites() === 0) {
    if (created.length >= 40) throw new Error('no rewrite after 40 creates at the limit');
    created.push(await create(nameOf(created.length + 1)));
  }
  for (let n = 0; n < AFTER; n++) created.push(await create(nameOf(created.length + 1)));
  return created;
}

describe('T-035: the create and pin routes rewrite the ranks when no rank fits', () => {
  it('C1, trap T1: creating projects and areas in a folder past the limit keeps their order', async () => {
    const { instance, w, tree, health, rankRewrites } = await setup();
    const folder = FolderResponse.parse((await call(instance, 'POST', `/api/w/${w}/folders`, { name: 'Täysi' })).body).folder;
    const create = async (name: string, kind: 'project' | 'area' = 'project') => {
      const res = await call(instance, 'POST', `/api/w/${w}/items`, { kind, name, folderId: folder.id });
      expect(res.status, `create ${name}: ${JSON.stringify(res.body)}`).toBe(201);
      return ItemWriteResponse.parse(res.body).item.id;
    };
    const inFolder = async () => (await tree()).items.filter((i) => i.folderId === folder.id);
    const fixed = await create('Kiinteä');
    const a = await create('Vuoro A');
    const b = await create('Vuoro B', 'area');
    const versions = new Map((await inFolder()).map((i) => [i.id, i.version]));
    const moveLast = async (id: string) => {
      const res = await call(instance, 'POST', `/api/w/${w}/items/${id}/move`, { expectedVersion: versions.get(id), folderId: folder.id });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      versions.set(id, ItemWriteResponse.parse(res.body).item.version);
    };
    const { turns, order } = await appendInTurnToLimit(a, b, moveLast, async () => (await inFolder()).map((i) => i.rank));
    expect(rankRewrites(fixed), 'no rewrite before the creates').toBe(0);
    let n = 0;
    const created = await createPastRewrite(
      (name) => create(name, n++ % 2 === 0 ? 'area' : 'project'),
      () => rankRewrites(fixed),
    );
    const final = await inFolder();
    expect(final.map((i) => i.id)).toEqual([fixed, ...order, ...created]);
    expect(longest(final.map((i) => i.rank))).toBeLessThanOrEqual(128);
    // Trap T1: the rewrite came from a create (no move after the limit), and it wrote the fixed row once.
    expect(rankRewrites(fixed)).toBe(1);
    expect(turns).toBeGreaterThan(1000);
    expect(await health()).toBe(true);
  }, TIMEOUT);

  it('C1, trap T1: creating folders under one parent past the limit keeps their order', async () => {
    const { instance, w, tree, health, rankRewrites } = await setup();
    const parent = FolderResponse.parse((await call(instance, 'POST', `/api/w/${w}/folders`, { name: 'Ylä' })).body).folder;
    const create = async (name: string) => {
      const res = await call(instance, 'POST', `/api/w/${w}/folders`, { name, parentFolderId: parent.id });
      expect(res.status, `create ${name}: ${JSON.stringify(res.body)}`).toBe(201);
      return FolderResponse.parse(res.body).folder.id;
    };
    const children = async () => (await tree()).folders.filter((f) => f.parentFolderId === parent.id);
    const fixed = await create('Kiinteä');
    const a = await create('Vuoro A');
    const b = await create('Vuoro B');
    const versions = new Map((await children()).map((f) => [f.id, f.version]));
    const moveLast = async (id: string) => {
      const res = await call(instance, 'POST', `/api/w/${w}/folders/${id}/move`, { expectedVersion: versions.get(id), parentFolderId: parent.id });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      versions.set(id, FolderResponse.parse(res.body).folder.version);
    };
    const { turns, order } = await appendInTurnToLimit(a, b, moveLast, async () => (await children()).map((f) => f.rank));
    expect(rankRewrites(fixed), 'no rewrite before the creates').toBe(0);
    const created = await createPastRewrite(create, () => rankRewrites(fixed));
    const final = await children();
    expect(final.map((f) => f.id)).toEqual([fixed, ...order, ...created]);
    expect(longest(final.map((f) => f.rank))).toBeLessThanOrEqual(128);
    expect(rankRewrites(fixed)).toBe(1);
    expect(turns).toBeGreaterThan(1000);
    expect(await health()).toBe(true);
  }, TIMEOUT);

  it('C1, trap T1: pinning past the limit, again after an unpin and as a new pin, keeps the order of the pins', async () => {
    const { instance, w, tree, health, rankRewrites } = await setup();
    const item = async (name: string) =>
      ItemWriteResponse.parse((await call(instance, 'POST', `/api/w/${w}/items`, { kind: 'project', name })).body).item.id;
    const pin = async (id: string) => expect((await call(instance, 'PUT', `/api/w/${w}/pins/${id}`)).status).toBe(200);
    const unpin = async (id: string) => expect((await call(instance, 'DELETE', `/api/w/${w}/pins/${id}`)).status).toBe(200);
    const seeded = new Set((await tree()).pins.map((p) => p.containerId));
    const fixed = await item('Kiinteä');
    const a = await item('Vuoro A');
    const b = await item('Vuoro B');
    for (const id of [fixed, a, b]) await pin(id);
    const pins = async () => (await tree()).pins.filter((p) => !seeded.has(p.containerId));
    const fixedPin = (await pins())[0];
    expect(fixedPin?.containerId).toBe(fixed);
    const fixedRewrites = () => rankRewrites(fixedPin?.id ?? '');
    const repin = async (id: string) => {
      await unpin(id);
      await pin(id);
    };
    const ranks = async () => (await pins()).map((p) => p.rank);

    // The restore branch past the limit: pinning again after the unpin rewrites the list.
    const first = await appendInTurnToLimit(a, b, repin, ranks);
    expect(fixedRewrites()).toBe(0);
    const [x, y] = first.order;
    if (x === undefined || y === undefined) throw new Error('order');
    let turns = 0;
    while (fixedRewrites() === 0) {
      if (++turns > 40) throw new Error('no rewrite after 40 pins at the limit');
      await repin(turns % 2 === 1 ? x : y);
    }
    expect(fixedRewrites()).toBe(1);
    expect((await pins()).map((p) => p.containerId)).toEqual([fixed, ...(turns % 2 === 1 ? [y, x] : [x, y])]);

    // The create branch past the limit: a new pin of a new item rewrites the list.
    const second = await appendInTurnToLimit(a, b, repin, ranks);
    expect(fixedRewrites()).toBe(1);
    const added = await createPastRewrite(
      async (name) => {
        const id = await item(name);
        await pin(id);
        return id;
      },
      () => fixedRewrites() - 1,
    );
    const final = await pins();
    expect(final.map((p) => p.containerId)).toEqual([fixed, ...second.order, ...added]);
    expect(longest(final.map((p) => p.rank))).toBeLessThanOrEqual(128);
    expect(fixedRewrites()).toBe(2);
    expect(first.turns + second.turns).toBeGreaterThan(2000);
    expect(await health()).toBe(true);
  }, TIMEOUT);
});
