// The rules of the Tasks screen's grid (task T-019; spec § 6 "Tasks": sort, filter, group; UC24 "group
// by tag"; UC25 tree and flat display; UC26 a view gives the same rows again), the client's tag
// matching, and the `%` picker of the capture line (spec § 6 "Typing `#` or `%` lists matching
// projects or tags").
import { type CaptureData, type CalendarDate, emptyDefinition, type Tag, type Task, type ViewDefinition } from '@valmu/schema';
import { describe, expect, it } from 'vitest';
import { pickerTokenAt, resolveLine, suggestionsFor, takeSuggestion } from '../../src/capture/model.ts';
import { columnsOf, dueMatches, type GridContext, gridRows, isoWeekRange, passes, sameDefinition, storedColumns } from '../../src/grid/logic.ts';
import { hasTagNamed, matchTags } from '../../src/tags/data.ts';

const INBOX = '01KF0E44M0C00000000000INBX';
const COVEC = '01KF0E44M0C0000000000COVEC';
const ENERGY = '01KF0E44M0C000000000ENERGY';
const ME = '01KF0E44M0P0000000000000ME';
const MATTI = '01KF0E44M0P000000000MATTI0';
const POHJALA = '01KF0E44M0S00000000POHJALA';
const KIIRE = '01KF0E44M0G0000000000KIIRE';
const TURVA = '01KF0E44M0G0000000000TURVA';
const TODAY = '2026-01-15' as CalendarDate;

let n = 0;
function task(values: Partial<Task> & { title: string }): Task {
  n++;
  return {
    id: `01KF0E44M0T00000000000${String(n).padStart(4, '0')}`,
    containerId: INBOX,
    parentTaskId: null,
    rank: String.fromCharCode(96 + (n % 26) + 1),
    bodyMd: null,
    status: 'todo',
    priority: null,
    dueDate: null,
    startDate: null,
    doneAt: null,
    sourceRef: null,
    ownerPersonId: ME,
    waitingPersonId: null,
    waitingOrganizationId: null,
    waitingSince: null,
    siteId: null,
    needsPresence: false,
    recurringTemplateId: null,
    occurrenceDate: null,
    version: 1,
    createdAt: '2026-01-15T09:00:00.000Z',
    updatedAt: '2026-01-15T09:00:00.000Z',
    deletedAt: null,
    ...values,
  };
}

const call = task({ title: 'Soita', priority: 1, dueDate: '2026-01-16' });
const order = task({ title: 'Tilaa', status: 'doing' });
const trial = task({ title: 'Koeajo', containerId: COVEC, priority: 1, dueDate: '2026-02-27' });
const sub = task({ title: 'Anturit', containerId: COVEC, parentTaskId: trial.id, priority: 2 });
const install = task({ title: 'Asennus', containerId: COVEC, siteId: POHJALA, dueDate: '2026-01-14' });
const meter = task({ title: 'Mittari', containerId: ENERGY, siteId: POHJALA, ownerPersonId: null });
const backups = task({ title: 'Varmuuskopiot', containerId: ENERGY, ownerPersonId: MATTI, priority: 3, status: 'done', doneAt: '2026-01-15T09:00:00.000Z' });
const TASKS = [call, order, trial, sub, install, meter, backups];
const TAGS: Record<string, string[]> = { [call.id]: [KIIRE], [install.id]: [KIIRE, TURVA] };
const NAMES: Record<string, string> = { [COVEC]: 'Covec-linja', [ENERGY]: 'Energiamittaus', [ME]: 'Åsa Öhman', [MATTI]: 'Matti', [POHJALA]: 'Pohjala', [KIIRE]: 'kiire', [TURVA]: 'turvallisuus' };

function ctx(over: Partial<GridContext> = {}): GridContext {
  return {
    today: TODAY,
    inboxId: INBOX,
    mePersonId: ME,
    sitesOn: true,
    tagsOf: (id) => TAGS[id] ?? [],
    containerName: (id) => NAMES[id] ?? '',
    personName: (id) => NAMES[id] ?? '',
    siteName: (id) => NAMES[id] ?? '',
    tagName: (id) => NAMES[id] ?? '',
    locale: 'fi',
    ...over,
  };
}

const view = (over: Partial<ViewDefinition> = {}): ViewDefinition => ({ ...emptyDefinition(), ...over });
const titles = (def: ViewDefinition, c = ctx()) =>
  gridRows(TASKS, def, c).map((r) => (r.kind === 'group' ? `[${String(r.group.value)} ${r.count}]` : `${r.depth ? '  ' : ''}${r.parentTitle ? `${r.parentTitle} › ` : ''}${r.task.title}`));

describe('filters (spec § 6 "Tasks", UC24 "filter by tag"): every given filter holds, a list matches any of its values', () => {
  it('title, status, priority (with "none"), project and Inbox, owner and "me", site (with "none"), tag, due', () => {
    expect(titles(view({ filters: { text: 'KOE' } }))).toEqual(['Koeajo']);
    expect(titles(view({ filters: { statuses: ['doing', 'done'] } }))).toEqual(['Tilaa', 'Varmuuskopiot']);
    expect(titles(view({ filters: { priorities: [null] } }))).toEqual(['Tilaa', 'Asennus', 'Mittari']);
    expect(titles(view({ filters: { containerIds: [ENERGY], inbox: true } }))).toEqual(['Soita', 'Tilaa', 'Mittari', 'Varmuuskopiot']);
    expect(titles(view({ filters: { ownerMe: true, containerIds: [ENERGY] } }))).toEqual([]);
    expect(titles(view({ filters: { ownerIds: [null, MATTI] } }))).toEqual(['Mittari', 'Varmuuskopiot']);
    expect(titles(view({ filters: { siteIds: [POHJALA] } }))).toEqual(['Asennus', 'Mittari']);
    expect(titles(view({ filters: { tagIds: [TURVA, '01KF0E44M0G00000000000GONE'] } }))).toEqual(['Asennus']);
    expect(titles(view({ filters: { due: 'overdue' } }))).toEqual(['Asennus']);
    expect(titles(view({ filters: { due: 'none', statuses: ['todo'] } }))).toEqual(['Koeajo › Anturit', 'Mittari']);
  });

  it('the site filter is ignored while the feature `sites` is off (spec § 3.1)', () => {
    expect(titles(view({ filters: { siteIds: [POHJALA] } }), ctx({ sitesOn: false }))).toHaveLength(TASKS.length);
  });

  it('"me" matches nothing when the user has no person', () => {
    expect(passes(call, { ownerMe: true }, ctx({ mePersonId: null }))).toBe(false);
  });

  it('due dates: overdue, today, this ISO week (Monday to Sunday), none and any', () => {
    expect(isoWeekRange(TODAY)).toEqual({ from: '2026-01-12', to: '2026-01-18' });
    expect(isoWeekRange('2026-01-18' as CalendarDate)).toEqual({ from: '2026-01-12', to: '2026-01-18' });
    expect(dueMatches('2026-01-12', 'this-week', TODAY)).toBe(true);
    expect(dueMatches('2026-01-19', 'this-week', TODAY)).toBe(false);
    expect(dueMatches('2026-01-11', 'this-week', TODAY)).toBe(false);
    expect(dueMatches('2026-01-14', 'overdue', TODAY)).toBe(true);
    expect(dueMatches(TODAY, 'overdue', TODAY)).toBe(false);
    expect(dueMatches(TODAY, 'today', TODAY)).toBe(true);
    expect(dueMatches(null, 'none', TODAY)).toBe(true);
    expect(dueMatches(null, 'any', TODAY)).toBe(false);
  });
});

describe('sort: the view’s keys, an empty value last in both directions, then the project and the manual order', () => {
  it('by due date, ascending and descending', () => {
    expect(titles(view({ sort: [{ column: 'due', dir: 'asc' }], filters: { statuses: ['todo'] } }))).toEqual(['Asennus', 'Soita', 'Koeajo', 'Koeajo › Anturit', 'Mittari']);
    expect(titles(view({ sort: [{ column: 'due', dir: 'desc' }], filters: { statuses: ['todo'] } }))).toEqual(['Koeajo', 'Soita', 'Asennus', 'Koeajo › Anturit', 'Mittari']);
  });

  it('by priority then title; without a sort, by project (the Inbox first) and the manual order', () => {
    expect(titles(view({ sort: [{ column: 'priority', dir: 'asc' }, { column: 'title', dir: 'asc' }] }))).toEqual([
      'Koeajo',
      'Soita',
      'Koeajo › Anturit',
      'Varmuuskopiot',
      'Asennus',
      'Mittari',
      'Tilaa',
    ]);
    expect(titles(view())).toEqual(['Soita', 'Tilaa', 'Koeajo', 'Koeajo › Anturit', 'Asennus', 'Mittari', 'Varmuuskopiot']);
  });

  it('a sort by site is left out while the feature is off', () => {
    const off = titles(view({ sort: [{ column: 'site', dir: 'asc' }] }), ctx({ sitesOn: false }));
    expect(off).toEqual(titles(view()));
  });
});

describe('modes (UC25, D-031: no kanban): grid rows carry the parent’s title; tree rows put a subtask under its parent', () => {
  it('tree mode: the subtask follows its parent; a subtask whose parent is filtered out stands alone and names its parent', () => {
    expect(titles(view({ mode: 'tree', sort: [{ column: 'priority', dir: 'desc' }] }))).toEqual([
      'Varmuuskopiot',
      'Soita',
      'Koeajo',
      '  Anturit',
      'Tilaa',
      'Asennus',
      'Mittari',
    ]);
    expect(titles(view({ mode: 'tree', filters: { priorities: [2] } }))).toEqual(['Koeajo › Anturit']);
  });
});

describe('groups (spec § 6 "group by project, owner, site"; UC24 "group by tag")', () => {
  it('by project: the Inbox first, then the names; each header counts its tasks', () => {
    expect(titles(view({ group: 'container' }))).toEqual([
      `[${INBOX} 2]`,
      'Soita',
      'Tilaa',
      `[${COVEC} 3]`,
      'Koeajo',
      'Koeajo › Anturit',
      'Asennus',
      `[${ENERGY} 2]`,
      'Mittari',
      'Varmuuskopiot',
    ]);
  });

  it('by owner and by site: "none" last; by site, a task of each of two projects in one group', () => {
    const owners = gridRows(TASKS, view({ group: 'owner' }), ctx()).filter((r) => r.kind === 'group');
    expect(owners.map((g) => (g.kind === 'group' ? g.group.value : ''))).toEqual([MATTI, ME, null]);
    expect(titles(view({ group: 'site' }))).toEqual([`[${POHJALA} 2]`, 'Asennus', 'Mittari', `[null 5]`, 'Soita', 'Tilaa', 'Koeajo', 'Koeajo › Anturit', 'Varmuuskopiot']);
  });

  it('by tag: a task with two tags is in both groups, under keys of its own; one without a tag is in "none"', () => {
    const rows = gridRows(TASKS, view({ group: 'tag', filters: { statuses: ['todo'] } }), ctx());
    expect(rows.filter((r) => r.kind === 'task' && r.task.id === install.id).length).toBe(2);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    expect(rows.filter((r) => r.kind === 'group').map((r) => (r.kind === 'group' ? r.group.value : ''))).toEqual([KIIRE, TURVA, null]);
  });

  it('by status and priority in their own order; grouping by site falls back to none while the feature is off', () => {
    expect(titles(view({ group: 'status' })).filter((x) => x.startsWith('['))).toEqual(['[todo 5]', '[doing 1]', '[done 1]']);
    expect(titles(view({ group: 'priority' })).filter((x) => x.startsWith('['))).toEqual(['[1 2]', '[2 1]', '[3 1]', '[null 3]']);
    expect(titles(view({ group: 'site' }), ctx({ sitesOn: false })).some((x) => x.startsWith('['))).toBe(false);
  });

  it('tree mode with groups: a subtask is in the group of its parent', () => {
    expect(titles(view({ group: 'priority', mode: 'tree' })).slice(0, 4)).toEqual(['[1 3]', 'Soita', 'Koeajo', '  Anturit']);
  });
});

describe('columns of a view (UC26 "visible columns and their widths")', () => {
  it('the listed columns in their order, the others after them hidden; the title is never hidden; the site column follows the feature', () => {
    const def = view({ columns: [{ id: 'due', width: 90 }, { id: 'title', hidden: true }, { id: 'site' }] });
    const on = columnsOf(def, true);
    expect(on.slice(0, 3)).toEqual([
      { id: 'due', width: 90, hidden: false },
      { id: 'title', width: undefined, hidden: false },
      { id: 'site', width: undefined, hidden: false },
    ]);
    expect(on.slice(3).every((c) => c.hidden)).toBe(true);
    expect(on).toHaveLength(12);
    expect(columnsOf(def, false).find((c) => c.id === 'site')?.hidden).toBe(true);
  });

  it('stored columns: widths rounded; the site column keeps its stored visibility while the feature is off', () => {
    const next = columnsOf(view({ columns: [{ id: 'title' }, { id: 'site' }] }), false).map((c) => (c.id === 'title' ? { ...c, width: 301.6 } : c));
    const stored = storedColumns(next, [{ id: 'title' }, { id: 'site' }], false);
    expect(stored[0]).toEqual({ id: 'title', width: 302 });
    expect(stored[1]).toEqual({ id: 'site' });
  });

  it('two definitions with the same setup are the same; an empty list is no filter', () => {
    expect(sameDefinition(view({ filters: { statuses: [] } }), view())).toBe(true);
    expect(sameDefinition(view({ group: 'tag' }), view())).toBe(false);
    expect(sameDefinition(view({ columns: [{ id: 'title', width: 200 }] }), view({ columns: [{ id: 'title' }] }))).toBe(false);
  });
});

describe('tags in the client (UC24)', () => {
  const tag = (id: string, name: string): Tag => ({ id, name, colour: '#b42318', uses: 0, version: 1 });
  const tags = [tag(KIIRE, 'kiire'), tag(TURVA, 'turvallisuus'), tag('01KF0E44M0G00000000000BUDJ', 'Odottaa budjettia Ä')];

  it('the picker lists names that start with the text first, then those that contain it; case does not matter', () => {
    expect(matchTags(tags, 'TU').map((t) => t.name)).toEqual(['turvallisuus']);
    expect(matchTags(tags, 'ä').map((t) => t.name)).toEqual(['Odottaa budjettia Ä']);
    expect(matchTags(tags, '').length).toBe(3);
    expect(hasTagNamed(tags, ' KIIRE ')).toBe(true);
    expect(hasTagNamed(tags, 'kiir')).toBe(false);
  });

  it('`%` opens the tag picker; Tab takes a tag by its first word and records the choice of an ambiguous prefix', () => {
    const data: CaptureData = {
      inboxId: INBOX,
      containers: [],
      people: [],
      organizations: [],
      tags: [
        { id: KIIRE, name: 'kiire' },
        { id: TURVA, name: 'kiireellinen turva' },
      ],
    };
    const token = pickerTokenAt('Korjaa %kii', 11);
    expect(token).toEqual({ kind: 'tag', value: 'kii', start: 7, end: 11 });
    if (!token) throw new Error('no token');
    expect(suggestionsFor(token, data)).toEqual([
      { kind: 'tag', id: KIIRE },
      { kind: 'tag', id: TURVA },
    ]);
    const taken = takeSuggestion('Korjaa %kii', token, { kind: 'tag', id: TURVA }, data, {});
    expect(taken?.text).toBe('Korjaa %kiireellinen ');
    const workspace = { id: 'W', capturePrefix: null, timeZone: 'Europe/Helsinki', features: [] };
    const resolved = resolveLine(taken?.text ?? '', workspace, data, new Date('2026-01-15T09:00:00Z'), taken?.choices ?? {}, null);
    expect(resolved.fields).toMatchObject({ title: 'Korjaa', tagIds: [TURVA] });
    // The whole name `kiire` is that tag, not ambiguous with `kiireellinen …`.
    expect(resolveLine('Tee %kiire', workspace, data, new Date('2026-01-15T09:00:00Z'), {}, null).fields.tagIds).toEqual([KIIRE]);
    expect(resolveLine('Tee %kiir', workspace, data, new Date('2026-01-15T09:00:00Z'), {}, null).problems).toEqual(['ambiguous']);
  });
});
