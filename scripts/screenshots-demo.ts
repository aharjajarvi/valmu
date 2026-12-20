// The demo workspace of the README screenshots (T-057): a made-up small engineering consultancy, in
// English. Every name here is invented; none is taken from the test seed (`SEED_*` of
// packages/testkit) or from a real person, company or product. `createDemoWorkspace` creates it
// through the app's HTTP API on an empty instance; scripts/screenshots.ts calls it.
//
// The server clock is moved forward one minute before each write (`POST /api/test/clock`), so that
// creation times, and the IDs made from them, are in the order of this file. With one fixed time the
// IDs of one millisecond are not ordered (packages/schema/src/core/ulid.ts), and lists that sort by
// creation would change from run to run.
import { defaultColumns } from '@valmu/schema';
import type { IsolatedInstance } from '@valmu/testkit';

/** The server and the browser clock while the screenshots are taken: Wednesday 11 March 2026, 09:30 in Helsinki. */
export const DEMO_NOW = '2026-03-11T07:30:00.000Z';
/** The first write; each later write is one minute after the previous one. */
const FIRST_WRITE = '2026-03-02T07:00:00.000Z';
/** The workspace time zone (the default of a new workspace) and the browser's. */
export const DEMO_TIME_ZONE = 'Europe/Helsinki';

export const DEMO_WORKSPACE = 'Fernhollow Engineering';
/**
 * The optional features of the demo workspace (spec § 3.1). Sites, custom fields and recurring tasks are
 * off: with no data of their own they would show only empty sections on the screens photographed.
 */
const DEMO_FEATURES = ['meetings', 'task-dependencies'];
/** The person of the local user. A new workspace names it after the operating-system account; the demo renames it. */
export const DEMO_ME = 'Alex Morgan';

export const DEMO_FOLDERS = { clients: 'Clients', internal: 'Internal' } as const;

export const DEMO_ORGANIZATIONS = {
  utility: 'Brackwater Utility',
  foods: 'Quillmere Foods',
  pumps: 'Tessaline Pumps',
  electrical: 'Morrow & Pike Electrical',
} as const;

export const DEMO_PEOPLE = {
  colleague: 'Ruth Calloway',
  utility: 'Dana Whitlock',
  foods: 'Samir Okafor',
  pumps: 'Lena Holm',
  electrical: 'Chris Ferreira',
} as const;

export const DEMO_PROJECTS = {
  pump: 'Pump station upgrade',
  coldStore: 'Cold store energy audit',
  panels: 'Control panel standard',
} as const;
export const DEMO_AREA = 'Quality and safety';

export const DEMO_TAGS = { procurement: 'procurement', documentation: 'documentation', safety: 'safety', quickWin: 'quick win' } as const;

/** The task opened in the task editor screenshot. */
export const DEMO_EDITOR_TASK = 'Review pump curves from supplier';
export const DEMO_NOTE = 'Pump selection notes';
export const DEMO_SERIES = 'Weekly project review';
export const DEMO_VIEW = 'Client work this week';

/** Every text the demo writes, for the check against the names of the test seed. */
export function demoTexts(): string[] {
  const texts: string[] = [DEMO_WORKSPACE, DEMO_ME, DEMO_AREA, DEMO_NOTE, DEMO_SERIES, DEMO_VIEW, NOTE_BODY, MEETING_BODY, DECISION];
  for (const group of [DEMO_FOLDERS, DEMO_ORGANIZATIONS, DEMO_PEOPLE, DEMO_PROJECTS, DEMO_TAGS]) texts.push(...Object.values(group));
  for (const t of TASKS) texts.push(t.title, ...(t.subtasks ?? []));
  for (const p of PEOPLE_DETAILS) texts.push(p.role, p.email);
  texts.push(...TOPICS.map((t) => t.text), SERIES_CADENCE);
  return texts;
}

type ProjectKey = keyof typeof DEMO_PROJECTS | 'area' | 'inbox';
type TagKey = keyof typeof DEMO_TAGS;
type PersonKey = keyof typeof DEMO_PEOPLE | 'me';
type OrgKey = keyof typeof DEMO_ORGANIZATIONS;

interface DemoTask {
  in: ProjectKey;
  title: string;
  status?: 'todo' | 'doing' | 'waiting' | 'done';
  priority?: 1 | 2 | 3;
  due?: string;
  owner?: PersonKey;
  waitingOn?: { person: PersonKey } | { organization: OrgKey };
  tags?: TagKey[];
  subtasks?: string[];
  body?: string;
}

/** The tasks, in creation (and manual) order. Due dates fall around the shown week, 9 to 15 March 2026. */
const TASKS: DemoTask[] = [
  { in: 'pump', title: DEMO_EDITOR_TASK, status: 'doing', priority: 1, due: '2026-03-11', tags: ['procurement'], body: 'Compare the curves of both offers at the duty point of 42 l/s and 18 m.\n\n- [x] Option A curves received\n- [ ] Option B curves received\n- [ ] Note the efficiency at the duty point' },
  { in: 'pump', title: 'Order replacement check valves', priority: 2, due: '2026-03-13', waitingOn: { organization: 'pumps' }, tags: ['procurement'] },
  { in: 'pump', title: 'Update P&ID drawings', priority: 2, due: '2026-03-12', tags: ['documentation'], subtasks: ['Inlet section', 'Outlet section', 'Standby pump'] },
  { in: 'pump', title: 'Confirm crane access with the contractor', due: '2026-03-10', waitingOn: { person: 'electrical' } },
  { in: 'pump', title: 'Prepare the commissioning plan', priority: 2, due: '2026-03-16' },
  { in: 'pump', title: 'Write the method statement for the valve swap', priority: 3, due: '2026-03-18', tags: ['safety'] },
  { in: 'pump', title: 'Survey the dry well', status: 'done' },
  { in: 'coldStore', title: 'Analyse compressor run hours', status: 'doing', priority: 1, due: '2026-03-12' },
  { in: 'coldStore', title: 'Draft the savings report', priority: 2, due: '2026-03-13', tags: ['documentation'], owner: 'colleague' },
  { in: 'coldStore', title: 'Book a walk-through with Samir', priority: 2, due: '2026-03-10' },
  { in: 'coldStore', title: 'Check the door seals', priority: 3, due: '2026-03-15', tags: ['quickWin'] },
  { in: 'coldStore', title: 'Collect metering data for February', status: 'done' },
  { in: 'panels', title: 'Collect panel layouts from past projects', due: '2026-03-24' },
  { in: 'panels', title: 'Propose a label colour scheme', priority: 3 },
  { in: 'area', title: 'Monthly toolbox talk', priority: 2, due: '2026-03-12', tags: ['safety'] },
  { in: 'area', title: 'Renew first aid certificates', due: '2026-03-20', tags: ['safety'], owner: 'colleague' },
  { in: 'inbox', title: 'Call back about the chiller quote' },
  { in: 'inbox', title: 'Expense receipts for March', due: '2026-03-14' },
];

const PEOPLE_DETAILS: { key: keyof typeof DEMO_PEOPLE; org: OrgKey | null; role: string; email: string }[] = [
  { key: 'colleague', org: null, role: 'Senior engineer', email: 'ruth@fernhollow.example' },
  { key: 'utility', org: 'utility', role: 'Operations manager', email: 'dana@brackwater.example' },
  { key: 'foods', org: 'foods', role: 'Plant engineer', email: 'samir@quillmere.example' },
  { key: 'pumps', org: 'pumps', role: 'Sales engineer', email: 'lena@tessaline.example' },
  { key: 'electrical', org: 'electrical', role: 'Site supervisor', email: 'chris@morrowpike.example' },
];

const SERIES_CADENCE = 'Every Wednesday';

/** The backlog of the series, in order; `first` is the outcome in the meeting of 4 March. */
const TOPICS: { text: string; about: ProjectKey | null; first: 'discussed' | 'carried' | null }[] = [
  { text: 'Holiday cover in April', about: null, first: 'discussed' },
  { text: 'Valve lead time', about: 'pump', first: 'carried' },
  { text: 'Outline of the savings report', about: 'coldStore', first: null },
  { text: 'First draft of the panel standard', about: 'panels', first: null },
];

const DECISION = 'Use split-case pumps (option B) at the pump station';

// The bodies name the IDs of what they link to; `{id:…}` is replaced when the IDs are known.
const NOTE_BODY = `## Duty point

The station needs two duty pumps and one standby. Design flow is 42 l/s at 18 m head.

| Option | Efficiency | Lead time |
| --- | --- | --- |
| A, end suction | 78 % | 6 weeks |
| B, split case | 83 % | 10 weeks |

## Follow-up

- [[person:{id:utility}|${DEMO_PEOPLE.utility}]] prefers option B for the lower running cost.
- The curves are checked in [[task:{id:editorTask}|${DEMO_EDITOR_TASK}]].
- The motor sizes are the same as in [[project:{id:coldStore}|${DEMO_PROJECTS.coldStore}]].
- Supplier contact: [[organization:{id:pumps}|${DEMO_ORGANIZATIONS.pumps}]].
`;

const MEETING_BODY = `## Notes

- The valve lead time is now four weeks; the valve swap moves to week 14.
- The savings report goes to the client on Friday.

## Action items

- [ ] Ask ${DEMO_ORGANIZATIONS.pumps} for a firm delivery date
- [ ] Send the report outline to ${DEMO_PEOPLE.foods}
- [x] Share the crane plan with ${DEMO_ORGANIZATIONS.electrical}
`;

/** What the screenshot script needs to open each screen. */
export interface DemoWorkspace {
  workspaceId: string;
  projectId: string;
  noteId: string;
  meetingId: string;
  viewId: string;
}

type Json = Record<string, unknown>;

/** Creates the demo workspace on an empty instance started with `VALMU_TEST_ROUTES=1` and a fixed clock. */
export async function createDemoWorkspace(instance: IsolatedInstance): Promise<DemoWorkspace> {
  let clock = Date.parse(FIRST_WRITE);
  const setClock = async (iso: string): Promise<void> => {
    const res = await instance.api('/api/test/clock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ now: iso }) });
    if (!res.ok) throw new Error(`POST /api/test/clock: ${res.status} ${await res.text()}`);
  };
  const call = async (method: string, urlPath: string, body?: Json): Promise<Json> => {
    if (method !== 'GET') {
      await setClock(new Date(clock).toISOString());
      clock += 60_000;
    }
    const res = await instance.api(urlPath, {
      method,
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${urlPath}: ${res.status} ${text}`);
    return text === '' ? {} : (JSON.parse(text) as Json);
  };
  const field = (body: Json, key: string): Json => {
    const value = body[key];
    if (typeof value !== 'object' || value === null) throw new Error(`the answer has no "${key}": ${JSON.stringify(body).slice(0, 300)}`);
    return value as Json;
  };
  const id = (body: Json, key: string): string => String(field(body, key)['id']);
  const version = (body: Json, key: string): number => Number(field(body, key)['version']);

  const workspace = field(await call('POST', '/api/workspaces', { name: DEMO_WORKSPACE, features: DEMO_FEATURES }), 'workspace');
  const workspaceId = String(workspace['id']);
  const w = `/api/w/${workspaceId}`;
  await call('PATCH', '/api/me/settings', { language: 'en', theme: 'light' });

  // People and organizations; the person of the local user gets the demo name.
  const people = await call('GET', `${w}/people`);
  const meId = people['mePersonId'];
  if (typeof meId !== 'string') throw new Error('the new workspace has no person of the local user');
  const me = (people['people'] as Json[]).find((p) => p['id'] === meId);
  if (!me) throw new Error('the person of the local user is not listed');
  await call('PATCH', `${w}/people/${meId}`, { expectedVersion: me['version'], name: DEMO_ME, role: 'Project engineer' });
  const orgs = {} as Record<OrgKey, string>;
  for (const [key, name] of Object.entries(DEMO_ORGANIZATIONS) as [OrgKey, string][]) {
    const kind = key === 'pumps' ? 'supplier' : key === 'electrical' ? 'contractor' : null;
    orgs[key] = id(await call('POST', `${w}/organizations`, { name, kind }), 'organization');
  }
  const person = { me: meId } as Record<PersonKey, string>;
  for (const p of PEOPLE_DETAILS) {
    person[p.key] = id(await call('POST', `${w}/people`, { name: DEMO_PEOPLE[p.key], organizationId: p.org ? orgs[p.org] : null, role: p.role, email: p.email }), 'person');
  }

  // Folders, projects, the area; the Inbox exists already.
  const tree = await call('GET', `${w}/tree`);
  const inboxId = String(field(tree, 'inbox')['id']);
  const clients = id(await call('POST', `${w}/folders`, { name: DEMO_FOLDERS.clients }), 'folder');
  const internal = id(await call('POST', `${w}/folders`, { name: DEMO_FOLDERS.internal }), 'folder');
  const containers = { inbox: inboxId } as Record<ProjectKey, string>;
  containers.pump = id(await call('POST', `${w}/items`, { kind: 'project', name: DEMO_PROJECTS.pump, folderId: clients, captureCode: 'pump' }), 'item');
  containers.coldStore = id(await call('POST', `${w}/items`, { kind: 'project', name: DEMO_PROJECTS.coldStore, folderId: clients, captureCode: 'cold' }), 'item');
  containers.panels = id(await call('POST', `${w}/items`, { kind: 'project', name: DEMO_PROJECTS.panels, folderId: internal, status: 'next' }), 'item');
  containers.area = id(await call('POST', `${w}/items`, { kind: 'area', name: DEMO_AREA, folderId: internal }), 'item');
  const pump = await call('GET', `${w}/items/${containers.pump}`);
  await call('PATCH', `${w}/items/${containers.pump}`, {
    expectedVersion: version(pump, 'item'),
    statusLine: 'Pump choice made; valves delayed by four weeks',
    reviewDate: '2026-03-18',
  });

  // Tags and tasks.
  const tags = {} as Record<TagKey, string>;
  const colours: Record<TagKey, string> = { procurement: '#3b6ea5', documentation: '#7a5ca8', safety: '#c0392b', quickWin: '#2e8b57' };
  for (const [key, name] of Object.entries(DEMO_TAGS) as [TagKey, string][]) tags[key] = id(await call('POST', `${w}/tags`, { name, colour: colours[key] }), 'tag');
  const taskIds = new Map<string, string>();
  for (const t of TASKS) {
    const waitingOn = t.waitingOn ? ('person' in t.waitingOn ? { personId: person[t.waitingOn.person] } : { organizationId: orgs[t.waitingOn.organization] }) : undefined;
    const created = field(
      await call('POST', `${w}/tasks`, {
        containerId: containers[t.in],
        title: t.title,
        ...(t.body ? { bodyMd: t.body } : {}),
        ...(t.status && t.status !== 'done' ? { status: t.status } : {}),
        ...(t.priority ? { priority: t.priority } : {}),
        ...(t.due ? { dueDate: t.due } : {}),
        ...(t.owner ? { ownerPersonId: person[t.owner] } : {}),
        ...(waitingOn ? { waitingOn } : {}),
      }),
      'task',
    );
    const taskId = String(created['id']);
    taskIds.set(t.title, taskId);
    for (const [i, s] of (t.subtasks ?? []).entries()) {
      const subtask = field(await call('POST', `${w}/tasks`, { parentTaskId: taskId, title: s }), 'task');
      // The first subtask is done: the row shows the progress of its parent.
      if (i === 0) await call('PATCH', `${w}/tasks/${String(subtask['id'])}`, { expectedVersion: Number(subtask['version']), status: 'done' });
    }
    for (const tag of t.tags ?? []) await call('POST', `${w}/tag-links`, { tagId: tags[tag], entity: 'task', entityId: taskId });
    if (t.status === 'done') await call('PATCH', `${w}/tasks/${taskId}`, { expectedVersion: Number(created['version']), status: 'done' });
  }
  // A note with links in the pump project.
  const ids: Record<string, string> = { utility: person.utility, editorTask: taskIds.get(DEMO_EDITOR_TASK) ?? '', coldStore: containers.coldStore, pumps: orgs.pumps };
  const noteBody = NOTE_BODY.replace(/\{id:(\w+)\}/g, (_, key: string) => {
    const value = ids[key];
    if (!value) throw new Error(`the note links to an unknown item: ${key}`);
    return value;
  });
  const noteId = id(await call('POST', `${w}/notes`, { containerId: containers.pump, type: 'note', title: DEMO_NOTE, bodyMd: noteBody }), 'note');

  // A meeting series with its backlog; the meeting of 4 March ticks two topics; today's meeting has notes and action items.
  const m = `${w}/meetings`;
  const seriesId = id(await call('POST', `${m}/series`, { name: DEMO_SERIES, cadence: SERIES_CADENCE, defaultAttendeeIds: [person.me, person.colleague] }), 'series');
  const topicIds: string[] = [];
  for (const t of TOPICS) topicIds.push(id(await call('POST', `${m}/topics`, { seriesId, text: t.text, containerId: t.about ? containers[t.about] : null }), 'topic'));
  const first = id(await call('POST', `${m}/meetings`, { seriesId, date: '2026-03-04' }), 'meeting');
  for (const [i, t] of TOPICS.entries()) if (t.first) await call('PUT', `${m}/meetings/${first}/outcomes/${topicIds[i]}`, { outcome: t.first });
  const meeting = field(await call('POST', `${m}/meetings`, { seriesId, date: '2026-03-11' }), 'meeting');
  const meetingId = String(meeting['id']);
  await call('PATCH', `${m}/meetings/${meetingId}`, { expectedVersion: Number(meeting['version']), bodyMd: MEETING_BODY, attendeeIds: [person.me, person.colleague, person.utility] });
  await call('PUT', `${m}/meetings/${meetingId}/outcomes/${topicIds[1]}`, { outcome: 'discussed' });
  await call('POST', `${m}/decisions`, { meetingId, text: DECISION, containerId: containers.pump });

  // A saved view: the open tasks of the client projects due this week, grouped by project, by due date.
  const viewId = id(
    await call('POST', `${w}/views`, {
      name: DEMO_VIEW,
      pinned: true,
      definition: {
        filters: { statuses: ['todo', 'doing', 'waiting'], containerIds: [containers.pump, containers.coldStore], due: 'this-week' },
        sort: [{ column: 'due', dir: 'asc' }],
        group: 'container',
        // The view shows title, status, priority, tags and due date. The columns "Project or area" and
        // "Owner" are hidden: the grid leaves their cells empty (T-057 Log), and the rows are grouped by project.
        columns: defaultColumns().map((c) => (['container', 'owner', 'site'].includes(c.id) ? { ...c, hidden: true } : c)),
        mode: 'grid',
      },
    }),
    'view',
  );

  await setClock(DEMO_NOW);
  return { workspaceId, projectId: containers.pump, noteId, meetingId, viewId };
}
