// Custom fields in the client's rules (task T-023; spec UC33): the link of a value (URL template with
// the value URL-encoded, or the value itself when it is a URL), the grid's custom field filter, the
// custom field columns of a view, and what a saved view may store.
import { type CalendarDate, customFieldColumn, customFieldHref, emptyDefinition, isHttpUrl, isUrlTemplate, type Task, ViewDefinition } from '@valmu/schema';
import { describe, expect, it } from 'vitest';
import { columnsOf, type GridContext, gridRows, passes, storedColumns } from '../../src/grid/logic.ts';

const TAVI = '01KF0E44M0F0000000000000A1';
const TUVO = '01KF0E44M0F0000000000000B1';
const GONE = '01KF0E44M0F0000000000000C1';

function task(id: string, title: string): Task {
  return {
    id,
    containerId: '01KF0E44M0C00000000000INBX',
    parentTaskId: null,
    rank: 'i',
    title,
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
  };
}

const A = task('01KF0E44M0T0000000000000A1', 'Asennus');
const B = task('01KF0E44M0T0000000000000B1', 'Soita');
const C = task('01KF0E44M0T0000000000000C1', 'Tilaa');
const VALUES: Record<string, string> = { [`${A.id}:${TAVI}`]: 'NK 4711/ä', [`${B.id}:${TAVI}`]: 'nk-1000', [`${B.id}:${TUVO}`]: 'TY-88' };

function ctx(on = true): GridContext {
  return {
    today: '2026-01-15' as CalendarDate,
    inboxId: '01KF0E44M0C00000000000INBX',
    mePersonId: null,
    sitesOn: false,
    tagsOf: () => [],
    containerName: () => '',
    personName: () => '',
    siteName: () => '',
    tagName: () => '',
    locale: 'fi',
    customFieldsOn: on,
    customValue: (taskId, fieldId) => VALUES[`${taskId}:${fieldId}`] ?? null,
  };
}

describe('the link of a custom field value (C2)', () => {
  it('a URL template gets the value URL-encoded in place of {value}, each time it appears', () => {
    expect(customFieldHref('https://tavi.example/kortti/{value}', 'NK 4711/ä')).toBe('https://tavi.example/kortti/NK%204711%2F%C3%A4');
    expect(customFieldHref('https://x.example/?q={value}&again={value}', 'a&b=c#d')).toBe('https://x.example/?q=a%26b%3Dc%23d&again=a%26b%3Dc%23d');
  });

  it('a value that is itself an http(s) URL is its own link; any other value, or another scheme, is no link', () => {
    expect(customFieldHref(null, 'https://tuvo.example/tiketti/88')).toBe('https://tuvo.example/tiketti/88');
    expect(customFieldHref(null, 'TY-88')).toBeNull();
    expect(customFieldHref(null, 'javascript:alert(1)')).toBeNull();
    expect(customFieldHref(null, 'https://')).toBeNull();
    expect(customFieldHref(null, 'https://a.example/x y')).toBeNull();
    expect(isHttpUrl('HTTP://A.EXAMPLE/')).toBe(true);
  });

  it('a template must be http(s) with {value}; a bad stored template is never used as a link', () => {
    expect(isUrlTemplate('https://a.example/{value}')).toBe(true);
    expect(isUrlTemplate('https://a.example/')).toBe(false);
    expect(isUrlTemplate('javascript:{value}')).toBe(false);
    expect(isUrlTemplate('https://a.example/ {value}')).toBe(false);
    expect(customFieldHref('javascript:{value}', 'x')).toBeNull();
  });
});

describe('the grid: custom fields as filters and columns (C5)', () => {
  it('a filter keeps the tasks whose value contains its text, ignoring case; several filters must all hold; ignored while the feature is off', () => {
    const tasks = [A, B, C];
    const titles = (filters: ViewDefinition['filters'], on = true) => gridRows(tasks, { ...emptyDefinition(), filters }, ctx(on)).flatMap((r) => (r.kind === 'task' ? [r.task.title] : []));
    expect(titles({ customFields: [{ fieldId: TAVI, text: 'NK' }] })).toEqual(['Asennus', 'Soita']);
    expect(titles({ customFields: [{ fieldId: TAVI, text: '4711/Ä' }] })).toEqual(['Asennus']);
    expect(titles({ customFields: [{ fieldId: TAVI, text: 'nk' }, { fieldId: TUVO, text: 'ty' }] })).toEqual(['Soita']);
    expect(titles({ customFields: [{ fieldId: TUVO, text: 'zz' }] })).toEqual([]);
    expect(titles({ customFields: [{ fieldId: TUVO, text: 'zz' }] }, false)).toEqual(['Asennus', 'Soita', 'Tilaa']);
    expect(passes(C, { customFields: [{ fieldId: TAVI, text: 'n' }] }, ctx())).toBe(false);
  });

  it('a field is a hidden column after the built-in ones until the view shows it; a column of a field that is not offered now is left out but kept in the view', () => {
    const base = emptyDefinition();
    const cols = columnsOf(base, false, [TAVI, TUVO]);
    expect(cols.slice(-2)).toEqual([
      { id: customFieldColumn(TAVI), width: undefined, hidden: true },
      { id: customFieldColumn(TUVO), width: undefined, hidden: true },
    ]);
    const shown: ViewDefinition = { ...base, columns: [{ id: 'title' }, { id: customFieldColumn(TAVI), width: 140 }, { id: customFieldColumn(GONE) }] };
    const now = columnsOf(shown, false, [TAVI]);
    expect(now.map((c) => [c.id, c.hidden])).toContainEqual([customFieldColumn(TAVI), false]);
    expect(now.map((c) => c.id)).not.toContain(customFieldColumn(GONE));
    expect(now[1]).toEqual({ id: customFieldColumn(TAVI), width: 140, hidden: false });
    // Storing the grid's columns keeps the column of the field that is not offered now.
    const stored = storedColumns(now, shown.columns, false);
    expect(stored.map((c) => c.id)).toContain(customFieldColumn(GONE));
    expect(ViewDefinition.safeParse({ ...shown, columns: stored }).success).toBe(true);
  });

  it('a saved view stores cf:<field ID> columns and custom field filters, and refuses others', () => {
    const base = emptyDefinition();
    expect(ViewDefinition.safeParse({ ...base, columns: [{ id: customFieldColumn(TAVI) }], filters: { customFields: [{ fieldId: TAVI, text: ' NK ' }] } }).success).toBe(true);
    expect(ViewDefinition.safeParse({ ...base, columns: [{ id: 'cf:ei-id' }] }).success).toBe(false);
    expect(ViewDefinition.safeParse({ ...base, columns: [{ id: 'tavi' }] }).success).toBe(false);
    expect(ViewDefinition.safeParse({ ...base, filters: { customFields: [{ fieldId: TAVI, text: '' }] } }).success).toBe(false);
    expect(ViewDefinition.safeParse({ ...base, filters: { customFields: [{ fieldId: TAVI, text: 'a' }, { fieldId: TAVI, text: 'b' }] } }).success).toBe(false);
  });
});
