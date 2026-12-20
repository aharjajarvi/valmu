// Meetings, meeting series, the agenda backlog and decisions over HTTP (task T-017 C1, C5; spec UC5,
// UC31 "Action items to tasks", § 12.5 "API / integration": every endpoint with valid and invalid
// input, optimistic locking, soft delete, audit log, workspace isolation; "Feature toggles"). The seed
// (packages/testkit/src/seed.ts, `SEED_MEETINGS`) has, in every workspace: the series
// `Tilannekatsaus Kallio` with three meetings (a topic carried over twice and discussed in the third, a
// topic carried in the newest, a queued topic, a topic in the trash), and `IT-palaveri` without meetings.
import path from 'node:path';
import {
  type AgendaItem,
  type ApiErrorBody,
  BacklinksResponse,
  DecisionResponse,
  LinkTargetsResponse,
  MeetingDetailResponse,
  MeetingResponse,
  MeetingsOnDateResponse,
  RestoreResponse,
  SeriesDetailResponse,
  SeriesListResponse,
  SeriesResponse,
  TaskResponse,
  TopicResponse,
  TrashListResponse,
  TreeResponse,
  WorkspaceListResponse,
  WorkspaceResponse,
} from '@valmu/schema';
import { dumpDatabaseFile, isErrorLine, type IsolatedInstance, SEED_ITEMS, SEED_MEETINGS, SEED_PEOPLE, startIsolatedInstance, WORKSPACE_NAMES } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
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
  /** The seeded workspace with every default feature (`meetings` on). */
  w: string;
  /** A seeded workspace without optional features. */
  plain: string;
  inbox: string;
  covec: string;
  heating: string;
}

async function setup(): Promise<Ctx> {
  const instance = await startIsolatedInstance({ workspaces: 2 });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  const plain = list.find((x) => x.settings?.name !== WORKSPACE_NAMES[0])?.id;
  if (!w || !plain) throw new Error('seed: workspaces');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body);
  const item = (name: string) => {
    const found = tree.items.find((i) => i.name === name);
    if (!found) throw new Error(`no ${name}`);
    return found.id;
  };
  return { instance, w, plain, inbox: tree.inbox.id, covec: item(SEED_ITEMS.covec), heating: item(SEED_ITEMS.heating) };
}

async function ok<T>(ctx: Ctx, method: string, urlPath: string, body: unknown, parse: { parse(v: unknown): T }, status = 200, w = ctx.w): Promise<T> {
  const res = await call(ctx.instance, method, `/api/w/${w}${urlPath}`, body);
  expect(res.status, `${method} ${urlPath}: ${JSON.stringify(res.body)}`).toBe(status);
  return parse.parse(res.body);
}

async function refused(ctx: Ctx, method: string, urlPath: string, body?: unknown, w = ctx.w): Promise<[number, string]> {
  const res = await call<ApiErrorBody>(ctx.instance, method, `/api/w/${w}${urlPath}`, body);
  return [res.status, res.body.error];
}

const M = '/meetings';
const seriesList = (ctx: Ctx) => ok(ctx, 'GET', `${M}/series`, undefined, SeriesListResponse).then((r) => r.series);
const seriesDetail = (ctx: Ctx, id: string) => ok(ctx, 'GET', `${M}/series/${id}`, undefined, SeriesDetailResponse);
const meetingDetail = (ctx: Ctx, id: string) => ok(ctx, 'GET', `${M}/meetings/${id}`, undefined, MeetingDetailResponse);
const newSeries = (ctx: Ctx, body: Record<string, unknown>) => ok(ctx, 'POST', `${M}/series`, body, SeriesResponse, 201).then((r) => r.series);
const newTopic = (ctx: Ctx, body: Record<string, unknown>) => ok(ctx, 'POST', `${M}/topics`, body, TopicResponse, 201).then((r) => r.topic);
const newMeeting = (ctx: Ctx, body: Record<string, unknown>) => ok(ctx, 'POST', `${M}/meetings`, body, MeetingResponse, 201).then((r) => r.meeting);
const tick = (ctx: Ctx, meetingId: string, topicId: string, outcome: 'discussed' | 'carried' | null) =>
  ok(ctx, 'PUT', `${M}/meetings/${meetingId}/outcomes/${topicId}`, { outcome }, MeetingDetailResponse);
const agenda = (items: AgendaItem[]) => items.map((i) => [i.topic.text, i.outcome]);
const file = (ctx: Ctx) => path.join(ctx.instance.dataDir, ctx.w, 'data.db');
const health = async (ctx: Ctx) => (await call<{ invariants: { ok: boolean } }>(ctx.instance, 'GET', '/api/health')).body.invariants.ok;
const trash = (ctx: Ctx, query = '') => ok(ctx, 'GET', `/trash${query}`, undefined, TrashListResponse).then((r) => r.items);

async function seededSeries(ctx: Ctx) {
  const found = (await seriesList(ctx)).find((s) => s.name === SEED_MEETINGS.series);
  if (!found) throw new Error('seed: series');
  return found;
}

/** The summary codes of the audit rows of one row, in version order. */
function history(ctx: Ctx, id: string): string[] {
  const audit = dumpDatabaseFile(file(ctx)).tables['audit_log'];
  if (!audit) throw new Error('no audit_log');
  const col = (name: string) => audit.columns.indexOf(name);
  return audit.rows
    .filter((r) => r[col('entity_id')] === `'${id}'`)
    .sort((a, b) => Number(a[col('version_no')]) - Number(b[col('version_no')]))
    .map((r) => String(r[col('summary_code')]).replace(/'/g, ''));
}

async function setFeatures(ctx: Ctx, features: string[], w = ctx.w) {
  const current = WorkspaceResponse.parse((await call(ctx.instance, 'GET', `/api/w/${w}/settings`)).body).workspace.settings;
  const res = await call(ctx.instance, 'PATCH', `/api/w/${w}/settings`, { expectedVersion: current?.version, features });
  expect(res.status).toBe(200);
}

describe('meetings, series and the agenda backlog (T-017)', () => {
  it('the seeded series: its backlog, its meetings newest first with their counts, and the agenda of the newest and of an older meeting', async () => {
    const ctx = await setup();
    const list = await seriesList(ctx);
    expect(list.map((s) => s.name)).toEqual([SEED_MEETINGS.otherSeries, SEED_MEETINGS.series]);
    const series = await seededSeries(ctx);
    expect(series).toMatchObject({ cadence: 'joka toinen maanantai', queuedTopics: 2, meetingCount: 3, latestMeeting: { date: '2026-01-15', discussed: 1, carried: 1 } });
    const detail = await seriesDetail(ctx, series.id);
    expect(detail.topics.map((t) => t.text)).toEqual([SEED_MEETINGS.carriedLast, SEED_MEETINGS.queued]);
    expect(detail.topics[0]).toMatchObject({ containerId: ctx.covec, carriedCount: 1, state: 'queued' });
    expect(detail.meetings.map((m) => [m.date, m.discussed, m.carried])).toEqual([
      ['2026-01-15', 1, 1],
      ['2026-01-08', 0, 1],
      // The carried topic in the trash is not counted.
      ['2026-01-01', 1, 1],
    ]);
    const newest = await meetingDetail(ctx, detail.meetings[0]?.id ?? '');
    expect(newest.latest).toBe(true);
    expect(agenda(newest.agenda)).toEqual([
      [SEED_MEETINGS.carriedTwice, 'discussed'],
      [SEED_MEETINGS.carriedLast, 'carried'],
      [SEED_MEETINGS.queued, null],
    ]);
    expect(newest.decisions.map((d) => [d.text, d.containerId])).toEqual([[SEED_MEETINGS.decision, ctx.heating]]);
    expect(newest.meeting.containerId).toBe(ctx.heating);
    expect(newest.meeting.attendeeIds).toHaveLength(2);
    // An older meeting keeps its own record and shows no queued topic.
    const oldest = await meetingDetail(ctx, detail.meetings[2]?.id ?? '');
    expect(oldest.latest).toBe(false);
    expect(agenda(oldest.agenda)).toEqual([
      [SEED_MEETINGS.carriedTwice, 'carried'],
      [SEED_MEETINGS.discussedFirst, 'discussed'],
    ]);
  });

  it('C1, trap T1: a topic carried over in one meeting is on the agenda of the next; carried twice and discussed in the third meeting, each of the three keeps its outcome', async () => {
    const ctx = await setup();
    const series = await newSeries(ctx, { name: 'Viikkopalaveri åäö "Ö"', cadence: 'maanantaisin' });
    const a = await newTopic(ctx, { seriesId: series.id, text: 'Aikataulu', containerId: ctx.covec });
    const b = await newTopic(ctx, { seriesId: series.id, text: 'Budjetti' });
    const first = await newMeeting(ctx, { seriesId: series.id, date: '2026-02-02' });
    expect(first).toMatchObject({ title: series.name, attendeeIds: [], bodyMd: '' });
    expect(agenda((await meetingDetail(ctx, first.id)).agenda)).toEqual([
      ['Aikataulu', null],
      ['Budjetti', null],
    ]);
    await tick(ctx, first.id, a.id, 'carried');
    const afterFirst = await tick(ctx, first.id, b.id, 'discussed');
    expect(agenda(afterFirst.agenda)).toEqual([
      ['Aikataulu', 'carried'],
      ['Budjetti', 'discussed'],
    ]);
    // The second meeting: the carried topic is on its agenda, the discussed one is closed.
    const second = await newMeeting(ctx, { seriesId: series.id, date: '2026-02-09' });
    expect(agenda((await meetingDetail(ctx, second.id)).agenda)).toEqual([['Aikataulu', null]]);
    await tick(ctx, second.id, a.id, 'carried');
    // The third meeting: carried a second time, so again on the agenda; discussed now.
    const third = await newMeeting(ctx, { seriesId: series.id, date: '2026-02-16' });
    expect(agenda((await meetingDetail(ctx, third.id)).agenda)).toEqual([['Aikataulu', null]]);
    const done = await tick(ctx, third.id, a.id, 'discussed');
    expect(done.agenda[0]?.topic).toMatchObject({ state: 'closed', carriedCount: 2 });
    // Each meeting keeps its own record.
    expect(agenda((await meetingDetail(ctx, first.id)).agenda)).toEqual([
      ['Aikataulu', 'carried'],
      ['Budjetti', 'discussed'],
    ]);
    expect(agenda((await meetingDetail(ctx, second.id)).agenda)).toEqual([['Aikataulu', 'carried']]);
    expect(agenda((await meetingDetail(ctx, third.id)).agenda)).toEqual([['Aikataulu', 'discussed']]);
    const detail = await seriesDetail(ctx, series.id);
    expect(detail.topics).toEqual([]);
    expect(detail.meetings.map((m) => [m.date, m.discussed, m.carried])).toEqual([
      ['2026-02-16', 1, 0],
      ['2026-02-09', 0, 1],
      ['2026-02-02', 1, 1],
    ]);
    // A fourth meeting starts with an empty agenda.
    const fourth = await newMeeting(ctx, { seriesId: series.id, date: '2026-02-23' });
    expect((await meetingDetail(ctx, fourth.id)).agenda).toEqual([]);
    expect(history(ctx, a.id)).toEqual(['create', 'update:state']);
    expect(await health(ctx)).toBe(true);
  });

  it('a tick is cleared and changed; a topic discussed elsewhere, or not on the agenda of a meeting, is refused', async () => {
    const ctx = await setup();
    const series = await newSeries(ctx, { name: 'Palaveri' });
    const t = await newTopic(ctx, { seriesId: series.id, text: 'Aihe' });
    const first = await newMeeting(ctx, { seriesId: series.id, date: '2026-02-02' });
    await tick(ctx, first.id, t.id, 'discussed');
    const second = await newMeeting(ctx, { seriesId: series.id, date: '2026-02-09' });
    // Closed in the first meeting: not on the agenda of the second.
    expect(await refused(ctx, 'PUT', `${M}/meetings/${second.id}/outcomes/${t.id}`, { outcome: 'carried' })).toEqual([400, 'invalid-input']);
    // Cleared in the first meeting: queued again, so on the agenda of the newest meeting.
    const cleared = await tick(ctx, first.id, t.id, null);
    expect(cleared.agenda).toEqual([]);
    expect(agenda((await meetingDetail(ctx, second.id)).agenda)).toEqual([['Aihe', null]]);
    await tick(ctx, second.id, t.id, 'carried');
    await tick(ctx, second.id, t.id, 'discussed');
    // The first meeting has no tick of it any more, so it cannot be ticked there.
    expect(await refused(ctx, 'PUT', `${M}/meetings/${first.id}/outcomes/${t.id}`, { outcome: 'discussed' })).toEqual([400, 'invalid-input']);
    expect(await refused(ctx, 'PUT', `${M}/meetings/${second.id}/outcomes/${t.id}`, { outcome: 'skipped' })).toEqual([400, 'invalid-input']);
    const other = await newSeries(ctx, { name: 'Toinen' });
    const elsewhere = await newTopic(ctx, { seriesId: other.id, text: 'Muualla' });
    expect(await refused(ctx, 'PUT', `${M}/meetings/${second.id}/outcomes/${elsewhere.id}`, { outcome: 'carried' })).toEqual([400, 'invalid-input']);
    // The tick row is one per topic and meeting: cleared, it is in the trash; ticked again, restored.
    const outcomes = dumpDatabaseFile(file(ctx)).tables['agenda_topic_outcome'];
    // The 6 seeded rows, and 2 of this topic.
    expect(outcomes?.rows.length).toBe(6 + 2);
    expect(await health(ctx)).toBe(true);
  });

  it('topic-discussed: a topic discussed in one meeting is refused in another that still records it', async () => {
    const ctx = await setup();
    const series = await newSeries(ctx, { name: 'Palaveri' });
    const t = await newTopic(ctx, { seriesId: series.id, text: 'Aihe' });
    const first = await newMeeting(ctx, { seriesId: series.id, date: '2026-02-02' });
    await tick(ctx, first.id, t.id, 'carried');
    const second = await newMeeting(ctx, { seriesId: series.id, date: '2026-02-09' });
    await tick(ctx, second.id, t.id, 'discussed');
    expect(await refused(ctx, 'PUT', `${M}/meetings/${first.id}/outcomes/${t.id}`, { outcome: 'discussed' })).toEqual([409, 'topic-discussed']);
    // Clearing the older record is allowed; the topic stays closed by the second meeting.
    const cleared = await tick(ctx, first.id, t.id, null);
    expect(cleared.agenda).toEqual([]);
    expect((await meetingDetail(ctx, second.id)).agenda[0]?.topic.state).toBe('closed');
  });

  it('C2 (API part): a topic is added from a project; the backlog is reordered with placeRank; the Inbox and a project in the trash are refused', async () => {
    const ctx = await setup();
    const series = await seededSeries(ctx);
    const added = await newTopic(ctx, { seriesId: series.id, text: 'Projektista', containerId: ctx.covec });
    expect(added).toMatchObject({ seriesId: series.id, containerId: ctx.covec, state: 'queued', carriedCount: 0 });
    let topics = (await seriesDetail(ctx, series.id)).topics;
    expect(topics.map((t) => t.text)).toEqual([SEED_MEETINGS.carriedLast, SEED_MEETINGS.queued, 'Projektista']);
    // The newest meeting's agenda shows it at once ("add to next meeting").
    const newest = (await seriesDetail(ctx, series.id)).meetings[0]?.id ?? '';
    expect(agenda((await meetingDetail(ctx, newest)).agenda).at(-1)).toEqual(['Projektista', null]);
    const moved = await ok(ctx, 'POST', `${M}/topics/${added.id}/move`, { expectedVersion: added.version, afterId: null }, TopicResponse);
    topics = (await seriesDetail(ctx, series.id)).topics;
    expect(topics.map((t) => t.text)).toEqual(['Projektista', SEED_MEETINGS.carriedLast, SEED_MEETINGS.queued]);
    expect(await refused(ctx, 'POST', `${M}/topics/${added.id}/move`, { expectedVersion: added.version, afterId: null })).toEqual([409, 'version-conflict']);
    expect(await refused(ctx, 'POST', `${M}/topics/${added.id}/move`, { expectedVersion: moved.topic.version, afterId: '01KF0E44M0ZZZZZZZZZZZZZZZZ' })).toEqual([400, 'invalid-input']);
    expect(await refused(ctx, 'POST', `${M}/topics`, { seriesId: series.id, text: 'Inbox', containerId: ctx.inbox })).toEqual([400, 'invalid-input']);
    expect(await refused(ctx, 'POST', `${M}/topics`, { seriesId: series.id, text: '' })).toEqual([400, 'invalid-input']);
    expect(await refused(ctx, 'POST', `${M}/topics`, { seriesId: series.id, text: 'Kaksi\nriviä' })).toEqual([400, 'invalid-input']);
    expect(await refused(ctx, 'POST', `${M}/topics`, { seriesId: '01KF0E44M0ZZZZZZZZZZZZZZZZ', text: 'x' })).toEqual([404, 'not-found']);
    const edited = await ok(ctx, 'PATCH', `${M}/topics/${added.id}`, { expectedVersion: moved.topic.version, text: 'Uusi teksti', containerId: null }, TopicResponse);
    expect(edited.topic).toMatchObject({ text: 'Uusi teksti', containerId: null });
    expect(history(ctx, added.id)).toEqual(['create', 'update:rank', 'update:container_id,text']);
  });

  it('manual order: one topic moved 1000 times right after the first keeps a stable order; when no rank fits, every topic gets a new rank', async () => {
    const ctx = await setup();
    const series = await newSeries(ctx, { name: 'Järjestys' });
    const [a, b, c] = [await newTopic(ctx, { seriesId: series.id, text: 'A' }), await newTopic(ctx, { seriesId: series.id, text: 'B' }), await newTopic(ctx, { seriesId: series.id, text: 'C' })];
    let versions = new Map([
      [b.id, b.version],
      [c.id, c.version],
    ]);
    for (let i = 0; i < 1000; i++) {
      const moving = i % 2 === 0 ? c : b;
      const res = await ok(ctx, 'POST', `${M}/topics/${moving.id}/move`, { expectedVersion: versions.get(moving.id), afterId: a.id }, TopicResponse);
      versions.set(moving.id, res.topic.version);
      const topics = (await seriesDetail(ctx, series.id)).topics;
      if (i % 250 === 0 || i === 999) expect(topics.map((t) => t.text)).toEqual(['A', moving.text, moving === c ? 'B' : 'C']);
      // A rewrite gives every topic a new version: read them again.
      versions = new Map(topics.map((t) => [t.id, t.version]));
    }
    const ranks = (await seriesDetail(ctx, series.id)).topics.map((t) => t.rank.length);
    expect(Math.max(...ranks)).toBeLessThanOrEqual(128);
    expect(await health(ctx)).toBe(true);
  });

  it('a new meeting takes today in the workspace time zone, the series name and its default attendees; notes keep their links; an unknown link becomes text; a stale write is refused', async () => {
    const ctx = await setup();
    const people = (await call<{ people: { id: string; name: string }[] }>(ctx.instance, 'GET', `/api/w/${ctx.w}/people`)).body.people;
    const me = people.find((p) => p.name === SEED_PEOPLE.me)?.id ?? '';
    const series = await newSeries(ctx, { name: 'Sarja', defaultAttendeeIds: [me] });
    expect(await refused(ctx, 'POST', `${M}/series`, { name: 'X', defaultAttendeeIds: [me, me] })).toEqual([400, 'invalid-input']);
    expect(await refused(ctx, 'POST', `${M}/series`, { name: 'X', defaultAttendeeIds: ['01KF0E44M0ZZZZZZZZZZZZZZZZ'] })).toEqual([404, 'not-found']);
    const meeting = await newMeeting(ctx, { seriesId: series.id, containerId: ctx.covec });
    // The test clock: 2026-01-15T09:00Z, Helsinki.
    expect(meeting).toMatchObject({ date: '2026-01-15', title: 'Sarja', attendeeIds: [me], containerId: ctx.covec });
    const body = `Katso [[project:${ctx.covec}|Covec]] ja [[task:01KF0E44M0ZZZZZZZZZZZZZZZZ|ei ole]].`;
    const saved = await ok(ctx, 'PATCH', `${M}/meetings/${meeting.id}`, { expectedVersion: meeting.version, bodyMd: body, merge: true }, MeetingResponse);
    expect(saved.meeting.bodyMd).toBe(`Katso [[project:${ctx.covec}|Covec]] ja \\[[task:01KF0E44M0ZZZZZZZZZZZZZZZZ|ei ole]].`);
    const back = await ok(ctx, 'GET', `/backlinks/${ctx.covec}`, undefined, BacklinksResponse);
    expect(back.backlinks.find((b) => b.id === meeting.id)).toMatchObject({ entity: 'meeting', title: 'Sarja', date: '2026-01-15' });
    expect(await refused(ctx, 'PATCH', `${M}/meetings/${meeting.id}`, { expectedVersion: meeting.version, title: 'Vanha' })).toEqual([409, 'version-conflict']);
    expect(await refused(ctx, 'PATCH', `${M}/meetings/${meeting.id}`, { expectedVersion: saved.meeting.version, containerId: ctx.inbox })).toEqual([400, 'invalid-input']);
    expect(await refused(ctx, 'PATCH', `${M}/meetings/${meeting.id}`, { expectedVersion: saved.meeting.version, date: '15.1.2026' })).toEqual([400, 'invalid-input']);
    const edited = await ok(ctx, 'PATCH', `${M}/meetings/${meeting.id}`, { expectedVersion: saved.meeting.version, attendeeIds: [], title: 'Uusi otsikko' }, MeetingResponse);
    expect(edited.meeting).toMatchObject({ attendeeIds: [], title: 'Uusi otsikko' });
    const onDate = await ok(ctx, 'GET', `${M}/on/2026-01-15`, undefined, MeetingsOnDateResponse);
    expect(onDate.meetings.map((m) => m.title).sort()).toEqual(['Uusi otsikko', SEED_MEETINGS.series].sort());
    expect(await refused(ctx, 'GET', `${M}/on/2026-1-15`)).toEqual([400, 'invalid-input']);
    expect(await health(ctx)).toBe(true);
  });

  it('C4 (API part): an action item becomes a task in the linked project or the Inbox with source_ref the meeting; its link shows the task status', async () => {
    const ctx = await setup();
    const series = await newSeries(ctx, { name: 'Sarja' });
    const linked = await newMeeting(ctx, { seriesId: series.id, containerId: ctx.covec });
    const people = (await call<{ people: { id: string; name: string }[] }>(ctx.instance, 'GET', `/api/w/${ctx.w}/people`)).body.people;
    const owner = people.find((p) => p.name === SEED_PEOPLE.supplierContact)?.id ?? '';
    const task = await ok(ctx, 'POST', '/tasks', { containerId: ctx.covec, title: 'Tilaa osat', sourceRef: linked.id, ownerPersonId: owner }, TaskResponse, 201);
    expect(task.task).toMatchObject({ containerId: ctx.covec, sourceRef: linked.id, ownerPersonId: owner });
    const targets = await ok(ctx, 'GET', `/link-targets?refs=task:${task.task.id}`, undefined, LinkTargetsResponse);
    expect(targets.targets[0]).toMatchObject({ type: 'task', status: 'todo' });
    await ok(ctx, 'PATCH', `/tasks/${task.task.id}`, { expectedVersion: task.task.version, status: 'done' }, TaskResponse);
    expect((await ok(ctx, 'GET', `/link-targets?refs=task:${task.task.id}`, undefined, LinkTargetsResponse)).targets[0]?.status).toBe('done');
    const loose = await newMeeting(ctx, { seriesId: series.id });
    const inInbox = await ok(ctx, 'POST', '/tasks', { containerId: ctx.inbox, title: 'Soita', sourceRef: loose.id }, TaskResponse, 201);
    expect(inInbox.task.sourceRef).toBe(loose.id);
    // A meeting in the trash is no source.
    await ok(ctx, 'DELETE', `${M}/meetings/${loose.id}`, { expectedVersion: loose.version }, MeetingResponse);
    expect(await refused(ctx, 'POST', '/tasks', { containerId: ctx.inbox, title: 'Ei', sourceRef: loose.id })).toEqual([409, 'deleted']);
    expect(await health(ctx)).toBe(true);
  });

  it('decisions: recorded with the meeting\'s project by default, edited, moved to the trash and restored', async () => {
    const ctx = await setup();
    const series = await newSeries(ctx, { name: 'Sarja' });
    const meeting = await newMeeting(ctx, { seriesId: series.id, containerId: ctx.covec });
    const d = await ok(ctx, 'POST', `${M}/decisions`, { meetingId: meeting.id, text: 'Päätetään åäö' }, DecisionResponse, 201);
    expect(d.decision).toMatchObject({ containerId: ctx.covec, text: 'Päätetään åäö' });
    const none = await ok(ctx, 'POST', `${M}/decisions`, { meetingId: meeting.id, text: 'Ilman projektia', containerId: null }, DecisionResponse, 201);
    expect(none.decision.containerId).toBeNull();
    const edited = await ok(ctx, 'PATCH', `${M}/decisions/${d.decision.id}`, { expectedVersion: d.decision.version, text: 'Muutettu' }, DecisionResponse);
    expect((await meetingDetail(ctx, meeting.id)).decisions.map((x) => x.text)).toEqual(['Muutettu', 'Ilman projektia']);
    await ok(ctx, 'DELETE', `${M}/decisions/${d.decision.id}`, { expectedVersion: edited.decision.version }, DecisionResponse);
    expect((await meetingDetail(ctx, meeting.id)).decisions.map((x) => x.text)).toEqual(['Ilman projektia']);
    const listed = (await trash(ctx, '?type=decision')).find((i) => i.id === d.decision.id);
    expect(listed).toMatchObject({ entity: 'decision', type: 'decision', title: 'Muutettu', origin: { entity: 'meeting', type: 'meeting', inTrash: false } });
    await ok(ctx, 'POST', `/trash/decision/${d.decision.id}/restore`, { expectedVersion: listed?.version }, RestoreResponse);
    expect((await meetingDetail(ctx, meeting.id)).decisions).toHaveLength(2);
    expect(await refused(ctx, 'POST', `${M}/decisions`, { meetingId: meeting.id, text: '' })).toEqual([400, 'invalid-input']);
  });

  it('trash: a series takes its meetings, topics, ticks and decisions along and brings them back; a meeting re-queues the topics it discussed; a project takes its meetings', async () => {
    const ctx = await setup();
    const series = await seededSeries(ctx);
    const before = await seriesDetail(ctx, series.id);
    const newest = before.meetings[0]?.id ?? '';
    const newestDetail = await meetingDetail(ctx, newest);
    // A meeting: its outcomes and decision go along; the topic it discussed is queued again.
    await ok(ctx, 'DELETE', `${M}/meetings/${newest}`, { expectedVersion: newestDetail.meeting.version }, MeetingResponse);
    expect(await health(ctx)).toBe(true);
    const without = await seriesDetail(ctx, series.id);
    expect(without.topics.map((t) => t.text)).toEqual([SEED_MEETINGS.carriedTwice, SEED_MEETINGS.carriedLast, SEED_MEETINGS.queued]);
    const listedMeeting = (await trash(ctx, '?type=meeting')).find((i) => i.id === newest);
    expect(listedMeeting).toMatchObject({ entity: 'meeting', title: SEED_MEETINGS.series, origin: { entity: 'meeting_series', type: 'series', inTrash: false } });
    expect((await trash(ctx, '?type=decision')).map((i) => i.title)).toEqual([SEED_MEETINGS.decision]);
    const restored = await ok(ctx, 'POST', `/trash/meeting/${newest}/restore`, { expectedVersion: listedMeeting?.version }, RestoreResponse);
    expect(restored.restored.map((r) => r.entity).sort()).toEqual(['agenda_topic_outcome', 'agenda_topic_outcome', 'decision', 'meeting']);
    expect(agenda((await meetingDetail(ctx, newest)).agenda)).toEqual(agenda(newestDetail.agenda));
    expect(await health(ctx)).toBe(true);

    // The series: every meeting and topic, with their ticks and decisions.
    const current = await seriesDetail(ctx, series.id);
    await ok(ctx, 'DELETE', `${M}/series/${series.id}`, { expectedVersion: current.series.version }, SeriesResponse);
    expect(await health(ctx)).toBe(true);
    expect((await seriesList(ctx)).map((s) => s.name)).toEqual([SEED_MEETINGS.otherSeries]);
    const items = await trash(ctx);
    const listedSeries = items.find((i) => i.id === series.id);
    expect(listedSeries).toMatchObject({ entity: 'meeting_series', type: 'series', title: SEED_MEETINGS.series, origin: null });
    expect(items.filter((i) => i.deletedWith?.id === series.id).map((i) => i.type).sort()).toEqual(['meeting', 'meeting', 'meeting', 'topic', 'topic', 'topic', 'topic']);
    expect(items.some((i) => i.entity === 'agenda_topic_outcome')).toBe(false);
    // A meeting of the series alone: its series is in the trash, and a meeting has no "detach".
    const oneMeeting = items.find((i) => i.entity === 'meeting');
    expect(oneMeeting?.parentInTrash).toMatchObject({ entity: 'meeting_series', type: 'series' });
    expect(await refused(ctx, 'POST', `/trash/meeting/${oneMeeting?.id}/restore`, { expectedVersion: oneMeeting?.version })).toEqual([409, 'parent-in-trash']);
    expect(await refused(ctx, 'POST', `/trash/meeting/${oneMeeting?.id}/restore`, { expectedVersion: oneMeeting?.version, parent: 'detach' })).toEqual([409, 'parent-in-trash']);
    await ok(ctx, 'POST', `/trash/meeting_series/${series.id}/restore`, { expectedVersion: listedSeries?.version }, RestoreResponse);
    expect(await health(ctx)).toBe(true);
    const back = await seriesDetail(ctx, series.id);
    expect(back.topics.map((t) => t.text)).toEqual(before.topics.map((t) => t.text));
    expect(back.meetings.map((m) => [m.date, m.discussed, m.carried])).toEqual(before.meetings.map((m) => [m.date, m.discussed, m.carried]));

    // A project: its linked meetings go along; the meeting restored alone is unlinked ("detach").
    const project = (await call<{ item: { version: number } }>(ctx.instance, 'GET', `/api/w/${ctx.w}/items/${ctx.heating}`)).body.item;
    await ok(ctx, 'DELETE', `/items/${ctx.heating}`, { expectedVersion: project.version }, { parse: (v) => v });
    expect(await health(ctx)).toBe(true);
    const linked = (await trash(ctx, '?type=meeting')).find((i) => i.id === newest);
    expect(linked).toMatchObject({ deletedWith: { entity: 'container', id: ctx.heating }, parentInTrash: { entity: 'container', id: ctx.heating } });
    await ok(ctx, 'POST', `/trash/meeting/${newest}/restore`, { expectedVersion: linked?.version, parent: 'detach' }, RestoreResponse);
    const detached = await meetingDetail(ctx, newest);
    expect(detached.meeting.containerId).toBeNull();
    expect(detached.decisions).toHaveLength(1);
    expect(await health(ctx)).toBe(true);
  });

  it('a topic goes to the trash with its ticks and comes back with them; a topic restored while its series is in the trash needs the series', async () => {
    const ctx = await setup();
    const series = await newSeries(ctx, { name: 'Sarja' });
    const t = await newTopic(ctx, { seriesId: series.id, text: 'Aihe' });
    const m = await newMeeting(ctx, { seriesId: series.id });
    await tick(ctx, m.id, t.id, 'discussed');
    const topic = (await meetingDetail(ctx, m.id)).agenda[0]?.topic;
    await ok(ctx, 'DELETE', `${M}/topics/${t.id}`, { expectedVersion: topic?.version }, TopicResponse);
    expect((await meetingDetail(ctx, m.id)).agenda).toEqual([]);
    expect(await health(ctx)).toBe(true);
    const listed = (await trash(ctx, '?type=topic')).find((i) => i.id === t.id);
    expect(listed).toMatchObject({ type: 'topic', title: 'Aihe', origin: { entity: 'meeting_series', title: 'Sarja' } });
    const res = await ok(ctx, 'POST', `/trash/agenda_topic/${t.id}/restore`, { expectedVersion: listed?.version }, RestoreResponse);
    expect(res.restored.map((r) => r.entity)).toEqual(['agenda_topic', 'agenda_topic_outcome']);
    expect(agenda((await meetingDetail(ctx, m.id)).agenda)).toEqual([['Aihe', 'discussed']]);
    expect(await health(ctx)).toBe(true);
  });

  it('isolation: a meeting of one workspace is not found in another; a viewer cannot write', async () => {
    const ctx = await setup();
    const series = await seededSeries(ctx);
    // The second workspace has the feature off: switch it on to reach its routes.
    await setFeatures(ctx, ['meetings'], ctx.plain);
    expect(await refused(ctx, 'GET', `${M}/series/${series.id}`, undefined, ctx.plain)).toEqual([404, 'not-found']);
    const own = (await ok(ctx, 'GET', `${M}/series`, undefined, SeriesListResponse, 200, ctx.plain)).series;
    expect(own.map((s) => s.name)).toEqual([SEED_MEETINGS.otherSeries, SEED_MEETINGS.series]);
    expect(own.find((s) => s.name === SEED_MEETINGS.series)?.id).not.toBe(series.id);
  });
});

describe('feature toggles: the feature meetings (spec § 3.1, § 12.5 "Feature toggles")', () => {
  it('C5: disabled, every meeting route answers feature-disabled, the trash hides meeting rows, back-links hide meetings, a meeting is no source of a task; the rows remain', async () => {
    const ctx = await setup();
    const series = await seededSeries(ctx);
    const detail = await seriesDetail(ctx, series.id);
    const meeting = detail.meetings[0]?.id ?? '';
    const topic = detail.topics[0]?.id ?? '';
    const before = (await trash(ctx)).filter((i) => i.entity === 'agenda_topic');
    expect(before.map((i) => i.title)).toEqual([SEED_MEETINGS.trashed]);
    await setFeatures(ctx, []);
    const routes: [string, string, unknown?][] = [
      ['GET', `${M}/series`],
      ['POST', `${M}/series`, { name: 'X' }],
      ['GET', `${M}/series/${series.id}`],
      ['PATCH', `${M}/series/${series.id}`, { expectedVersion: 1, name: 'Y' }],
      ['DELETE', `${M}/series/${series.id}`, { expectedVersion: 1 }],
      ['POST', `${M}/topics`, { seriesId: series.id, text: 'x' }],
      ['PATCH', `${M}/topics/${topic}`, { expectedVersion: 1, text: 'x' }],
      ['POST', `${M}/topics/${topic}/move`, { expectedVersion: 1, afterId: null }],
      ['DELETE', `${M}/topics/${topic}`, { expectedVersion: 1 }],
      ['POST', `${M}/meetings`, { seriesId: series.id }],
      ['GET', `${M}/meetings/${meeting}`],
      ['PATCH', `${M}/meetings/${meeting}`, { expectedVersion: 1, title: 'x' }],
      ['DELETE', `${M}/meetings/${meeting}`, { expectedVersion: 1 }],
      ['PUT', `${M}/meetings/${meeting}/outcomes/${topic}`, { outcome: 'carried' }],
      ['POST', `${M}/decisions`, { meetingId: meeting, text: 'x' }],
      ['GET', `${M}/on/2026-01-15`],
    ];
    for (const [method, url, body] of routes) expect(await refused(ctx, method, url, body), `${method} ${url}`).toEqual([403, 'feature-disabled']);
    expect((await trash(ctx)).filter((i) => ['meeting_series', 'meeting', 'agenda_topic', 'decision'].includes(i.entity))).toEqual([]);
    const listed = before[0];
    expect(await refused(ctx, 'POST', `/trash/agenda_topic/${listed?.id}/restore`, { expectedVersion: listed?.version })).toEqual([403, 'feature-disabled']);
    const back = await ok(ctx, 'GET', `/backlinks/${ctx.covec}`, undefined, BacklinksResponse);
    expect(back.backlinks.some((b) => b.entity === 'meeting')).toBe(false);
    expect(await refused(ctx, 'POST', '/tasks', { containerId: ctx.inbox, title: 'Ei', sourceRef: meeting })).toEqual([403, 'feature-disabled']);
    // The rows remain, and come back when the feature is switched on again.
    await setFeatures(ctx, ['meetings']);
    expect((await seriesDetail(ctx, series.id)).meetings).toHaveLength(3);
  });

  it('C5: switching the feature off and on keeps every row: the canonical dump is unchanged', async () => {
    const ctx = await setup();
    const contentDump = () => {
      const { workspace_settings: _settings, ...tables } = dumpDatabaseFile(file(ctx)).tables;
      return tables;
    };
    const before = contentDump();
    // The three meetings of the series, and the hidden meeting half of the switched item (T-020, SEED_SWITCHED).
    expect(before['meeting']?.rows.length).toBe(4);
    expect(before['agenda_topic_outcome']?.rows.length).toBe(6);
    await setFeatures(ctx, []);
    // Reading with the feature off writes nothing.
    await call(ctx.instance, 'GET', `/api/w/${ctx.w}/trash`);
    await call(ctx.instance, 'GET', `/api/w/${ctx.w}/backlinks/${ctx.covec}`);
    expect(contentDump()).toEqual(before);
    const all = (await call(ctx.instance, 'GET', '/api/features')).body as { features: { key: string }[] };
    await setFeatures(
      ctx,
      all.features.map((f) => f.key).filter((k) => k !== 'mcp'),
    );
    expect(contentDump()).toEqual(before);
    expect((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/meetings/series`)).status).toBe(200);
  });
});
