// Notes, log entries, journal pages and links over HTTP (task T-015 C3, C5 and the API part of C2,
// C4, C6; spec UC2, UC12, UC14, § 5 `Note`, `Link`, § 9 "[[links]] in text are stored as entity IDs
// and rendered with the current title", "A hand-typed link whose ID doesn't exist is … saved as plain
// text, never as a broken relation"; § 12.5 "API / integration", "Dates and money": the server time
// zone set to UTC, Helsinki and Los Angeles gives identical results). Seeded: SEED_NOTES.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import {
  type ApiErrorBody,
  BacklinksResponse,
  JournalResponse,
  LinkTargetsResponse,
  type Note,
  NoteListResponse,
  NoteResponse,
  RestoreResponse,
  type Task,
  TaskResponse,
  type TrashItem,
  TrashListResponse,
  TreeResponse,
  WorkspaceListResponse,
  WorkspaceResponse,
} from '@valmu/schema';
import {
  cleanEnv,
  dumpDatabaseFile,
  isErrorLine,
  type IsolatedInstance,
  PROCESS_TIME_ZONES,
  SEED_ITEMS,
  SEED_NOTES,
  SEED_SWITCHED,
  SEED_PEOPLE,
  SEED_TASKS,
  startIsolatedInstance,
  WORKSPACE_NAMES,
} from '@valmu/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { checkInvariants } from '../../src/db/invariants.ts';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

interface Ctx {
  instance: IsolatedInstance;
  /** The seeded workspace `Työ` (time zone Europe/Helsinki). */
  w: string;
  other: string;
  inbox: string;
  covec: string;
  factoryIt: string;
}

async function setup(options: Parameters<typeof startIsolatedInstance>[0] = {}): Promise<Ctx> {
  const instance = await startIsolatedInstance({ workspaces: 2, ...options });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  const other = list.find((x) => x.id !== w)?.id;
  if (!w || !other) throw new Error('workspaces');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body);
  const item = (name: string) => {
    const found = tree.items.find((i) => i.name === name);
    if (!found) throw new Error(`no ${name}`);
    return found.id;
  };
  return { instance, w, other, inbox: tree.inbox.id, covec: item(SEED_ITEMS.covec), factoryIt: item(SEED_ITEMS.factoryIt) };
}

const base = (ctx: Ctx, w = ctx.w) => `/api/w/${w}`;

async function notes(ctx: Ctx, containerId: string, type?: 'log'): Promise<Note[]> {
  const res = await call(ctx.instance, 'GET', `${base(ctx)}/notes?containerId=${containerId}${type ? `&type=${type}` : ''}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return NoteListResponse.parse(res.body).notes;
}

async function createNote(ctx: Ctx, body: Record<string, unknown>): Promise<Note> {
  const res = await call(ctx.instance, 'POST', `${base(ctx)}/notes`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return NoteResponse.parse(res.body).note;
}

async function patchNote(ctx: Ctx, note: Pick<Note, 'id' | 'version'>, body: Record<string, unknown>): Promise<Note> {
  const res = await call(ctx.instance, 'PATCH', `${base(ctx)}/notes/${note.id}`, { expectedVersion: note.version, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return NoteResponse.parse(res.body).note;
}

async function backlinks(ctx: Ctx, id: string) {
  const res = await call(ctx.instance, 'GET', `${base(ctx)}/backlinks/${id}`);
  expect(res.status).toBe(200);
  return BacklinksResponse.parse(res.body).backlinks;
}

async function taskByTitle(ctx: Ctx, containerId: string, title: string): Promise<Task> {
  const res = await call<{ tasks: Task[] }>(ctx.instance, 'GET', `${base(ctx)}/tasks?containerId=${containerId}`);
  const found = res.body.tasks.find((t) => t.title === title);
  if (!found) throw new Error(`no task ${title}`);
  return found;
}

function dbFile(ctx: Ctx, w = ctx.w): string {
  return path.join(ctx.instance.dataDir, w, 'data.db');
}

/** Every invariant on the workspace file as it is now (the health answer is from the start only). */
function invariantProblems(ctx: Ctx): string[] {
  const db = new Database(dbFile(ctx), { readonly: true });
  try {
    return checkInvariants({ kind: 'workspace', db }).violations.map((v) => `${v.invariant}: ${v.problem}`);
  } finally {
    db.close();
  }
}

/** The link rows of the file: [from_id, to_id, live]. */
function linkRows(ctx: Ctx): [string, string, boolean][] {
  const table = dumpDatabaseFile(dbFile(ctx)).tables['link'];
  if (!table) throw new Error('no link table');
  const col = (name: string) => table.columns.indexOf(name);
  return table.rows.map((r) => [String(r[col('from_id')]).replace(/'/g, ''), String(r[col('to_id')]).replace(/'/g, ''), r[col('deleted_at')] === 'NULL']);
}

describe('UC2, UC12: notes, log entries and reference notes of a project or area', () => {
  it('lists the log of a container newest first, and the notes and reference notes apart; the trash is left out', async () => {
    const ctx = await setup();
    expect((await notes(ctx, ctx.covec, 'log')).map((n) => [n.title, n.date])).toEqual([
      [SEED_NOTES.logNewest, '2026-01-15'],
      [SEED_NOTES.logOlder, '2026-01-14'],
    ]);
    expect((await notes(ctx, ctx.covec)).map((n) => n.title)).toEqual([SEED_NOTES.install]);
    // T-020: the seeded meeting switched to a note (SEED_SWITCHED) is a note of the area too, dated 2026-01-12.
    expect((await notes(ctx, ctx.factoryIt)).map((n) => [n.title, n.type])).toEqual([
      [SEED_NOTES.reference, 'reference'],
      [SEED_SWITCHED.title, 'note'],
    ]);
    // A new log entry without a date is dated today in the workspace time zone and comes first.
    const entry = await createNote(ctx, { containerId: ctx.covec, type: 'log', bodyMd: '```js\nconst a = `ö`;\n```' });
    expect(entry).toMatchObject({ type: 'log', date: '2026-01-15', title: null, version: 1, containerId: ctx.covec });
    const older = await createNote(ctx, { containerId: ctx.covec, type: 'log', date: '2026-01-10', title: 'Vanha' });
    // The test clock stands still, so the two entries of the 15th tie on creation time too.
    const log = await notes(ctx, ctx.covec, 'log');
    expect(log.map((n) => n.date)).toEqual(['2026-01-15', '2026-01-15', '2026-01-14', '2026-01-10']);
    expect(log.slice(0, 2).map((n) => n.id)).toContain(entry.id);
    expect(log.at(-1)?.id).toBe(older.id);
    expect(invariantProblems(ctx)).toEqual([]);
  });

  it('edits title, type, date and text; autosaves merge into one version; a stale version and invalid input change nothing', async () => {
    const ctx = await setup();
    const note = await createNote(ctx, { containerId: ctx.covec, type: 'note', title: '  Muistio "Ö"  ' });
    expect(note).toMatchObject({ title: 'Muistio "Ö"', bodyMd: '', date: null });
    const v2 = await patchNote(ctx, note, { bodyMd: 'Rivi 1', merge: false });
    const v3 = await patchNote(ctx, v2, { bodyMd: 'Rivi 1\nRivi 2 åäö', merge: true });
    expect(v3.version).toBe(3);
    const history = dumpDatabaseFile(dbFile(ctx)).tables['audit_log'];
    const col = (name: string) => history?.columns.indexOf(name) ?? -1;
    // The dump orders rows by ID, and the test clock stands still: order the versions by their number.
    const versions = (history?.rows ?? [])
      .filter((r) => r[col('entity_id')] === `'${note.id}'`)
      .map((r) => [Number(r[col('version_no')]), r[col('summary_code')]] as const)
      .sort((a, b) => a[0] - b[0]);
    expect(versions).toEqual([
      [1, "'create'"],
      [2, "'update:body_md'"],
    ]);
    // To a log entry: it gets today's date; a log entry keeps a date.
    const log = await patchNote(ctx, v3, { type: 'log' });
    expect(log).toMatchObject({ type: 'log', date: '2026-01-15' });
    const before = dumpDatabaseFile(dbFile(ctx));
    for (const body of [
      { expectedVersion: log.version, date: null },
      { expectedVersion: log.version, title: 'kaksi\nriviä' },
      { expectedVersion: log.version, type: 'journal' },
      { expectedVersion: log.version, bodyMd: 'x'.repeat(1_000_001) },
      { expectedVersion: log.version },
    ]) {
      const res = await call<ApiErrorBody>(ctx.instance, 'PATCH', `${base(ctx)}/notes/${note.id}`, body);
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
    }
    const stale = await call<ApiErrorBody>(ctx.instance, 'PATCH', `${base(ctx)}/notes/${note.id}`, { expectedVersion: 1, bodyMd: 'vanha' });
    expect([stale.status, stale.body.error]).toEqual([409, 'version-conflict']);
    for (const body of [
      { containerId: ctx.covec, type: 'journal' },
      { containerId: '01KF0E44M0XXXXXXXXXXXXXXXX', type: 'note' },
      { containerId: ctx.covec, type: 'note', extra: 1 },
    ]) {
      const res = await call(ctx.instance, 'POST', `${base(ctx)}/notes`, body);
      expect(res.status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
    }
    expect(dumpDatabaseFile(dbFile(ctx))).toEqual(before);
  });

  it('moves a note to the trash through the write path; it stays readable and leaves the lists', async () => {
    const ctx = await setup();
    const note = await createNote(ctx, { containerId: ctx.covec, type: 'reference', title: 'Ohje' });
    const res = await call(ctx.instance, 'DELETE', `${base(ctx)}/notes/${note.id}`, { expectedVersion: note.version });
    expect(res.status).toBe(200);
    const deleted = NoteResponse.parse(res.body).note;
    expect(deleted.deletedAt).not.toBeNull();
    expect((await notes(ctx, ctx.covec)).map((n) => n.id)).not.toContain(note.id);
    expect(NoteResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/notes/${note.id}`)).body).note.deletedAt).toBe(deleted.deletedAt);
    const edit = await call<ApiErrorBody>(ctx.instance, 'PATCH', `${base(ctx)}/notes/${note.id}`, { expectedVersion: deleted.version, title: 'x' });
    expect([edit.status, edit.body.error]).toEqual([409, 'deleted']);
    expect(invariantProblems(ctx)).toEqual([]);
  });

  it('keeps workspaces apart: a note of one workspace is not found through another', async () => {
    const ctx = await setup();
    const note = await createNote(ctx, { containerId: ctx.covec, type: 'note', title: 'Salainen' });
    expect((await call(ctx.instance, 'GET', `${base(ctx, ctx.other)}/notes/${note.id}`)).status).toBe(404);
    expect((await call(ctx.instance, 'GET', `${base(ctx, ctx.other)}/notes?containerId=${ctx.covec}`)).status).toBe(404);
  });
});

describe('§ 9: entity links are stored as IDs, resolved by ID, and kept as link rows', () => {
  it('C3: renaming a project changes the title its links resolve to, and the stored Markdown keeps the ID', async () => {
    const ctx = await setup();
    const text = `Katso [[project:${ctx.covec}|${SEED_ITEMS.covec}]].`;
    const note = await createNote(ctx, { containerId: ctx.factoryIt, type: 'note', title: 'Linkki', bodyMd: text });
    const target = async () =>
      LinkTargetsResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/link-targets?refs=project:${ctx.covec}`)).body).targets;
    expect((await target()).map((t) => t.title)).toEqual([SEED_ITEMS.covec]);
    const item = (await call<{ item: { version: number } }>(ctx.instance, 'GET', `${base(ctx)}/items/${ctx.covec}`)).body.item;
    const renamed = await call(ctx.instance, 'PATCH', `${base(ctx)}/items/${ctx.covec}`, { expectedVersion: item.version, name: 'Uusi nimi åäö' });
    expect(renamed.status).toBe(200);
    expect((await target()).map((t) => [t.type, t.title])).toEqual([['project', 'Uusi nimi åäö']]);
    // The note did not change: same text, same version.
    const after = NoteResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/notes/${note.id}`)).body).note;
    expect([after.bodyMd, after.version]).toEqual([text, note.version]);
    // Switched to an area, the link still resolves (UC30), and names the item's kind now.
    const v = (await call<{ item: { version: number } }>(ctx.instance, 'GET', `${base(ctx)}/items/${ctx.covec}`)).body.item.version;
    await call(ctx.instance, 'PATCH', `${base(ctx)}/items/${ctx.covec}`, { expectedVersion: v, kind: 'area' });
    expect((await target()).map((t) => [t.type, t.title])).toEqual([['area', 'Uusi nimi åäö']]);
    expect(invariantProblems(ctx)).toEqual([]);
  });

  it('a hand-typed link whose ID does not exist is saved as plain text and never as a relation; a link in code is no link', async () => {
    const ctx = await setup();
    const unknown = '01KF0E44M0ZZZZZZZZZZZZZZZZ';
    const text = `[[project:${ctx.covec}|Covec]] [[project:${unknown}|Ei ole]] @[person:${unknown}|Ei kukaan] [[task:${ctx.covec}|väärä tyyppi]]\n\n\`[[project:${ctx.factoryIt}|koodissa]]\``;
    const note = await createNote(ctx, { containerId: ctx.covec, type: 'note', title: 'Tuntematon', bodyMd: text });
    expect(note.bodyMd).toBe(
      `[[project:${ctx.covec}|Covec]] \\[[project:${unknown}|Ei ole]] \\@[person:${unknown}|Ei kukaan] \\[[task:${ctx.covec}|väärä tyyppi]]\n\n\`[[project:${ctx.factoryIt}|koodissa]]\``,
    );
    expect(linkRows(ctx).filter(([from]) => from === note.id)).toEqual([[note.id, ctx.covec, true]]);
    // The same for a task's text.
    const task = await taskByTitle(ctx, ctx.covec, SEED_TASKS.install);
    const patched = await call(ctx.instance, 'PATCH', `${base(ctx)}/tasks/${task.id}`, { expectedVersion: task.version, bodyMd: `[[note:${unknown}|x]] [[note:${note.id}|Tuntematon]]` });
    expect(TaskResponse.parse(patched.body).task.bodyMd).toBe(`\\[[note:${unknown}|x]] [[note:${note.id}|Tuntematon]]`);
    expect(linkRows(ctx).filter(([from]) => from === task.id)).toEqual([[task.id, note.id, true]]);
    const refs = await call(ctx.instance, 'GET', `${base(ctx)}/link-targets?refs=project:${unknown},project:${ctx.covec},person:${ctx.covec}`);
    expect(LinkTargetsResponse.parse(refs.body).targets.map((t) => t.id)).toEqual([ctx.covec]);
    expect((await call(ctx.instance, 'GET', `${base(ctx)}/link-targets?refs=project:nope`)).status).toBe(400);
    expect(invariantProblems(ctx)).toEqual([]);
  });

  it('the link rows follow the text: a new link gets a row, a removed one goes to the trash, one that comes back is restored', async () => {
    const ctx = await setup();
    const person = (await call<{ people: { id: string; name: string }[] }>(ctx.instance, 'GET', `${base(ctx)}/people`)).body.people.find(
      (p) => p.name === SEED_PEOPLE.loner,
    );
    if (!person) throw new Error('person');
    const note = await createNote(ctx, { containerId: ctx.covec, type: 'log', bodyMd: `Soitin @[person:${person.id}|${SEED_PEOPLE.loner}].` });
    expect((await backlinks(ctx, person.id)).map((b) => [b.entity, b.id, b.noteType])).toEqual([['note', note.id, 'log']]);
    const without = await patchNote(ctx, note, { bodyMd: 'Ei ketään.' });
    expect(await backlinks(ctx, person.id)).toEqual([]);
    expect(linkRows(ctx).filter(([from]) => from === note.id)).toEqual([[note.id, person.id, false]]);
    await patchNote(ctx, without, { bodyMd: `Taas @[person:${person.id}|Ö].` });
    expect(linkRows(ctx).filter(([from]) => from === note.id)).toEqual([[note.id, person.id, true]]);
    // A note in the trash is not a back-link.
    const current = NoteResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/notes/${note.id}`)).body).note;
    await call(ctx.instance, 'DELETE', `${base(ctx)}/notes/${note.id}`, { expectedVersion: current.version });
    expect(await backlinks(ctx, person.id)).toEqual([]);
    expect(invariantProblems(ctx)).toEqual([]);
  });

  it('the picker search finds live items by any part of the name, åäö without case, projects and areas first', async () => {
    const ctx = await setup();
    const search = async (q: string, types = '') =>
      LinkTargetsResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/link-search?q=${encodeURIComponent(q)}${types ? `&types=${types}` : ''}`)).body).targets;
    expect((await search('COVEC')).map((t) => [t.type, t.title])).toEqual([['project', SEED_ITEMS.covec]]);
    expect((await search('öHM', 'person')).map((t) => t.title)).toEqual([SEED_PEOPLE.me]);
    expect((await search('ö')).map((t) => t.type)).toEqual(expect.arrayContaining(['project', 'person']));
    expect((await search('poistettu')).map((t) => t.title)).not.toContain(SEED_PEOPLE.trashed);
    expect((await search('', 'note')).map((t) => t.title)).toEqual(expect.arrayContaining([SEED_NOTES.install, SEED_NOTES.reference]));
    expect((await call(ctx.instance, 'GET', `${base(ctx)}/link-search?types=bogus`)).status).toBe(400);
  });
});

describe('UC2, C6: a task made from a line keeps its source', () => {
  it('a task names the note it came from; an unknown or trashed note is refused', async () => {
    const ctx = await setup();
    const entry = (await notes(ctx, ctx.covec, 'log'))[0] as Note;
    const res = await call(ctx.instance, 'POST', `${base(ctx)}/tasks`, { containerId: ctx.covec, title: 'Vaihda anturi', sourceRef: entry.id });
    expect(res.status).toBe(201);
    expect(TaskResponse.parse(res.body).task.sourceRef).toBe(entry.id);
    const unknown = await call<ApiErrorBody>(ctx.instance, 'POST', `${base(ctx)}/tasks`, { containerId: ctx.covec, title: 'x', sourceRef: '01KF0E44M0ZZZZZZZZZZZZZZZZ' });
    expect([unknown.status, unknown.body.error]).toEqual([404, 'not-found']);
    await call(ctx.instance, 'DELETE', `${base(ctx)}/notes/${entry.id}`, { expectedVersion: entry.version });
    const trashed = await call<ApiErrorBody>(ctx.instance, 'POST', `${base(ctx)}/tasks`, { containerId: ctx.covec, title: 'x', sourceRef: entry.id });
    expect([trashed.status, trashed.body.error]).toEqual([409, 'deleted']);
    expect(invariantProblems(ctx)).toEqual([]);
  });
});

describe('UC14: the journal page of a date', () => {
  it('saves the diary text of a date once per date; a second create is a conflict', async () => {
    const ctx = await setup();
    const journal = async (date: string) => JournalResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/journal/${date}`)).body);
    const seeded = await journal('2026-01-15');
    expect(seeded.note?.bodyMd).toContain('```sql');
    expect(seeded.timeZone).toBe('Europe/Helsinki');
    expect((await journal('2026-01-16')).note).toBeNull();
    const created = await call(ctx.instance, 'PUT', `${base(ctx)}/journal/2026-01-16`, { expectedVersion: null, bodyMd: `Päivä [[project:${ctx.covec}|C]]` });
    expect(created.status).toBe(201);
    const page = NoteResponse.parse(created.body).note;
    expect(page).toMatchObject({ type: 'journal', date: '2026-01-16', containerId: null, title: null });
    const again = await call<ApiErrorBody>(ctx.instance, 'PUT', `${base(ctx)}/journal/2026-01-16`, { expectedVersion: null, bodyMd: 'toinen' });
    expect([again.status, again.body.error]).toEqual([409, 'version-conflict']);
    const saved = await call(ctx.instance, 'PUT', `${base(ctx)}/journal/2026-01-16`, { expectedVersion: page.version, merge: false, bodyMd: 'Muutettu' });
    expect(NoteResponse.parse(saved.body).note).toMatchObject({ bodyMd: 'Muutettu', version: page.version + 1 });
    expect((await call(ctx.instance, 'PUT', `${base(ctx)}/journal/2026-01-17`, { expectedVersion: 3, bodyMd: 'x' })).status).toBe(404);
    expect((await call(ctx.instance, 'GET', `${base(ctx)}/journal/2026-02-30`)).status).toBe(400);
    const patchJournal = await call(ctx.instance, 'PATCH', `${base(ctx)}/notes/${page.id}`, { expectedVersion: page.version + 1, date: '2026-01-20' });
    expect(patchJournal.status).toBe(400);
    expect(invariantProblems(ctx)).toEqual([]);
  });

  // Trap T2: a task completed shortly before midnight UTC, with the server in three time zones.
  for (const { zone } of PROCESS_TIME_ZONES) {
    it(`C5: lists the tasks completed on the date in the workspace time zone, with the server in ${zone}`, async () => {
      // The server process really runs in the zone: a child with the same environment reports its offset.
      const offset = execFileSync(process.execPath, ['-e', "process.stdout.write(String(-new Date('2026-01-15T12:00:00Z').getTimezoneOffset()))"], {
        env: cleanEnv({ TZ: zone }),
      }).toString();
      expect(Number(offset)).toBe(PROCESS_TIME_ZONES.find((z) => z.zone === zone)?.winterOffset);

      const ctx = await setup({ clock: '2026-01-15T23:50:00.000Z', env: { TZ: zone } });
      const task = await taskByTitle(ctx, ctx.covec, SEED_TASKS.install);
      const done = await call(ctx.instance, 'PATCH', `${base(ctx)}/tasks/${task.id}`, { expectedVersion: task.version, status: 'done' });
      expect(TaskResponse.parse(done.body).task.doneAt).toBe('2026-01-15T23:50:00.000Z');
      const completed = async (date: string) =>
        JournalResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/journal/${date}`)).body).completedTasks.map((t) => t.title);
      // Helsinki (the workspace's zone): 01:50 on the 16th.
      expect(await completed('2026-01-16')).toContain(SEED_TASKS.install);
      expect(await completed('2026-01-15')).not.toContain(SEED_TASKS.install);
      for (const [timeZone, date, notDate] of [
        ['UTC', '2026-01-15', '2026-01-16'],
        ['America/Los_Angeles', '2026-01-15', '2026-01-14'],
      ] as const) {
        const settings = WorkspaceResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/settings`)).body).workspace.settings;
        const res = await call(ctx.instance, 'PATCH', `${base(ctx)}/settings`, { expectedVersion: settings?.version, timeZone });
        expect(res.status).toBe(200);
        expect(await completed(date), `${timeZone} ${date}`).toContain(SEED_TASKS.install);
        expect(await completed(notDate), `${timeZone} ${notDate}`).not.toContain(SEED_TASKS.install);
      }
    });
  }
});

describe('UC28 (T-026 O8): notes in the trash', () => {
  const OWNER = 'Åsa Öhman';

  async function trashList(ctx: Ctx): Promise<TrashItem[]> {
    const res = await call(ctx.instance, 'GET', `${base(ctx)}/trash`);
    expect(res.status).toBe(200);
    return TrashListResponse.parse(res.body).items;
  }

  async function restoreItem(ctx: Ctx, item: TrashItem, parent?: 'restore' | 'detach') {
    return call<ApiErrorBody>(ctx.instance, 'POST', `${base(ctx)}/trash/${item.entity}/${item.id}/restore`, { expectedVersion: item.version, ...(parent ? { parent } : {}) });
  }

  async function deleteItem(ctx: Ctx, id: string): Promise<void> {
    const item = (await call<{ item: { version: number } }>(ctx.instance, 'GET', `${base(ctx)}/items/${id}`)).body.item;
    expect((await call(ctx.instance, 'DELETE', `${base(ctx)}/items/${id}`, { expectedVersion: item.version })).status).toBe(200);
  }

  it('the trash lists a deleted task, note and project with their origin and who deleted them', async () => {
    const ctx = await setup();
    const task = await taskByTitle(ctx, ctx.covec, SEED_TASKS.install);
    expect((await call(ctx.instance, 'DELETE', `${base(ctx)}/tasks/${task.id}`, { expectedVersion: task.version })).status).toBe(200);
    const log = (await notes(ctx, ctx.covec, 'log')).find((n) => n.title === SEED_NOTES.logOlder) as Note;
    expect((await call(ctx.instance, 'DELETE', `${base(ctx)}/notes/${log.id}`, { expectedVersion: log.version })).status).toBe(200);
    const tree = TreeResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/tree`)).body);
    const energy = tree.items.find((i) => i.name === SEED_ITEMS.energy);
    if (!energy) throw new Error('project');
    await deleteItem(ctx, energy.id);
    const items = await trashList(ctx);
    const by = (title: string) => items.find((i) => i.title === title);
    expect(by(SEED_TASKS.install)).toMatchObject({ entity: 'task', type: 'task', deletedBy: { name: OWNER }, origin: { entity: 'container', title: SEED_ITEMS.covec, inTrash: false } });
    expect(by(SEED_NOTES.logOlder)).toMatchObject({
      entity: 'note',
      type: 'log',
      deletedBy: { name: OWNER },
      origin: { entity: 'container', type: 'project', title: SEED_ITEMS.covec },
      deletedWith: null,
    });
    expect(by(SEED_ITEMS.energy)).toMatchObject({ entity: 'container', type: 'project', deletedBy: { name: OWNER }, origin: null });
    // The seeded log entry deleted on its own, and the filter by type.
    expect(by(SEED_NOTES.logTrashed)).toMatchObject({ type: 'log', deletedWith: null });
    const logs = TrashListResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/trash?type=log`)).body).items;
    expect(logs.map((i) => i.title).sort()).toEqual([SEED_NOTES.logOlder, SEED_NOTES.logTrashed].sort());
    expect(invariantProblems(ctx)).toEqual([]);
  });

  it('deleting a project takes its live notes to the trash with it; restoring it brings them back, and not a note deleted before', async () => {
    const ctx = await setup();
    const before = [...(await notes(ctx, ctx.covec)), ...(await notes(ctx, ctx.covec, 'log'))].map((n) => n.id).sort();
    expect(before).toHaveLength(3);
    await deleteItem(ctx, ctx.covec);
    expect([...(await notes(ctx, ctx.covec)), ...(await notes(ctx, ctx.covec, 'log'))]).toEqual([]);
    const items = await trashList(ctx);
    const withProject = items.filter((i) => i.entity === 'note' && i.deletedWith?.id === ctx.covec);
    expect(withProject.map((i) => i.id).sort()).toEqual(before);
    expect(withProject.every((i) => i.parentInTrash?.id === ctx.covec)).toBe(true);
    expect(invariantProblems(ctx)).toEqual([]);

    const project = items.find((i) => i.id === ctx.covec) as TrashItem;
    const res = await restoreItem(ctx, project);
    expect(res.status).toBe(200);
    const restored = RestoreResponse.parse(res.body).restored;
    expect(restored.filter((r) => r.entity === 'note').map((r) => r.id).sort()).toEqual(before);
    expect([...(await notes(ctx, ctx.covec)), ...(await notes(ctx, ctx.covec, 'log'))].map((n) => n.id).sort()).toEqual(before);
    expect((await trashList(ctx)).map((i) => i.title)).toContain(SEED_NOTES.logTrashed);
    expect(invariantProblems(ctx)).toEqual([]);
  });

  it('a note whose project is in the trash is restored with the project, or into the Inbox', async () => {
    const ctx = await setup();
    await deleteItem(ctx, ctx.covec);
    const items = await trashList(ctx);
    const log = items.find((i) => i.title === SEED_NOTES.logNewest) as TrashItem;
    const plain = await restoreItem(ctx, log);
    expect([plain.status, plain.body.error]).toEqual([409, 'parent-in-trash']);
    const detached = await restoreItem(ctx, log, 'detach');
    expect(detached.status).toBe(200);
    const note = NoteResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/notes/${log.id}`)).body).note;
    expect(note).toMatchObject({ containerId: ctx.inbox, type: 'log', date: '2026-01-15', deletedAt: null });
    // Another note of the project comes back with the project.
    const install = (await trashList(ctx)).find((i) => i.title === SEED_NOTES.install) as TrashItem;
    const withParent = RestoreResponse.parse((await restoreItem(ctx, install, 'restore')).body).restored;
    expect(withParent[0]).toEqual({ entity: 'note', id: install.id });
    expect(withParent.map((r) => r.id)).toContain(ctx.covec);
    expect(invariantProblems(ctx)).toEqual([]);
  });

  it('a journal page comes back to its date only while the date has no live page', async () => {
    const ctx = await setup();
    const page = JournalResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/journal/2026-01-15`)).body).note as Note;
    expect((await call(ctx.instance, 'DELETE', `${base(ctx)}/notes/${page.id}`, { expectedVersion: page.version })).status).toBe(200);
    const listed = (await trashList(ctx)).find((i) => i.id === page.id) as TrashItem;
    expect(listed).toMatchObject({ type: 'journal', title: '2026-01-15', origin: null });
    const fresh = await call(ctx.instance, 'PUT', `${base(ctx)}/journal/2026-01-15`, { expectedVersion: null, bodyMd: 'Uusi sivu' });
    expect(fresh.status).toBe(201);
    const refused = await restoreItem(ctx, listed);
    expect([refused.status, refused.body.error]).toEqual([409, 'journal-date-taken']);
    const newPage = NoteResponse.parse(fresh.body).note;
    expect((await call(ctx.instance, 'DELETE', `${base(ctx)}/notes/${newPage.id}`, { expectedVersion: newPage.version })).status).toBe(200);
    expect((await restoreItem(ctx, listed)).status).toBe(200);
    expect(JournalResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/journal/2026-01-15`)).body).note?.id).toBe(page.id);
    expect(invariantProblems(ctx)).toEqual([]);
  });
});
