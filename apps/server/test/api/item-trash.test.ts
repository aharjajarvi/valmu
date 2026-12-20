// A project or an area moved to the trash (task T-034 C3; spec UC30, UC28 soft delete): the request
// the item page sends. The item leaves the tree and the pins, stays readable with `deletedAt`, and
// keeps its row, its pin row and its history.
import path from 'node:path';
import { type ApiErrorBody, ItemResponse, ItemWriteResponse, TreeResponse, WorkspaceListResponse } from '@valmu/schema';
import { dumpDatabaseFile, isErrorLine, type IsolatedInstance, SEED_ITEMS, startIsolatedInstance, WORKSPACE_NAMES } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

async function setup(): Promise<{ instance: IsolatedInstance; w: string }> {
  const instance = await startIsolatedInstance({ workspaces: 2 });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seeded workspace missing');
  return { instance, w };
}

async function tree(instance: IsolatedInstance, w: string): Promise<TreeResponse> {
  return TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body);
}

describe('C3: a project deleted from its page is gone from the tree and the pins, and is in the trash', () => {
  it('the pinned seeded project: out of the tree and the pins; readable with deletedAt; its row, pin row and history stay', async () => {
    const { instance, w } = await setup();
    const before = await tree(instance, w);
    const covec = before.items.find((i) => i.name === SEED_ITEMS.covec);
    if (!covec) throw new Error('seeded project missing');
    expect(before.pins.map((p) => p.containerId)).toContain(covec.id);

    const res = await call(instance, 'DELETE', `/api/w/${w}/items/${covec.id}`, { expectedVersion: covec.version });
    expect(res.status).toBe(200);
    const deleted = ItemWriteResponse.parse(res.body).item;
    expect(deleted).toMatchObject({ id: covec.id, version: covec.version + 1, deletedAt: expect.any(String) });

    const after = await tree(instance, w);
    expect(after.items.map((i) => i.id)).not.toContain(covec.id);
    expect(after.pins.map((p) => p.containerId)).not.toContain(covec.id);
    expect(after.items).toHaveLength(before.items.length - 1);

    // In the trash: still readable, with its folder and capture code.
    const page = ItemResponse.parse((await call(instance, 'GET', `/api/w/${w}/items/${covec.id}`)).body);
    expect(page.item).toMatchObject({ id: covec.id, deletedAt: deleted.deletedAt, folderId: covec.folderId, captureCode: 'covec' });

    const dump = dumpDatabaseFile(path.join(instance.dataDir, w, 'data.db'));
    const table = (name: string) => {
      const t = dump.tables[name];
      if (!t) throw new Error(`no ${name}`);
      return { rows: t.rows, col: (c: string) => t.columns.indexOf(c) };
    };
    const container = table('container');
    const row = container.rows.find((r) => r[container.col('id')] === `'${covec.id}'`);
    expect(row?.[container.col('deleted_at')]).toBe(`'${deleted.deletedAt}'`);
    // The pin row is not touched: the tree leaves out pins of items in the trash, so a restore (T-026) brings the pin back.
    const pin = table('pin');
    const pinRow = pin.rows.find((r) => r[pin.col('container_id')] === `'${covec.id}'`);
    expect(pinRow?.[pin.col('deleted_at')]).toBe('NULL');
    const audit = table('audit_log');
    const last = audit.rows
      .filter((r) => r[audit.col('entity_id')] === `'${covec.id}'`)
      .sort((a, b) => Number(a[audit.col('version_no')]) - Number(b[audit.col('version_no')]))
      .at(-1);
    expect(last?.[audit.col('version_no')]).toBe(String(deleted.version));
    expect(last?.[audit.col('summary_code')]).toBe("'delete'");

    // A second delete, or one with the old version, changes nothing.
    const again = await call<ApiErrorBody>(instance, 'DELETE', `/api/w/${w}/items/${covec.id}`, { expectedVersion: deleted.version });
    expect([again.status, again.body.error]).toEqual([409, 'deleted']);
    const stale = await call<ApiErrorBody>(instance, 'DELETE', `/api/w/${w}/items/${covec.id}`, { expectedVersion: covec.version });
    expect([stale.status, stale.body.error]).toEqual([409, 'version-conflict']);
    const health = await call<{ invariants: { ok: boolean } }>(instance, 'GET', '/api/health');
    expect(health.body.invariants.ok).toBe(true);
  });

  it('an area goes to the trash the same way', async () => {
    const { instance, w } = await setup();
    const area = (await tree(instance, w)).items.find((i) => i.name === SEED_ITEMS.atex);
    if (!area) throw new Error('seeded area missing');
    const res = await call(instance, 'DELETE', `/api/w/${w}/items/${area.id}`, { expectedVersion: area.version });
    expect(res.status).toBe(200);
    expect(ItemWriteResponse.parse(res.body).item).toMatchObject({ kind: 'area', deletedAt: expect.any(String) });
    expect((await tree(instance, w)).items.map((i) => i.id)).not.toContain(area.id);
  });
});
