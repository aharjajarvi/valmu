// Search over HTTP (task T-028; spec § 3.3 "Search in Finnish", § 6 "Search", § 12.5 rows "Search"
// and "API / integration"): `GET /api/w/:id/search` and `POST /api/w/:id/search/rebuild` on a real
// server with the seeded workspaces.
//
// - C1, C2 over the API; the full list of Finnish pairs is apps/server/test/unit/search-finnish.test.ts.
// - C3 (server side): every indexed type is found, filtered by type, and says where it opens.
// - C4: the index follows every kind of write (create, update, delete to the trash, restore, the
//   cascade of a project delete, a tag merge, a site merge, a bulk edit, capture), and after a
//   rebuild it is the same index as the one the writes built: the same rows, stems and FTS5 terms.
//   A backup restore and the registration of a copied workspace give a correct index.
// - Rows in the trash are left out unless asked; one workspace never finds another's rows; an
//   optional feature that is off hides its rows; snippets are user text with marked ranges.
// - Arbitrary query text (fast-check) never answers 500 and stays within a time limit.
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  type ApiErrorBody,
  CaptureResponse,
  InvariantCheckResponse,
  NoteResponse,
  SearchRebuildResponse,
  SearchResponse,
  type SearchResult,
  TaskResponse,
  TreeResponse,
  WorkspaceListResponse,
} from '@valmu/schema';
import {
  DEFAULT_TEST_CLOCK,
  isErrorLine,
  type IsolatedInstance,
  SEED_ATTACHMENTS,
  SEED_ITEMS,
  SEED_MEETINGS,
  SEED_NOTES,
  SEED_PEOPLE,
  SEED_SITES,
  SEED_TAGS,
  SEED_TASKS,
  seedDataDirectory,
  startIsolatedInstance,
  WORKSPACE_NAMES,
} from '@valmu/testkit';
import Database from 'better-sqlite3';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];
const folders: string[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

interface Ctx {
  instance: IsolatedInstance;
  /** The seeded workspace with every feature (`Työ`). */
  w: string;
  wDir: string;
  /** The seeded workspace without optional features. */
  other: string;
  inbox: string;
  covec: string;
}

async function start(options: Parameters<typeof startIsolatedInstance>[0] = {}): Promise<IsolatedInstance> {
  const i = await startIsolatedInstance(options);
  instances.push(i);
  return i;
}

async function setup(options: Parameters<typeof startIsolatedInstance>[0] = {}): Promise<Ctx> {
  const instance = await start({ workspaces: 2, ...options });
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
  const other = list.find((x) => x.settings?.name === WORKSPACE_NAMES[1]);
  if (!w || !other) throw new Error('workspaces');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w.id}/tree`)).body);
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  if (!covec) throw new Error('seed');
  return { instance, w: w.id, wDir: w.dir, other: other.id, inbox: tree.inbox.id, covec };
}

async function search(ctx: Pick<Ctx, 'instance'>, w: string, q: string, extra: Record<string, string> = {}): Promise<SearchResponse> {
  const res = await call(ctx.instance, 'GET', `/api/w/${w}/search?${new URLSearchParams({ q, ...extra }).toString()}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return SearchResponse.parse(res.body);
}

const titles = (r: SearchResponse): string[] => r.results.map((x) => x.title);

async function createTask(ctx: Ctx, body: Record<string, unknown>) {
  const res = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks`, { containerId: ctx.covec, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return TaskResponse.parse(res.body).task;
}

async function invariantViolations(instance: IsolatedInstance): Promise<string[]> {
  const res = await call(instance, 'POST', '/api/invariants/check');
  return InvariantCheckResponse.parse(res.body).violations.map((v) => `${v.invariant}: ${v.problem}`);
}

/**
 * The index of a workspace file as data: every row of `search_doc` and its stems, and every term of
 * each FTS5 table with its document (as entity and ID, not the internal row number), column and
 * position, read through `fts5vocab`. Two equal digests are the same index.
 */
function indexDigest(file: string): { docs: number; digest: Record<string, string> } {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const sha = (rows: unknown[]) => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    const digest: Record<string, string> = {
      docs: sha(db.prepare('SELECT entity, entity_id, title, body, deleted FROM search_doc ORDER BY entity, entity_id').raw().all()),
      stems: sha(db.prepare('SELECT d.entity, d.entity_id, s.stems FROM search_doc_stem s JOIN search_doc d USING (doc_id) ORDER BY 1, 2').raw().all()),
    };
    for (const fts of ['search_trigram', 'search_word', 'search_stem']) {
      db.exec(`CREATE VIRTUAL TABLE temp.v_${fts} USING fts5vocab(main, ${fts}, 'instance')`);
      digest[fts] = sha(
        db
          .prepare(`SELECT v.term, d.entity, d.entity_id, v.col, v.offset FROM temp.v_${fts} v JOIN search_doc d ON d.doc_id = v.doc ORDER BY 1, 2, 3, 4, 5`)
          .raw()
          .all(),
      );
    }
    return { docs: db.prepare('SELECT count(*) FROM search_doc').pluck().get() as number, digest };
  } finally {
    db.close();
  }
}

describe('C1, C2: Finnish matching over the API', () => {
  it('kompressori finds kompressorin, mittaus finds energianmittaus, SD25 finds SD2500, tehdas finds tehtaan; exact before stem before substring', async () => {
    const ctx = await setup();
    await createTask(ctx, { title: 'Kompressorin huolto', bodyMd: 'Osa SD2500 vaihdettu, energianmittaus kunnossa.' });
    await createTask(ctx, { title: 'Tehtaan katto' });
    await createTask(ctx, { title: 'Tehdas' });
    await createTask(ctx, { title: 'Kokotehdasalue' });
    expect(titles(await search(ctx, ctx.w, 'kompressori'))).toContain('Kompressorin huolto');
    expect(titles(await search(ctx, ctx.w, 'mittaus'))).toContain('Kompressorin huolto');
    expect(titles(await search(ctx, ctx.w, 'SD25'))).toContain('Kompressorin huolto');
    const tehdas = (await search(ctx, ctx.w, 'tehdas')).results.filter((r) => ['Tehdas', 'Tehtaan katto', 'Kokotehdasalue'].includes(r.title));
    expect(tehdas.map((r) => [r.title, r.tier])).toEqual([
      ['Tehdas', 'exact'],
      ['Tehtaan katto', 'stem'],
      ['Kokotehdasalue', 'substring'],
    ]);
  });
});

describe('C3: every indexed type is found, filtered by type, and opens its page', () => {
  it('tasks, notes, projects and areas, meetings, topics, decisions, people, organizations, sites, tags and file names', async () => {
    const ctx = await setup();
    const one = async (q: string, type: string): Promise<SearchResult> => {
      const found = (await search(ctx, ctx.w, q, { types: type })).results;
      expect(found.length, `${q} as ${type}`).toBeGreaterThan(0);
      for (const r of found) expect(r.type).toBe(type);
      return found[0] as SearchResult;
    };
    const task = await one(SEED_TASKS.install, 'task');
    expect(task.open).toMatchObject({ page: 'task', containerId: ctx.covec, containerKind: 'project' });
    expect(task.place).toBe(SEED_ITEMS.covec);
    expect((await one(SEED_NOTES.install, 'note')).open).toMatchObject({ page: 'note' });
    expect((await one(SEED_NOTES.logNewest, 'log')).place).toBe(SEED_ITEMS.covec);
    expect((await one(SEED_NOTES.reference, 'reference')).open.page).toBe('note');
    expect((await one(SEED_ITEMS.covec, 'project')).open).toEqual({ page: 'container', id: ctx.covec, kind: 'project' });
    expect((await one(SEED_ITEMS.factoryIt, 'area')).open).toMatchObject({ page: 'container', kind: 'area' });
    expect((await one(SEED_MEETINGS.series, 'series')).open.page).toBe('series');
    expect((await one(SEED_MEETINGS.queued, 'topic')).open.page).toBe('series');
    expect((await one(SEED_MEETINGS.series, 'meeting')).open.page).toBe('meeting');
    expect((await one(SEED_PEOPLE.supplierContact, 'person')).open.page).toBe('person');
    expect((await one(SEED_SITES.main, 'site')).open.page).toBe('site');
    expect((await one(SEED_TAGS.urgent, 'tag')).open.page).toBe('tag');
    const file = await one('kaavio', 'attachment');
    expect([file.title, file.open.page, file.place]).toEqual([SEED_ATTACHMENTS.diagram, 'task', SEED_TASKS.install]);
    // A filter of two types gives both and nothing else.
    const mixed = await search(ctx, ctx.w, SEED_TASKS.trial, { types: 'task,log' });
    expect(new Set(mixed.results.map((r) => r.type))).toEqual(new Set(['task', 'log']));
  });

  it('a journal page opens its date', async () => {
    const ctx = await setup();
    const res = await call(ctx.instance, 'PUT', `/api/w/${ctx.w}/journal/2026-01-13`, { expectedVersion: null, bodyMd: 'Päiväkirjaan kirjoitettu höyrykattila' });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    const found = (await search(ctx, ctx.w, 'höyrykattila')).results;
    expect(found.map((r) => [r.type, r.title, r.open])).toEqual([['journal', '2026-01-13', { page: 'journal', date: '2026-01-13' }]]);
  });

  it('the snippet is the user text around the match, as text segments: HTML in the text stays text', async () => {
    const ctx = await setup();
    await createTask(ctx, { title: 'Muistio', bodyMd: `${'alku '.repeat(40)}<b onclick="x()">kompressori</b> & <script>loppu</script>` });
    const r = (await search(ctx, ctx.w, 'kompressori')).results.find((x) => x.title === 'Muistio');
    expect(r?.snippet.filter((s) => s.mark).map((s) => s.text)).toEqual(['kompressori']);
    const text = r?.snippet.map((s) => s.text).join('') ?? '';
    expect(text).toContain('<b onclick="x()">kompressori</b> & <script>loppu</script>');
    expect(text.startsWith('…')).toBe(true);
    expect(r?.inTitle).toBe(false);
  });
});

describe('the trash, other workspaces, features and the query text', () => {
  it('an item in the trash is not found unless asked; its restore brings it back', async () => {
    const ctx = await setup();
    const created = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/notes`, { containerId: ctx.covec, type: 'note', title: 'Vesivahinko', bodyMd: 'Putkivuoto kellarissa' });
    const note = NoteResponse.parse(created.body).note;
    expect(titles(await search(ctx, ctx.w, 'putkivuoto'))).toEqual(['Vesivahinko']);
    const deleted = await call<{ note: { version: number } }>(ctx.instance, 'DELETE', `/api/w/${ctx.w}/notes/${note.id}`, { expectedVersion: note.version });
    expect(deleted.status).toBe(200);
    expect(titles(await search(ctx, ctx.w, 'putkivuoto'))).toEqual([]);
    const withTrash = await search(ctx, ctx.w, 'putkivuoto', { trash: 'include' });
    expect(withTrash.results.map((r) => [r.title, r.deleted])).toEqual([['Vesivahinko', true]]);
    const restored = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/note/${note.id}/restore`, { expectedVersion: note.version + 1 });
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect((await search(ctx, ctx.w, 'putkivuoto')).results.map((r) => [r.title, r.deleted])).toEqual([['Vesivahinko', false]]);
    // The seeded task in the trash is not found; asked for, it is.
    expect(titles(await search(ctx, ctx.w, SEED_TASKS.trialTrashed))).not.toContain(SEED_TASKS.trialTrashed);
    expect(titles(await search(ctx, ctx.w, SEED_TASKS.trialTrashed, { trash: 'include' }))).toContain(SEED_TASKS.trialTrashed);
  });

  it('a workspace never finds the rows of another workspace, and a stranger workspace is refused', async () => {
    const ctx = await setup();
    await createTask(ctx, { title: 'Ainutlaatuinen höyrykone XQ17' });
    expect(titles(await search(ctx, ctx.w, 'höyrykone'))).toEqual(['Ainutlaatuinen höyrykone XQ17']);
    expect(titles(await search(ctx, ctx.other, 'höyrykone'))).toEqual([]);
    expect(titles(await search(ctx, ctx.other, 'XQ17'))).toEqual([]);
    const stranger = await call<ApiErrorBody>(ctx.instance, 'GET', '/api/w/01KF0E44M0ZZZZZZZZZZZZZZZZ/search?q=a');
    expect([stranger.status, stranger.body.error]).toEqual([403, 'not-a-member']);
  });

  it('the rows of an optional feature that is off are not found: meetings and sites of the workspace without features', async () => {
    const ctx = await setup();
    expect((await search(ctx, ctx.w, SEED_MEETINGS.series)).results.some((r) => r.type === 'series')).toBe(true);
    const other = await search(ctx, ctx.other, SEED_MEETINGS.series);
    expect(other.results.filter((r) => ['series', 'meeting', 'topic', 'decision'].includes(r.type))).toEqual([]);
    expect((await search(ctx, ctx.other, SEED_SITES.main)).results.filter((r) => r.type === 'site')).toEqual([]);
    // The tasks are core: found in both.
    expect(titles(await search(ctx, ctx.other, SEED_TASKS.install))).toContain(SEED_TASKS.install);
  });

  it('refuses a missing, too long or malformed request with 400; query syntax is plain text', async () => {
    const ctx = await setup();
    const bad = async (qs: string) => {
      const res = await call<ApiErrorBody>(ctx.instance, 'GET', `/api/w/${ctx.w}/search?${qs}`);
      return [res.status, res.body.error];
    };
    expect(await bad('')).toEqual([400, 'invalid-input']);
    expect(await bad('q=%20%20')).toEqual([400, 'invalid-input']);
    expect(await bad(`q=${'a'.repeat(501)}`)).toEqual([400, 'invalid-input']);
    expect(await bad('q=a&types=nothing')).toEqual([400, 'invalid-input']);
    expect(await bad('q=a&limit=0')).toEqual([400, 'invalid-input']);
    expect(await bad('q=a&trash=only')).toEqual([400, 'invalid-input']);
    await createTask(ctx, { title: 'Ohje: NEAR "lainaus" OR * title:x' });
    for (const q of ['NEAR', '"lainaus"', 'OR', 'title:x', '*', 'NEAR(a b)', '{title body}: x', '^ohje', '"']) {
      const res = await call(ctx.instance, 'GET', `/api/w/${ctx.w}/search?${new URLSearchParams({ q }).toString()}`);
      expect(res.status, q).toBe(200);
    }
    expect(titles(await search(ctx, ctx.w, 'NEAR "lainaus"'))).toEqual(['Ohje: NEAR "lainaus" OR * title:x']);
  });

  it('arbitrary query text never answers 500 and each search finishes within 6 s (fast-check, 150 runs; D-097)', async () => {
    const ctx = await setup();
    const fragments = fc.constantFrom('NEAR(', ')', '"', '*', '^', ':', '{title}', 'AND', 'OR', 'NOT', '-', '+', '\u0000', '\ud800', '́', 'ä', '🧪', ' ', '\t', '\n', 'kompressori', 'SD25');
    const query = fc.oneof(
      fc.string({ maxLength: 120 }),
      fc.string({ unit: 'binary', maxLength: 120 }),
      fc.array(fragments, { maxLength: 40 }).map((parts) => parts.join('')),
      fc.array(fc.integer({ min: 0, max: 0xffff }), { maxLength: 60 }).map((codes) => String.fromCharCode(...codes)),
    );
    let slowest = 0;
    await fc.assert(
      fc.asyncProperty(query, async (q) => {
        const started = performance.now();
        const res = await call(ctx.instance, 'GET', `/api/w/${ctx.w}/search?${new URLSearchParams({ q }).toString()}`);
        const ms = performance.now() - started;
        slowest = Math.max(slowest, ms);
        expect([200, 400], `${res.status} ${JSON.stringify(res.body)}`).toContain(res.status);
        if (res.status === 200) SearchResponse.parse(res.body);
        expect(ms).toBeLessThan(6000);
      }),
      { numRuns: 150, seed: 28028 },
    );
    console.log(`search fuzz: slowest request ${Math.round(slowest)} ms`);
  }, 360_000);
});

describe('C4: the index follows every write, and a rebuild gives the same index', () => {
  it('create, update, delete, restore, a project delete with its tasks, a tag merge, a site merge, a bulk edit and capture; then the rebuild changes nothing', async () => {
    const ctx = await setup();
    const file = path.join(ctx.instance.dataDir, ctx.wDir, 'data.db');
    // Create and update.
    const task = await createTask(ctx, { title: 'Pumppaamo', bodyMd: 'Vanha teksti' });
    const updated = await call(ctx.instance, 'PATCH', `/api/w/${ctx.w}/tasks/${task.id}`, { expectedVersion: task.version, title: 'Pumppaamon saneeraus', bodyMd: 'Uusi teksti' });
    expect(updated.status).toBe(200);
    expect(titles(await search(ctx, ctx.w, 'saneeraus'))).toEqual(['Pumppaamon saneeraus']);
    expect(titles(await search(ctx, ctx.w, 'vanha teksti'))).toEqual([]);
    // Delete and restore.
    const v2 = TaskResponse.parse(updated.body).task.version;
    expect((await call(ctx.instance, 'DELETE', `/api/w/${ctx.w}/tasks/${task.id}`, { expectedVersion: v2 })).status).toBe(200);
    expect(titles(await search(ctx, ctx.w, 'saneeraus'))).toEqual([]);
    expect((await call(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/task/${task.id}/restore`, { expectedVersion: v2 + 1 })).status).toBe(200);
    expect(titles(await search(ctx, ctx.w, 'saneeraus'))).toEqual(['Pumppaamon saneeraus']);
    // A project delete takes its tasks along (D-036).
    const project = await call<{ item: { id: string; version: number } }>(ctx.instance, 'POST', `/api/w/${ctx.w}/items`, { kind: 'project', name: 'Purkuhanke' });
    expect(project.status, JSON.stringify(project.body)).toBe(201);
    await createTask(ctx, { containerId: project.body.item.id, title: 'Purkutyö alkaa' });
    expect(titles(await search(ctx, ctx.w, 'purkutyö'))).toEqual(['Purkutyö alkaa']);
    expect((await call(ctx.instance, 'DELETE', `/api/w/${ctx.w}/items/${project.body.item.id}`, { expectedVersion: project.body.item.version })).status).toBe(200);
    expect(titles(await search(ctx, ctx.w, 'purku'))).toEqual([]);
    // A tag merge: the merged tag goes to the trash and is no longer found.
    const tags = (await call<{ tags: { id: string; name: string; version: number }[] }>(ctx.instance, 'GET', `/api/w/${ctx.w}/tags`)).body.tags;
    const safety = tags.find((t) => t.name === SEED_TAGS.safety);
    const urgent = tags.find((t) => t.name === SEED_TAGS.urgent);
    if (!safety || !urgent) throw new Error('seed tags');
    expect((await call(ctx.instance, 'POST', `/api/w/${ctx.w}/tags/${safety.id}/merge`, { expectedVersion: safety.version, intoId: urgent.id })).status).toBe(200);
    expect((await search(ctx, ctx.w, SEED_TAGS.safety, { types: 'tag' })).results).toEqual([]);
    // A site merge.
    const sites = (await call<{ sites: { id: string; name: string; version: number }[] }>(ctx.instance, 'GET', `/api/w/${ctx.w}/sites/all`)).body.sites;
    const similar = sites.find((s) => s.name === SEED_SITES.similar);
    const second = sites.find((s) => s.name === SEED_SITES.second);
    if (!similar || !second) throw new Error('seed sites');
    expect((await call(ctx.instance, 'POST', `/api/w/${ctx.w}/sites/sites/${similar.id}/merge`, { expectedVersion: similar.version, intoId: second.id })).status).toBe(200);
    expect((await search(ctx, ctx.w, SEED_SITES.similar, { types: 'site' })).results).toEqual([]);
    // A bulk edit (no indexed column changes; the index must stay equal).
    const grid = (await call<{ tasks: { id: string; version: number; title: string }[] }>(ctx.instance, 'GET', `/api/w/${ctx.w}/grid/tasks`)).body.tasks.slice(0, 3);
    const bulk = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks/bulk`, { tasks: grid.map((t) => ({ id: t.id, expectedVersion: t.version })), set: { priority: 2 } });
    expect(bulk.status, JSON.stringify(bulk.body)).toBe(200);
    // Capture.
    const captured = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/capture`, {
      now: DEFAULT_TEST_CLOCK,
      defaultContainerId: null,
      lines: [{ text: 'Tarkista lämmönvaihdin', expect: { containerId: ctx.inbox, title: 'Tarkista lämmönvaihdin', priority: null, dueDate: null, owner: null, waitingOn: null } }],
    });
    expect(captured.status, JSON.stringify(captured.body)).toBe(201);
    expect(CaptureResponse.parse(captured.body).tasks).toHaveLength(1);
    expect(titles(await search(ctx, ctx.w, 'lämmönvaihdin'))).toEqual(['Tarkista lämmönvaihdin']);

    // The index the writes built, then the rebuild from the tables: the same rows, stems and terms.
    expect(await invariantViolations(ctx.instance)).toEqual([]);
    const incremental = indexDigest(file);
    const rebuilt = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/search/rebuild`);
    expect(rebuilt.status).toBe(200);
    expect(SearchRebuildResponse.parse(rebuilt.body).documents).toBe(incremental.docs);
    expect(indexDigest(file)).toEqual(incremental);
    expect(await invariantViolations(ctx.instance)).toEqual([]);
  });

  it('a restored backup has a correct index: what the backup holds is found, what was written after it is not', async () => {
    const ctx = await setup();
    expect((await call(ctx.instance, 'POST', '/api/backup/key')).status).toBe(201);
    expect((await call(ctx.instance, 'POST', '/api/backup/key/confirm')).status).toBe(200);
    await createTask(ctx, { title: 'Ennen varmuuskopiota tallennettu' });
    const backup = await call<{ backup: { name: string } }>(ctx.instance, 'POST', '/api/backup/run', { scope: ctx.w });
    expect(backup.status, JSON.stringify(backup.body)).toBe(201);
    await createTask(ctx, { title: 'Varmuuskopion jälkeen tallennettu' });
    expect((await search(ctx, ctx.w, 'tallennettu')).results).toHaveLength(2);
    const restored = await call(ctx.instance, 'POST', '/api/backup/restore', { workspaceId: ctx.w, file: backup.body.backup.name });
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(titles(await search(ctx, ctx.w, 'tallennettu'))).toEqual(['Ennen varmuuskopiota tallennettu']);
    expect(await invariantViolations(ctx.instance)).toEqual([]);
  });

  it('a workspace folder copied to another instance and registered there is searchable', async () => {
    const seeded = (seed: number) => {
      const dir = mkdtempSync(path.join(tmpdir(), 'valmu-test-'));
      folders.push(dir);
      seedDataDirectory(dir, { seed, clock: DEFAULT_TEST_CLOCK });
      return dir;
    };
    const dirA = seeded(1);
    const ctx = await setup({ dataDir: dirA });
    await createTask(ctx, { title: 'Siirretty mittauskeskus' });
    expect(ctx.instance.log.filter(isErrorLine)).toEqual([]);
    instances.splice(instances.indexOf(ctx.instance), 1);
    await ctx.instance.stop();
    const dirB = seeded(2);
    const b = await start({ dataDir: dirB });
    cpSync(path.join(dirA, ctx.wDir), path.join(dirB, 'kopio'), { recursive: true });
    const registered = await call<{ workspace: { id: string } }>(b, 'POST', '/api/workspaces/register', { dir: 'kopio' });
    expect(registered.status, JSON.stringify(registered.body)).toBe(201);
    expect(titles(await search({ instance: b }, registered.body.workspace.id, 'mittauskeskus'))).toEqual(['Siirretty mittauskeskus']);
    expect(await invariantViolations(b)).toEqual([]);
  });

  it('a workspace restored from a backup on the first-start screen of an empty install (T-039) has a correct index: a Finnish word is found by another form', { timeout: 540_000 }, async () => {
    // A seeded install with a task, backed up (instance and every workspace) into a folder of its own.
    const dataDir = mkdtempSync(path.join(tmpdir(), 'valmu-test-'));
    folders.push(dataDir);
    seedDataDirectory(dataDir, { seed: 1, clock: DEFAULT_TEST_CLOCK });
    const root = mkdtempSync(path.join(tmpdir(), 'valmu-test-backups-'));
    folders.push(root);
    const ctx = await setup({ dataDir, env: { VALMU_BACKUP_DIR: root } });
    await createTask(ctx, { title: 'Tehtaan kompressorin vuosihuolto' });
    const key = await call<{ passphrase: string }>(ctx.instance, 'POST', '/api/backup/key');
    expect((await call(ctx.instance, 'POST', '/api/backup/key/confirm')).status).toBe(200);
    const workspaces = WorkspaceListResponse.parse((await call(ctx.instance, 'GET', '/api/workspaces')).body).workspaces;
    for (const scope of ['instance', ...workspaces.map((w) => w.id)]) expect((await call(ctx.instance, 'POST', '/api/backup/run', { scope })).status).toBe(201);
    instances.splice(instances.indexOf(ctx.instance), 1);
    await ctx.instance.stop();

    // An empty install restores it: folder, instance (staged), restart, each workspace, end.
    const b = await start({ dataDir: mkdtempSync(path.join(tmpdir(), 'valmu-test-')), empty: true });
    folders.push(b.dataDir);
    const step = (name: string, body: unknown = {}) => call(b, 'POST', `/api/backup/first-start/${name}`, body);
    expect((await step('folder', { dir: root })).status).toBe(200);
    expect((await step('instance', { passphrase: key.body.passphrase })).status).toBe(200);
    const listening = () => b.log.filter((l) => l.text.includes('"msg":"listening"')).length;
    const before = listening();
    expect((await step('restart')).status).toBe(202);
    const end = Date.now() + 90_000;
    while (listening() === before) {
      if (Date.now() > end) throw new Error('the server did not listen again');
      await new Promise((r) => setTimeout(r, 50));
    }
    for (const w of workspaces) expect((await step('workspace', { workspaceId: w.id, passphrase: key.body.passphrase })).status).toBe(200);
    expect((await step('end')).status).toBe(200);

    const found = await search({ instance: b }, ctx.w, 'tehdas kompressori');
    expect(found.results.map((r) => [r.title, r.tier])).toEqual([['Tehtaan kompressorin vuosihuolto', 'stem']]);
    expect(titles(await search({ instance: b }, ctx.w, 'huolto'))).toContain('Tehtaan kompressorin vuosihuolto');
    expect(await invariantViolations(b)).toEqual([]);
  });
});
