// The client helpers of the capture line, the paste dialog and the command palette (task T-012 C2,
// C3, C5): the picker, taking a suggestion, the target workspace of a capture prefix, the default
// project of the open page, and the palette's ranking.
import type { CaptureData } from '@valmu/schema';
import { describe, expect, it } from 'vitest';
import {
  chooseFor,
  containerOfPath,
  matchScore,
  type PaletteEntry,
  pastedLines,
  pickerTokenAt,
  rankEntries,
  resolveLine,
  suggestionsFor,
  switchQuery,
  takeSuggestion,
  targetOf,
} from '../../src/capture/model.ts';

const data: CaptureData = {
  inboxId: 'INBOX',
  containers: [
    { id: 'P-COVEC', kind: 'project', name: 'Covec-linja', captureCode: 'covec' },
    { id: 'P-PARTS', kind: 'project', name: 'Covec varaosat', captureCode: null },
    { id: 'A-IT', kind: 'area', name: 'Tehdas IT', captureCode: null },
  ],
  people: [
    { id: 'H-MATTI', name: 'Matti Meikäläinen' },
    { id: 'H-TESTI', name: 'Testi Käyttäjä' },
  ],
  organizations: [{ id: 'O-TESTI', name: 'Testi-Sähkö Ky' }],
};

describe('the picker token at the caret', () => {
  it.each([
    ['Korjaa #co', 10, { kind: 'project', value: 'co', start: 7, end: 10 }],
    ['Korjaa #', 8, { kind: 'project', value: '', start: 7, end: 8 }],
    ['Soita @ma huomenna', 9, { kind: 'owner', value: 'ma', start: 6, end: 9 }],
    ['Soita @ma huomenna', 8, { kind: 'owner', value: 'ma', start: 6, end: 9 }],
    ['Tarjous >tes', 12, { kind: 'waiting', value: 'tes', start: 8, end: 12 }],
    // T-019: `%` opens the tag picker (spec § 6 "Typing `#` or `%` lists matching projects or tags").
    ['Merkki %kiire', 13, { kind: 'tag', value: 'kiire', start: 7, end: 13 }],
  ])('%s at %i', (text, caret, token) => {
    expect(pickerTokenAt(text, caret)).toEqual(token);
  });

  it.each([
    ['Korjaa pumppu', 13],
    ['C#', 2],
    ['mail a@b.fi', 11],
    ['Korjaa #co x', 12],
    ['Lue https://x.fi/#a', 19],
  ])('none in %s at %i', (text, caret) => {
    expect(pickerTokenAt(text, caret)).toBeNull();
  });
});

describe('suggestions are exactly the candidates of the resolution (C2)', () => {
  it('an exact capture code lists only its project', () => {
    expect(suggestionsFor({ kind: 'project', value: 'covec', start: 0, end: 6 }, data)).toEqual([{ kind: 'project', id: 'P-COVEC' }]);
  });

  it('a name prefix lists every match; a bare sigil lists the first ones', () => {
    expect(suggestionsFor({ kind: 'project', value: 'co', start: 0, end: 3 }, data).map((t) => t.id)).toEqual(['P-COVEC', 'P-PARTS']);
    expect(suggestionsFor({ kind: 'project', value: '', start: 0, end: 1 }, data)).toHaveLength(3);
    expect(suggestionsFor({ kind: 'owner', value: 'testi', start: 0, end: 6 }, data)).toEqual([{ kind: 'person', id: 'H-TESTI' }]);
    expect(suggestionsFor({ kind: 'waiting', value: 'testi', start: 0, end: 6 }, data)).toEqual([
      { kind: 'person', id: 'H-TESTI' },
      { kind: 'organization', id: 'O-TESTI' },
    ]);
  });
});

describe('Tab takes a suggestion so that the chips show exactly it (C3)', () => {
  const now = new Date('2026-01-15T09:00:00.000Z');
  const workspace = { id: 'W', capturePrefix: null, timeZone: 'Europe/Helsinki', features: [] };
  const chipsOf = (text: string, choices: object) => resolveLine(text, workspace, data, now, choices, null);

  it('writes the capture code when the project has one', () => {
    const taken = takeSuggestion('Korjaa #co', { kind: 'project', value: 'co', start: 7, end: 10 }, { kind: 'project', id: 'P-COVEC' }, data, {});
    expect(taken).toMatchObject({ text: 'Korjaa #covec ', caret: 14 });
    expect(chipsOf(taken?.text ?? '', taken?.choices ?? {}).fields.containerId).toBe('P-COVEC');
  });

  it('keeps the typed prefix and records the choice when the name has no usable token (an exact code would win)', () => {
    const taken = takeSuggestion('Korjaa #co', { kind: 'project', value: 'co', start: 7, end: 10 }, { kind: 'project', id: 'P-PARTS' }, data, {});
    expect(taken).toMatchObject({ text: 'Korjaa #co ', choices: { project: 'P-PARTS' } });
    const r = chipsOf(taken?.text ?? '', taken?.choices ?? {});
    expect(r.fields.containerId).toBe('P-PARTS');
    expect(r.problems).toEqual([]);
  });

  it('writes the first word of a name and keeps the text after the token', () => {
    const taken = takeSuggestion('Korjaa #te huomenna', { kind: 'project', value: 'te', start: 7, end: 10 }, { kind: 'area', id: 'A-IT' }, data, {});
    expect(taken?.text).toBe('Korjaa #tehdas huomenna');
    const waiting = takeSuggestion('Tarjous >testi', { kind: 'waiting', value: 'testi', start: 8, end: 14 }, { kind: 'organization', id: 'O-TESTI' }, data, {});
    expect(waiting?.choices).toEqual({ waiting: { organizationId: 'O-TESTI' } });
    expect(chipsOf(waiting?.text ?? '', waiting?.choices ?? {}).fields.waitingOn).toEqual({ organizationId: 'O-TESTI' });
  });

  it('a chip choice sets the choice of its kind', () => {
    const chip = chipsOf('Tarjous >testi', {}).chips[0];
    if (!chip) throw new Error('no chip');
    expect(chooseFor({}, chip, { kind: 'person', id: 'H-TESTI' })).toEqual({ waiting: { personId: 'H-TESTI' } });
  });
});

describe('the target workspace and the default project', () => {
  const workspaces = [
    { id: 'A', capturePrefix: 'tyo:', timeZone: 'Europe/Helsinki', features: [] },
    { id: 'B', capturePrefix: 'tn:', timeZone: 'Europe/Helsinki', features: [] },
  ];

  it('a capture prefix sends one capture to its workspace; otherwise the active one (the first)', () => {
    expect(targetOf('tn: Lasku #asiakas', workspaces)).toMatchObject({ workspace: { id: 'B' }, prefix: 'tn:', rest: 'Lasku #asiakas' });
    expect(targetOf('Lasku', workspaces)).toMatchObject({ workspace: { id: 'A' }, prefix: null, rest: 'Lasku' });
    expect(targetOf('tyo: Lasku', workspaces)).toMatchObject({ workspace: { id: 'A' }, prefix: 'tyo:' });
  });

  it('the project or area of the open page', () => {
    expect(containerOfPath('/projects/01ABC')).toBe('01ABC');
    expect(containerOfPath('/areas/01ABC/')).toBe('01ABC');
    // T-044: the open tab is in the address.
    expect(containerOfPath('/projects/01ABC/tasks')).toBe('01ABC');
    expect(containerOfPath('/areas/01ABC/log')).toBe('01ABC');
    expect(containerOfPath('/projects/01ABC/log/extra')).toBeNull();
    expect(containerOfPath('/inbox')).toBeNull();
    expect(containerOfPath('/people/01ABC')).toBeNull();
  });

  it('pasted lines: one per line, empty ones left out', () => {
    expect(pastedLines('a\r\n\r\n b \nc\r')).toEqual(['a', 'b', 'c']);
  });
});

describe('the command palette ranking (C5)', () => {
  const entries: PaletteEntry[] = [
    { kind: 'task', id: 't1', name: 'Covec koeajo' },
    { kind: 'project', id: 'p1', name: 'Covec-linja' },
    { kind: 'screen', id: 'projects', name: 'Projects' },
    { kind: 'person', id: 'h1', name: 'Matti Covec' },
    { kind: 'workspace', id: 'w1', name: 'Toiminimi' },
  ];

  it('the exact name first, then name prefixes by kind, then word prefixes, then any part', () => {
    expect(rankEntries(entries, 'covec-linja').map((e) => e.id)).toEqual(['p1']);
    expect(rankEntries(entries, 'covec').map((e) => e.id)).toEqual(['p1', 't1', 'h1']);
    expect(rankEntries(entries, 'ojec').map((e) => e.id)).toEqual(['projects']);
    expect(rankEntries(entries, '  ')).toEqual([]);
    expect(matchScore('Covec-linja', 'LINJA')).toBe(2);
  });

  it('"vaihda:" and "switch:" list the workspaces', () => {
    expect(switchQuery('vaihda: toim')).toBe('toim');
    expect(switchQuery('Switch:')).toBe('');
    expect(switchQuery('vaihda toim')).toBeNull();
  });
});
