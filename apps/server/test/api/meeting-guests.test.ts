// Free-text attendees and the location of a meeting over the API (task T-066 C2, C3, C4, C8, C9; spec
// UC5, UC13, `D-100`, `D-101`). The seeded series has default attendees (trap T1) and a default location.
import {
  type ApiErrorBody,
  HistoryResponse,
  type Meeting,
  MeetingDetailResponse,
  MeetingResponse,
  PeopleResponse,
  parseWrites,
  SeriesDetailResponse,
  SeriesListResponse,
  SeriesResponse,
  WorkspaceListResponse,
  WRITES_HEADER,
} from '@valmu/schema';
import { isErrorLine, type IsolatedInstance, SEED_MEETINGS, startIsolatedInstance, WORKSPACE_NAMES } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect((await call<{ invariants: { ok: boolean } }>(i, 'POST', '/api/invariants/check')).status).toBe(200);
    expect((await call<{ invariants: { ok: boolean } }>(i, 'GET', '/api/health')).body.invariants.ok).toBe(true);
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

async function setup() {
  const instance = await startIsolatedInstance();
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  /** A call that must succeed: its body, and the versions it wrote. */
  const ok = async (method: string, path: string, body?: unknown) => {
    const res = await instance.api(`/api/w/${w}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) });
    const json: unknown = await res.json();
    expect(res.ok, `${method} ${path}: ${JSON.stringify(json)}`).toBe(true);
    return { body: json, writes: parseWrites(res.headers.get(WRITES_HEADER)) };
  };
  const refused = async (method: string, path: string, body: unknown) => {
    const res = await call<ApiErrorBody>(instance, method, `/api/w/${w}${path}`, body);
    return [res.status, res.body.error];
  };
  const series = SeriesListResponse.parse((await ok('GET', '/meetings/series')).body).series.find((s) => s.name === SEED_MEETINGS.series);
  if (!series) throw new Error('seed: series');
  const meeting = async (id: string) => MeetingDetailResponse.parse((await ok('GET', `/meetings/meetings/${id}`)).body).meeting;
  const patch = async (m: Meeting, values: Record<string, unknown>) =>
    MeetingResponse.parse((await ok('PATCH', `/meetings/meetings/${m.id}`, { expectedVersion: m.version, ...values })).body).meeting;
  const next = async () => MeetingResponse.parse((await ok('POST', '/meetings/meetings', { seriesId: series.id })).body).meeting;
  const people = async () => PeopleResponse.parse((await ok('GET', '/people')).body).people;
  return { ok, refused, series, meeting, patch, next, people };
}

describe('T-066 free-text attendees', () => {
  it('C2, T1: a free-text attendee is only in its own meeting: not a person, not a default attendee, not in the next meeting', async () => {
    const { ok, series, patch, next, people } = await setup();
    const before = await people();
    const m = await patch(await next(), { guestNames: ['  Vieras Åkerlund ', 'Toinen vieras'] });
    expect(m.guestNames).toEqual(['Vieras Åkerlund', 'Toinen vieras']);
    expect(m.attendeeIds).toEqual(series.defaultAttendeeIds);
    expect(await people()).toEqual(before);
    const after = await next();
    expect(series.defaultAttendeeIds).toHaveLength(2);
    expect(after.attendeeIds).toEqual(series.defaultAttendeeIds);
    expect(after.guestNames).toEqual([]);
    const detail = SeriesDetailResponse.parse((await ok('GET', `/meetings/series/${series.id}`)).body).series;
    expect(detail.defaultAttendeeIds).toEqual(series.defaultAttendeeIds);
  });

  it('refuses a name twice (ignoring case), an empty name and a name of two lines, and free text as a default attendee', async () => {
    const { refused, series, next } = await setup();
    const m = await next();
    for (const guestNames of [['Åke', 'ÅKE '], [' '], ['a\nb'], ['x'.repeat(201)]]) {
      expect(await refused('PATCH', `/meetings/meetings/${m.id}`, { expectedVersion: m.version, guestNames }), JSON.stringify(guestNames)).toEqual([400, 'invalid-input']);
    }
    expect(await refused('PATCH', `/meetings/series/${series.id}`, { expectedVersion: series.version, defaultAttendeeIds: ['Vieras'] })).toEqual([400, 'invalid-input']);
  });

  it('C3: "Add to People" creates the person and puts them in the place of the name; one undo reverses both, and its undo repeats them', async () => {
    const { ok, refused, meeting, patch, next, people } = await setup();
    const before = await people();
    const m = await patch(await next(), { guestNames: ['Vieras Åkerlund', 'Toinen vieras'] });
    const url = `/meetings/meetings/${m.id}/guest-to-person`;
    const added = await ok('POST', url, { expectedVersion: m.version, name: 'Vieras Åkerlund' });
    const changed = MeetingResponse.parse(added.body).meeting;
    const person = (await people()).find((p) => !before.some((b) => b.id === p.id));
    expect(person).toMatchObject({ name: 'Vieras Åkerlund', deletedAt: null });
    expect(changed.attendeeIds).toEqual([...m.attendeeIds, person?.id]);
    expect(changed.guestNames).toEqual(['Toinen vieras']);
    // One action: both writes are in one answer, so one undo takes both back.
    expect(added.writes.map((w) => w.entity).sort()).toEqual(['meeting', 'person']);

    // Refused, and no person is left behind: an outdated version, a name that is not in the meeting.
    const count = (await people()).length;
    expect(await refused('POST', url, { expectedVersion: m.version, name: 'Toinen vieras' })).toEqual([409, 'version-conflict']);
    expect(await refused('POST', url, { expectedVersion: changed.version, name: 'Kuka' })).toEqual([404, 'not-found']);
    expect(await people()).toHaveLength(count);

    const undone = await ok('POST', '/history/undo', { writes: added.writes });
    expect(await meeting(m.id)).toMatchObject({ attendeeIds: m.attendeeIds, guestNames: m.guestNames });
    expect((await people()).filter((p) => p.deletedAt === null).map((p) => p.id)).toEqual(before.filter((p) => p.deletedAt === null).map((p) => p.id));
    await ok('POST', '/history/undo', { writes: undone.writes });
    expect(await meeting(m.id)).toMatchObject({ attendeeIds: changed.attendeeIds, guestNames: ['Toinen vieras'] });
    expect((await people()).find((p) => p.id === person?.id)?.deletedAt).toBeNull();
  });
});

describe('T-066 the location of a meeting', () => {
  it('C8: a new meeting starts with the default location of its series; a change of either leaves the other as it is', async () => {
    const { ok, refused, series, meeting, patch, next } = await setup();
    const getSeries = async () => SeriesDetailResponse.parse((await ok('GET', `/meetings/series/${series.id}`)).body).series;
    expect(series.defaultLocation).toBe(SEED_MEETINGS.defaultLocation);
    const first = await next();
    expect(first.location).toBe('Teams');
    const own = await patch(first, { location: '  Asiakkaan toimisto ' });
    expect(own.location).toBe('Asiakkaan toimisto');
    expect((await getSeries()).defaultLocation).toBe('Teams');

    const second = await next();
    const changed = SeriesResponse.parse((await ok('PATCH', `/meetings/series/${series.id}`, { expectedVersion: series.version, defaultLocation: 'Kokoushuone 2' })).body).series;
    expect(changed.defaultLocation).toBe('Kokoushuone 2');
    expect([(await meeting(first.id)).location, (await meeting(second.id)).location]).toEqual(['Asiakkaan toimisto', 'Teams']);
    expect((await next()).location).toBe('Kokoushuone 2');

    await ok('PATCH', `/meetings/series/${series.id}`, { expectedVersion: changed.version, defaultLocation: null });
    expect((await next()).location).toBeNull();
    expect((await patch(own, { location: null })).location).toBeNull();
    expect(await refused('PATCH', `/meetings/meetings/${second.id}`, { expectedVersion: second.version, location: 'a\nb' })).toEqual([400, 'invalid-input']);
  });
});

it('T-066 C4, C9: free-text attendees and the location are in the history and restored with a version, and are there again after a switch to a note and back', async () => {
  const { ok, meeting, patch, next } = await setup();
  const start = await patch(await next(), { guestNames: ['Vieras'], location: 'Kallio' });
  const later = await patch(start, { guestNames: [], location: null });
  const history = HistoryResponse.parse((await ok('GET', `/history/meeting/${start.id}`)).body);
  expect(history.restorable).toEqual(expect.arrayContaining(['guest_names_json', 'location']));
  expect(history.versions[0]?.changes).toMatchObject({ guest_names_json: { old: '["Vieras"]', new: '[]' }, location: { old: 'Kallio', new: null } });
  await ok('POST', `/history/meeting/${start.id}/restore`, { versionNo: history.versions[1]?.versionNo, expectedVersion: later.version });
  const restored = await meeting(start.id);
  expect(restored).toMatchObject({ guestNames: ['Vieras'], location: 'Kallio' });

  const note = (await ok('POST', '/type-switch', { entity: 'meeting', id: start.id, expectedVersion: restored.version })).body as { version: number };
  await ok('POST', '/type-switch', { entity: 'note', id: start.id, expectedVersion: note.version });
  expect(await meeting(start.id)).toMatchObject({ guestNames: ['Vieras'], location: 'Kallio', switchedTo: null });
});
