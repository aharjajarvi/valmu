// The client rules of sites (task T-013; spec UC32): grouping a list by site with open counts, the
// site filter, the choices of a site field, the refusal of a code of digits only (T-012 O10), and
// the `+` picker of the capture line (T-012 O7).
import type { CaptureData, Site, Task } from '@valmu/schema';
import { describe, expect, it } from 'vitest';
import { captureDataFrom, pickerTokenAt, resolveLine, suggestionsFor, takeSuggestion } from '../../src/capture/model.ts';
import { filterBySite, groupBySite, isDigitsOnlyCode, pickableSites, siteChoices, sitesOfTasks } from '../../src/sites/logic.ts';

let n = 0;
function task(values: Partial<Task> & { title: string }): Task {
  n++;
  return {
    id: `01KF0E44M0T00000000000${String(n).padStart(4, '0')}`,
    containerId: '01KF0E44M0C0000000000000A1',
    parentTaskId: null,
    rank: String.fromCharCode(96 + n),
    bodyMd: null,
    status: 'todo',
    priority: null,
    dueDate: null,
    startDate: null,
    doneAt: null,
    sourceRef: null,
    ownerPersonId: null,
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

function site(id: string, name: string, archived = false, captureCode: string | null = null): Site {
  return { id, name, captureCode, rank: id, archivedAt: archived ? '2026-01-15T09:00:00.000Z' : null, usage: { tasks: 0, openTasks: 0, projects: 0, locations: 0 }, version: 1 };
}

const SITES = [site('a', 'Pohjala', false, 'pj'), site('b', 'Kivilahti', false, 'kl'), site('c', 'Kivikoski'), site('d', 'Vanha tehdas', true, 'vt')];

describe('grouped by site with open counts (spec UC32)', () => {
  const tasks = [
    task({ title: 'Ei kohdetta' }),
    task({ title: 'Kivilahti 1', siteId: 'b' }),
    task({ title: 'Pohjala auki', siteId: 'a' }),
    task({ title: 'Pohjala valmis', siteId: 'a', status: 'done' }),
    task({ title: 'Arkistoitu', siteId: 'd', status: 'waiting' }),
    task({ title: 'Tuntematon', siteId: 'x' }),
  ];

  it('one group per site in manual order, then unknown sites, then "no site"; every task in exactly one group', () => {
    const groups = groupBySite(tasks, SITES);
    expect(groups.map((g) => [g.siteId, g.name, g.open, g.tasks.map((t) => t.title)])).toEqual([
      ['a', 'Pohjala', 1, ['Pohjala auki', 'Pohjala valmis']],
      ['b', 'Kivilahti', 1, ['Kivilahti 1']],
      ['d', 'Vanha tehdas', 1, ['Arkistoitu']],
      ['x', null, 1, ['Tuntematon']],
      [null, null, 1, ['Ei kohdetta']],
    ]);
    expect(groups.find((g) => g.siteId === 'd')?.archived).toBe(true);
    expect(groups.flatMap((g) => g.tasks).length).toBe(tasks.length);
  });

  it('the filter: all, one site, no site; the chips offer the sites the tasks have, without archived ones', () => {
    expect(filterBySite(tasks, { kind: 'all' }).length).toBe(tasks.length);
    expect(filterBySite(tasks, { kind: 'site', siteId: 'a' }).map((t) => t.title)).toEqual(['Pohjala auki', 'Pohjala valmis']);
    expect(filterBySite(tasks, { kind: 'none' }).map((t) => t.title)).toEqual(['Ei kohdetta']);
    expect(sitesOfTasks(tasks, SITES).map((s) => s.id)).toEqual(['a', 'b']);
  });

  it('a site field offers the sites that are not archived, and the own archived one', () => {
    expect(pickableSites(SITES).map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(siteChoices(SITES, null).map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(siteChoices(SITES, 'd').map((s) => s.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('T-012 O10: a capture code of digits only', () => {
  it.each([
    ['123', true],
    [' 2025 ', true],
    ['h2', false],
    ['ä1', false],
    ['', false],
    ['pj', false],
  ])('%j → %s', (code, refused) => {
    expect(isDigitsOnlyCode(code)).toBe(refused);
  });
});

describe('T-012 O7: the + picker of the capture line', () => {
  const tree = {
    inbox: { id: 'INBOX', kind: 'inbox', name: null, folderId: null, rank: null, captureCode: null, status: null, statusLine: null, reviewDate: null, siteId: null, version: 1, createdAt: '', updatedAt: '', deletedAt: null },
    folders: [],
    items: [
      { id: 'P-ENERGY', kind: 'project', name: 'Energiamittaus', folderId: null, rank: 'a', captureCode: 'em', status: 'active', statusLine: null, reviewDate: null, siteId: 'a', version: 1, createdAt: '', updatedAt: '', deletedAt: null },
      { id: 'A-IT', kind: 'area', name: 'Tehdas IT', folderId: null, rank: 'b', captureCode: null, status: null, statusLine: null, reviewDate: null, siteId: 'b', version: 1, createdAt: '', updatedAt: '', deletedAt: null },
    ],
    pins: [],
  } as const;
  const data: CaptureData = captureDataFrom(tree as never, { people: [], organizations: [], mePersonId: null } as never, SITES);

  it('the capture data has the sites that are not archived, and the default site of projects only', () => {
    expect(data.sites?.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(data.containers.map((c) => [c.id, c.siteId])).toEqual([
      ['P-ENERGY', 'a'],
      ['A-IT', null],
    ]);
  });

  it('+ opens a picker of the sites; an exact code lists its site alone; a prefix lists every match', () => {
    const token = pickerTokenAt('Mittaa +ki', 10);
    expect(token).toEqual({ kind: 'site', value: 'ki', start: 7, end: 10 });
    expect(suggestionsFor({ kind: 'site', value: '', start: 0, end: 1 }, data).map((t) => t.id)).toEqual(['a', 'b', 'c']);
    expect(suggestionsFor({ kind: 'site', value: 'kl', start: 0, end: 3 }, data)).toEqual([{ kind: 'site', id: 'b' }]);
    expect(token ? suggestionsFor(token, data).map((t) => t.id) : []).toEqual(['b', 'c']);
    // Without sites (the feature off) the picker has nothing to list, so it stays closed.
    expect(suggestionsFor({ kind: 'site', value: '', start: 0, end: 1 }, { ...data, sites: [] })).toEqual([]);
    // A phone number is no token.
    expect(pickerTokenAt('Soita +358401234567', 19)).toBeNull();
  });

  it('taking a site writes its code (or the first word of its name) and records the choice; the line then resolves to it', () => {
    const token = pickerTokenAt('Mittaa +ki', 10);
    if (!token) throw new Error('token');
    const coded = takeSuggestion('Mittaa +ki', token, { kind: 'site', id: 'b' }, data, {});
    expect(coded).toMatchObject({ text: 'Mittaa +kl ', choices: { site: 'b' } });
    const named = takeSuggestion('Mittaa +ki', token, { kind: 'site', id: 'c' }, data, {});
    expect(named).toMatchObject({ text: 'Mittaa +kivikoski ', choices: { site: 'c' } });
    const workspace = { id: 'W', capturePrefix: null, timeZone: 'Europe/Helsinki', features: ['sites'] };
    expect(resolveLine(named?.text ?? '', workspace, data, new Date('2026-01-15T09:00:00Z'), named?.choices ?? {}, null).fields).toMatchObject({ title: 'Mittaa', siteId: 'c' });
    // In a workspace without the feature the same line is text.
    expect(resolveLine('Mittaa +kl', { ...workspace, features: [] }, data, new Date('2026-01-15T09:00:00Z'), {}, null).fields).toMatchObject({ title: 'Mittaa +kl', siteId: null });
  });
});
