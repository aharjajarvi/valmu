// Standalone and linked notes and meetings, the note ↔ meeting switch and "turn into project" over
// HTTP (task T-020 C3, C4 and the server side of C1, C2; spec UC31, UC30).
//
// Trap T1: a switch test that compared the meeting after two switches with what the test itself
// remembered could pass while the database lost the attendees and outcomes in between (and a server
// that kept them only in memory would pass too). So between the two switches the test opens the
// workspace database file and reads the item's two rows and its outcome rows from it.
import path from 'node:path';
import {
  type ApiErrorBody,
  AttachmentResponse,
  DEFAULT_PROJECT_STATUS,
  EntriesResponse,
  FILE_NAME_HEADER,
  HistoryResponse,
  InvariantCheckResponse,
  ItemResponse,
  type Meeting,
  MeetingDetailResponse,
  MeetingResponse,
  type Note,
  NoteResponse,
  parseWrites,
  SeriesDetailResponse,
  SeriesListResponse,
  TaskResponse,
  TreeResponse,
  TurnIntoProjectResponse,
  TypeSwitchResponse,
  UndoResponse,
  WorkspaceListResponse,
  WRITES_HEADER,
  type WriteRef,
} from '@valmu/schema';
import { isErrorLine, type IsolatedInstance, SEED_FOLDERS, SEED_ITEMS, SEED_MEETINGS, SEED_SWITCHED, startIsolatedInstance, WORKSPACE_NAMES } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/index.ts';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(InvariantCheckResponse.parse((await call(i, 'POST', '/api/invariants/check')).body).violations).toEqual([]);
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

interface Ctx {
  instance: IsolatedInstance;
  w: string;
  covec: string;
  factoryIt: string;
  /** The folder of Covec-linja (`Linjat`). */
  lines: string;
  /** An empty folder. */
  empty: string;
}

async function setup(): Promise<Ctx> {
  const instance = await startIsolatedInstance({ workspaces: 1 });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seeded workspace missing');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body);
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec);
  const factoryIt = tree.items.find((i) => i.name === SEED_ITEMS.factoryIt)?.id;
  const empty = tree.folders.find((f) => f.name === SEED_FOLDERS.empty)?.id;
  if (!covec?.folderId || !factoryIt || !empty) throw new Error('seed items missing');
  return { instance, w, covec: covec.id, factoryIt, lines: covec.folderId, empty };
}

/** A JSON call in the workspace that also returns the versions of the `WRITES_HEADER`. */
async function write(ctx: Ctx, method: string, urlPath: string, body?: unknown): Promise<{ status: number; body: unknown; writes: WriteRef[] }> {
  const res = await ctx.instance.api(`/api/w/${ctx.w}${urlPath}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
  return { status: res.status, body: await res.json(), writes: parseWrites(res.headers.get(WRITES_HEADER)) };
}

async function ok(ctx: Ctx, method: string, urlPath: string, body?: unknown, status = 200) {
  const res = await write(ctx, method, urlPath, body);
  expect(res.status, `${method} ${urlPath}: ${JSON.stringify(res.body)}`).toBe(status);
  return res;
}

const note = async (ctx: Ctx, id: string): Promise<Note> => NoteResponse.parse((await ok(ctx, 'GET', `/notes/${id}`)).body).note;
const meeting = async (ctx: Ctx, id: string): Promise<MeetingDetailResponse> => MeetingDetailResponse.parse((await ok(ctx, 'GET', `/meetings/meetings/${id}`)).body);
const entries = async (ctx: Ctx, containerId?: string) =>
  EntriesResponse.parse((await ok(ctx, 'GET', `/entries${containerId ? `?containerId=${containerId}` : ''}`)).body).entries;

/** The workspace database, opened read-only from its file. */
function database(ctx: Ctx) {
  return openDatabase(path.join(ctx.instance.dataDir, ctx.w, 'data.db'), { readOnly: true });
}

async function createNote(ctx: Ctx, body: Record<string, unknown>): Promise<Note> {
  return NoteResponse.parse((await ok(ctx, 'POST', '/notes', body, 201)).body).note;
}

async function createMeeting(ctx: Ctx, body: Record<string, unknown>): Promise<Meeting> {
  return MeetingResponse.parse((await ok(ctx, 'POST', '/meetings/meetings', body, 201)).body).meeting;
}

describe('standalone notes and meetings (T-020 O1, spec UC31, UC30)', () => {
  it('a note and a single meeting stand alone in a folder or at the top level; the entries list them; a log entry always has a project', async () => {
    const ctx = await setup();
    const n = await createNote(ctx, { type: 'note', title: 'Idea "Ö" 🦺', folderId: ctx.empty, bodyMd: 'Eka rivi\n\ntoinen' });
    expect([n.containerId, n.folderId, n.switchedTo, n.hasHiddenMeeting]).toEqual([null, ctx.empty, null, false]);
    const top = await createNote(ctx, { type: 'reference', title: 'Ohje' });
    expect([top.containerId, top.folderId]).toEqual([null, null]);
    const m = await createMeeting(ctx, { title: 'Toimittajapalaveri', date: '2026-01-14', folderId: ctx.empty });
    expect([m.seriesId, m.containerId, m.folderId, m.attendeeIds]).toEqual([null, null, ctx.empty, []]);

    const all = await entries(ctx);
    const byId = new Map(all.map((e) => [e.id, e]));
    expect(byId.get(n.id)).toMatchObject({ entity: 'note', noteType: 'note', containerId: null, folderId: ctx.empty, firstLine: 'Eka rivi' });
    expect(byId.get(top.id)).toMatchObject({ entity: 'note', noteType: 'reference', containerId: null, folderId: null });
    expect(byId.get(m.id)).toMatchObject({ entity: 'meeting', noteType: null, containerId: null, folderId: ctx.empty, seriesId: null, date: '2026-01-14' });
    // Every live note (types note and reference) and meeting is listed, the linked ones too, never a log entry or journal page.
    const db = database(ctx);
    try {
      const notes = db.prepare("SELECT count(*) FROM note WHERE type IN ('note', 'reference') AND deleted_at IS NULL AND switched_away_at IS NULL").pluck().get();
      const meetings = db.prepare('SELECT count(*) FROM meeting WHERE deleted_at IS NULL AND switched_away_at IS NULL').pluck().get();
      expect(all.filter((e) => e.entity === 'note')).toHaveLength(notes as number);
      expect(all.filter((e) => e.entity === 'meeting')).toHaveLength(meetings as number);
    } finally {
      db.close();
    }
    // The seeded switched item is listed once, as a note; its meeting half is not.
    expect(all.filter((e) => e.title === SEED_SWITCHED.title).map((e) => e.entity)).toEqual(['note']);

    // A log entry belongs to a project, an area or the Inbox.
    expect((await write(ctx, 'POST', '/notes', { type: 'log', title: 'x' })).status).toBe(400);
    expect((await write(ctx, 'PATCH', `/notes/${n.id}`, { expectedVersion: n.version, type: 'log' })).status).toBe(400);
    // A meeting without a series needs a title; not in a project and a folder at once.
    expect((await write(ctx, 'POST', '/meetings/meetings', { date: '2026-01-14' })).status).toBe(400);
    expect((await write(ctx, 'POST', '/meetings/meetings', { title: 'x', containerId: ctx.covec, folderId: ctx.empty })).status).toBe(400);
    // The folder must be empty to be deleted (spec UC30): standalone notes and meetings count.
    const tree = TreeResponse.parse((await ok(ctx, 'GET', '/tree')).body);
    const folder = tree.folders.find((f) => f.id === ctx.empty);
    const refused = await write(ctx, 'DELETE', `/folders/${ctx.empty}`, { expectedVersion: folder?.version });
    expect([refused.status, (refused.body as ApiErrorBody).error]).toEqual([409, 'folder-not-empty']);
  });
});

describe('linking and unlinking (T-020 O2, C2 server side)', () => {
  it('linking moves a standalone note or meeting into the project; unlinking puts it in the folder of that project; each is one undoable action', async () => {
    const ctx = await setup();
    const n = await createNote(ctx, { type: 'note', title: 'Muistio', folderId: ctx.empty });
    const linked = await ok(ctx, 'PATCH', `/notes/${n.id}`, { expectedVersion: n.version, containerId: ctx.covec });
    expect(NoteResponse.parse(linked.body).note).toMatchObject({ containerId: ctx.covec, folderId: null });
    expect((await entries(ctx, ctx.covec)).map((e) => e.id)).toContain(n.id);

    // Undo of the link (the client's Ctrl+Z): standalone in its folder again.
    expect(UndoResponse.parse((await ok(ctx, 'POST', '/history/undo', { writes: linked.writes })).body).items).toBe(1);
    expect(await note(ctx, n.id)).toMatchObject({ containerId: null, folderId: ctx.empty });
    expect((await entries(ctx, ctx.covec)).map((e) => e.id)).not.toContain(n.id);

    // Link again, then unlink: into the folder of Covec-linja.
    const again = await note(ctx, n.id);
    await ok(ctx, 'PATCH', `/notes/${n.id}`, { expectedVersion: again.version, containerId: ctx.covec });
    const current = await note(ctx, n.id);
    await ok(ctx, 'PATCH', `/notes/${n.id}`, { expectedVersion: current.version, containerId: null });
    expect(await note(ctx, n.id)).toMatchObject({ containerId: null, folderId: ctx.lines });
    // A linked note has no folder: moving it to a folder is refused until it is unlinked.
    const moved = await note(ctx, n.id);
    await ok(ctx, 'PATCH', `/notes/${n.id}`, { expectedVersion: moved.version, folderId: null });
    expect(await note(ctx, n.id)).toMatchObject({ containerId: null, folderId: null });

    // A meeting: linked to an area, unlinked into the folder of that area.
    const m = await createMeeting(ctx, { title: 'Palaveri', date: '2026-01-15' });
    const mLinked = MeetingResponse.parse((await ok(ctx, 'PATCH', `/meetings/meetings/${m.id}`, { expectedVersion: m.version, containerId: ctx.factoryIt })).body).meeting;
    expect((await entries(ctx, ctx.factoryIt)).find((e) => e.id === m.id)).toMatchObject({ entity: 'meeting' });
    const refused = await write(ctx, 'PATCH', `/meetings/meetings/${m.id}`, { expectedVersion: mLinked.version, folderId: ctx.empty });
    expect(refused.status).toBe(400);
    await ok(ctx, 'PATCH', `/meetings/meetings/${m.id}`, { expectedVersion: mLinked.version, containerId: null });
    const tree = TreeResponse.parse((await ok(ctx, 'GET', '/tree')).body);
    const area = tree.items.find((i) => i.id === ctx.factoryIt);
    expect((await meeting(ctx, m.id)).meeting).toMatchObject({ containerId: null, folderId: area?.folderId ?? null });
    // A meeting is never linked to the Inbox.
    const current2 = (await meeting(ctx, m.id)).meeting;
    expect((await write(ctx, 'PATCH', `/meetings/meetings/${m.id}`, { expectedVersion: current2.version, containerId: tree.inbox.id })).status).toBe(400);
  });
});

describe('the note ↔ meeting switch (T-020 O3, C3)', () => {
  it('a meeting changed to a note and back has its attendees and agenda outcomes again, under the same ID, with its text, attachments, links and history (Trap T1: read from the database in between)', async () => {
    const ctx = await setup();
    const series = SeriesListResponse.parse((await ok(ctx, 'GET', '/meetings/series')).body).series.find((s) => s.name === SEED_MEETINGS.series);
    if (!series) throw new Error('no series');
    const detail = SeriesDetailResponse.parse((await ok(ctx, 'GET', `/meetings/series/${series.id}`)).body);
    // The first meeting of the series: attendees, a discussed and two carried outcomes.
    const first = detail.meetings.find((m) => m.date === SEED_MEETINGS.dates[0]);
    if (!first) throw new Error('no first meeting');
    const id = first.id;
    // Its notes get a link to the project, and a file.
    const before0 = await meeting(ctx, id);
    MeetingResponse.parse(
      (await ok(ctx, 'PATCH', `/meetings/meetings/${id}`, { expectedVersion: before0.meeting.version, bodyMd: `Sovittu [[project:${ctx.covec}|Covec]].\n\n- [ ] Tilaa osat` })).body,
    ).meeting;
    const upload = await ctx.instance.api(`/api/w/${ctx.w}/attachments?owner=meeting:${id}`, {
      method: 'POST',
      headers: { [FILE_NAME_HEADER]: encodeURIComponent('pöytäkirja.txt'), 'content-type': 'application/octet-stream' },
      body: 'pöytäkirja',
    });
    expect(upload.status).toBe(201);
    const file = AttachmentResponse.parse(await upload.json()).attachment;
    const before = await meeting(ctx, id);
    expect(before.meeting.attendeeIds.length).toBeGreaterThan(0);
    const outcomes = before.agenda.filter((a) => a.outcome !== null).map((a) => [a.topic.id, a.outcome]);
    expect(outcomes.length).toBeGreaterThanOrEqual(2);

    // Meeting → note.
    const toNote = await ok(ctx, 'POST', '/type-switch', { entity: 'meeting', id, expectedVersion: before.meeting.version });
    expect(TypeSwitchResponse.parse(toNote.body)).toMatchObject({ entity: 'note', id });
    const asNote = await note(ctx, id);
    expect(asNote).toMatchObject({ id, type: 'note', title: before.meeting.title, date: before.meeting.date, bodyMd: before.meeting.bodyMd, switchedTo: null, hasHiddenMeeting: true });
    expect((await meeting(ctx, id)).meeting.switchedTo).toBe('note');
    // The series no longer lists it as a meeting; its link and file are the note's now.
    const seriesNow = SeriesDetailResponse.parse((await ok(ctx, 'GET', `/meetings/series/${series.id}`)).body);
    expect(seriesNow.meetings.map((m) => m.id)).not.toContain(id);
    const backlinks = (await ok(ctx, 'GET', `/backlinks/${ctx.covec}`)).body as { backlinks: { entity: string; id: string }[] };
    expect(backlinks.backlinks.filter((b) => b.id === id).map((b) => b.entity)).toEqual(['note']);
    expect(AttachmentResponse.parse((await ok(ctx, 'GET', `/attachments/${file.id}`)).body).attachment.owner.entity).toBe('note');
    // A write to the hidden meeting half is refused.
    expect((await write(ctx, 'PATCH', `/meetings/meetings/${id}`, { expectedVersion: before.meeting.version + 1, title: 'x' })).status).toBe(404);

    // Trap T1: the database itself holds both halves and the outcomes between the two switches.
    const db = database(ctx);
    try {
      const noteRow = db.prepare('SELECT switched_away_at, body_md, type FROM note WHERE id = ?').get(id) as Record<string, unknown>;
      const meetingRow = db.prepare('SELECT switched_away_at, body_md, container_id, attendee_ids_json, series_id FROM meeting WHERE id = ?').get(id) as Record<string, unknown>;
      expect([noteRow['switched_away_at'], noteRow['type'], noteRow['body_md']]).toEqual([null, 'note', before.meeting.bodyMd]);
      expect(meetingRow['switched_away_at']).not.toBeNull();
      expect([meetingRow['body_md'], meetingRow['container_id'], meetingRow['series_id']]).toEqual(['', null, series.id]);
      expect(JSON.parse(String(meetingRow['attendee_ids_json']))).toEqual(before.meeting.attendeeIds);
      const stored = db.prepare('SELECT topic_id, outcome FROM agenda_topic_outcome WHERE meeting_id = ? AND deleted_at IS NULL ORDER BY topic_id').all(id) as { topic_id: string; outcome: string }[];
      expect(stored.map((o) => [o.topic_id, o.outcome])).toEqual([...outcomes].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
    } finally {
      db.close();
    }

    // Edited as a note, then note → meeting.
    await ok(ctx, 'PATCH', `/notes/${id}`, { expectedVersion: asNote.version, bodyMd: `${asNote.bodyMd}\n\nLisäys muistiinpanona.` });
    const edited = await note(ctx, id);
    const toMeeting = await ok(ctx, 'POST', '/type-switch', { entity: 'note', id, expectedVersion: edited.version });
    expect(TypeSwitchResponse.parse(toMeeting.body)).toMatchObject({ entity: 'meeting', id });
    const after = await meeting(ctx, id);
    expect(after.meeting).toMatchObject({ id, title: before.meeting.title, date: before.meeting.date, seriesId: series.id, attendeeIds: before.meeting.attendeeIds, bodyMd: edited.bodyMd, switchedTo: null, hasHiddenNote: true });
    expect(after.agenda.filter((a) => a.outcome !== null).map((a) => [a.topic.id, a.outcome])).toEqual(outcomes);
    expect(AttachmentResponse.parse((await ok(ctx, 'GET', `/attachments/${file.id}`)).body).attachment.owner.entity).toBe('meeting');
    expect((await note(ctx, id)).switchedTo).toBe('meeting');
    // The history of both types is kept under the one ID.
    const meetingHistory = HistoryResponse.parse((await ok(ctx, 'GET', `/history/meeting/${id}`)).body);
    const noteHistory = HistoryResponse.parse((await ok(ctx, 'GET', `/history/note/${id}`)).body);
    expect(meetingHistory.versions.length).toBeGreaterThanOrEqual(4);
    expect(noteHistory.versions.some((v) => String(v.changes['body_md']?.new ?? '').includes('Lisäys muistiinpanona.'))).toBe(true);
    // The hidden note half's history is read, not restored.
    const refused = await write(ctx, 'POST', `/history/note/${id}/restore`, { versionNo: 1, expectedVersion: (await note(ctx, id)).version });
    expect([refused.status, (refused.body as ApiErrorBody).error]).toEqual([409, 'history-refused']);

    // Undo of the last switch: a note again; redo: a meeting again. Nothing goes to the trash.
    const undo = UndoResponse.parse((await ok(ctx, 'POST', '/history/undo', { writes: toMeeting.writes })).body);
    expect(undo.items).toBeGreaterThanOrEqual(2);
    expect(await note(ctx, id)).toMatchObject({ switchedTo: null, deletedAt: null, bodyMd: edited.bodyMd });
    expect((await meeting(ctx, id)).meeting).toMatchObject({ switchedTo: 'note', deletedAt: null });
    const undoRes = await write(ctx, 'POST', '/history/undo', { writes: toMeeting.writes });
    expect(undoRes.status).toBe(409);
  });

  it('a note switched to a meeting for the first time; the undo hides the new meeting half instead of moving it to the trash; a log entry does not switch', async () => {
    const ctx = await setup();
    const n = await createNote(ctx, { type: 'note', containerId: ctx.covec, bodyMd: 'Aloituspalaveri\n\n- [ ] Soita' });
    const res = await ok(ctx, 'POST', '/type-switch', { entity: 'note', id: n.id, expectedVersion: n.version });
    // The create of the meeting half is not part of the action's undo.
    expect(res.writes.some((w) => w.entity === 'meeting' && w.versionNo === 1)).toBe(false);
    const m = (await meeting(ctx, n.id)).meeting;
    // A note without a title gives the meeting the first line of its text; today in the workspace time zone is its date.
    expect(m).toMatchObject({ title: 'Aloituspalaveri', containerId: ctx.covec, seriesId: null, attendeeIds: [], bodyMd: n.bodyMd, date: '2026-01-15' });
    expect((await entries(ctx, ctx.covec)).filter((e) => e.id === n.id).map((e) => e.entity)).toEqual(['meeting']);
    UndoResponse.parse((await ok(ctx, 'POST', '/history/undo', { writes: res.writes })).body);
    expect(await note(ctx, n.id)).toMatchObject({ switchedTo: null, containerId: ctx.covec, bodyMd: n.bodyMd });
    const hidden = (await meeting(ctx, n.id)).meeting;
    expect([hidden.switchedTo, hidden.deletedAt]).toEqual(['note', null]);
    const trash = (await ok(ctx, 'GET', '/trash')).body as { items: { id: string }[] };
    expect(trash.items.map((i) => i.id)).not.toContain(n.id);

    const log = await createNote(ctx, { type: 'log', containerId: ctx.covec, title: 'Loki' });
    expect((await write(ctx, 'POST', '/type-switch', { entity: 'note', id: log.id, expectedVersion: log.version })).status).toBe(400);
  });
});

describe('turn into project (T-020 O4, C4)', () => {
  it('after "turn into project" the original item is unchanged except for its link, and each open action item is a task of the new project', async () => {
    const ctx = await setup();
    const db0 = database(ctx);
    const doneTask = db0.prepare('SELECT id FROM task WHERE deleted_at IS NULL ORDER BY id LIMIT 1').pluck().get() as string;
    db0.close();
    const body = [
      'Selvitys "Ö"',
      '',
      '- [ ] Pyydä tarjous 🦺',
      '- [x] Tehty jo',
      `- [ ] Jo tehtävä [[task:${doneTask}|vanha]]`,
      `* [ ] Mittaa [[project:${ctx.covec}|Covec]]`,
      '```',
      '- [ ] koodissa',
      '```',
    ].join('\n');
    const n = await createNote(ctx, { type: 'note', title: 'Uusi linja', folderId: ctx.lines, bodyMd: body });
    const res = await ok(ctx, 'POST', '/turn-into-project', { entity: 'note', id: n.id, expectedVersion: n.version }, 201);
    const { project, taskIds } = TurnIntoProjectResponse.parse(res.body);
    expect(project).toMatchObject({ kind: 'project', name: 'Uusi linja', folderId: ctx.lines, status: DEFAULT_PROJECT_STATUS });
    // The original: the same row, only its link changed (and its version).
    const after = await note(ctx, n.id);
    const { containerId, folderId, version, updatedAt, ...rest } = after;
    const { containerId: c0, folderId: f0, version: v0, updatedAt: u0, ...rest0 } = n;
    expect(rest).toEqual(rest0);
    expect([containerId, folderId, version, c0, f0]).toEqual([project.id, null, v0 + 1, null, ctx.lines]);
    // One task per open action item, in the order of the text, in the project, naming the note.
    const tasks = await Promise.all(taskIds.map(async (id) => TaskResponse.parse((await ok(ctx, 'GET', `/tasks/${id}`)).body).task));
    expect(tasks.map((t) => [t.title, t.containerId, t.sourceRef, t.status])).toEqual([
      ['Pyydä tarjous 🦺', project.id, n.id, 'todo'],
      ['Mittaa Covec', project.id, n.id, 'todo'],
    ]);
    expect((await entries(ctx, project.id)).map((e) => e.id)).toEqual([n.id]);
    // Only a standalone item is turned into a project.
    const again = await write(ctx, 'POST', '/turn-into-project', { entity: 'note', id: n.id, expectedVersion: after.version });
    expect([again.status, (again.body as ApiErrorBody).error]).toEqual([409, 'item-linked']);

    // Undo: the project and its tasks go to the trash, the note stands alone in its folder again.
    UndoResponse.parse((await ok(ctx, 'POST', '/history/undo', { writes: res.writes })).body);
    expect(await note(ctx, n.id)).toMatchObject({ containerId: null, folderId: ctx.lines });
    expect(ItemResponse.parse((await ok(ctx, 'GET', `/items/${project.id}`)).body).item.deletedAt).not.toBeNull();
  });

  it('a standalone meeting becomes a project at the top level; the meeting record keeps its attendees and text', async () => {
    const ctx = await setup();
    const m = await createMeeting(ctx, { title: 'Hankintapalaveri', date: '2026-01-13' });
    const people = (await ok(ctx, 'GET', '/people')).body as { people: { id: string }[] };
    const attendees = people.people.slice(0, 2).map((p) => p.id);
    const withPeople = MeetingResponse.parse(
      (await ok(ctx, 'PATCH', `/meetings/meetings/${m.id}`, { expectedVersion: m.version, attendeeIds: attendees, bodyMd: '- [ ] Kilpailuta' })).body,
    ).meeting;
    const res = await ok(ctx, 'POST', '/turn-into-project', { entity: 'meeting', id: m.id, expectedVersion: withPeople.version }, 201);
    const { project, taskIds } = TurnIntoProjectResponse.parse(res.body);
    expect([project.name, project.folderId, taskIds.length]).toEqual(['Hankintapalaveri', null, 1]);
    const after = (await meeting(ctx, m.id)).meeting;
    expect(after).toMatchObject({ containerId: project.id, folderId: null, attendeeIds: attendees, bodyMd: '- [ ] Kilpailuta', title: 'Hankintapalaveri', deletedAt: null });
  });
});
