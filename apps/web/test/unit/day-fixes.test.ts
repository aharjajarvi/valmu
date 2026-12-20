// The client rules of the fixes of the acceptance day (task T-037): the `#` and `+` pickers list a
// project or a site by a prefix of its capture code (O3, finding F1 of T-032), the names of pasted
// screenshots (O5, F8), and the site of the open site page as the capture default (O6, F12).
import type { CaptureData } from '@valmu/schema';
import { describe, expect, it } from 'vitest';
import { containerOfPath, pickerTokenAt, resolveLine, siteOfPath, suggestionsFor, takeSuggestion } from '../../src/capture/model.ts';
import { pastedFileNames } from '../../src/editor/attach.ts';

const data: CaptureData = {
  inboxId: 'INBOX',
  containers: [
    { id: 'P-KT', kind: 'project', name: 'Käyttöönotto ABCD', captureCode: 'ktabcd', siteId: null },
    { id: 'P-KX', kind: 'project', name: 'Kalibrointi', captureCode: 'ktxy', siteId: 'S-OTHER' },
  ],
  people: [],
  organizations: [],
  sites: [
    { id: 'S-KJ', name: 'Koivujärvi ABCD', captureCode: 'kjabcd' },
    { id: 'S-OTHER', name: 'Kolmas', captureCode: 'kl' },
  ],
};
const workspace = { id: 'W', capturePrefix: null, timeZone: 'Europe/Helsinki', features: ['sites'] };
const NOW = new Date('2026-01-15T09:00:00Z');

describe('O3: the pickers list a project or site by a prefix of its capture code', () => {
  it('a code prefix lists the one project or site; Tab writes the code, which then resolves exactly', () => {
    const hash = pickerTokenAt('Kalibroi #kta', 13);
    if (!hash) throw new Error('token');
    expect(suggestionsFor(hash, data)).toEqual([{ kind: 'project', id: 'P-KT' }]);
    const taken = takeSuggestion('Kalibroi #kta', hash, { kind: 'project', id: 'P-KT' }, data, {});
    expect(taken).toMatchObject({ text: 'Kalibroi #ktabcd ' });
    const plus = pickerTokenAt(`${taken?.text}+kj`, (taken?.text.length ?? 0) + 3);
    if (!plus) throw new Error('token');
    expect(suggestionsFor(plus, data)).toEqual([{ kind: 'site', id: 'S-KJ' }]);
    const both = takeSuggestion(`${taken?.text}+kj`, plus, { kind: 'site', id: 'S-KJ' }, data, taken?.choices ?? {});
    expect(both?.text).toBe('Kalibroi #ktabcd +kjabcd ');
    expect(resolveLine(both?.text ?? '', workspace, data, NOW, both?.choices ?? {}, null).fields).toMatchObject({ containerId: 'P-KT', siteId: 'S-KJ', title: 'Kalibroi' });
  });

  it('trap T2: a prefix of two codes lists both, and the typed line saves nothing until one is chosen', () => {
    const token = pickerTokenAt('Kalibroi #kt', 12);
    if (!token) throw new Error('token');
    expect(suggestionsFor(token, data).map((t) => t.id)).toEqual(['P-KT', 'P-KX']);
    expect(resolveLine('Kalibroi #kt', workspace, data, NOW, {}, null).problems).toEqual(['ambiguous']);
  });
});

describe('O5: pasted screenshots get distinct names', () => {
  const png = (name: string) => ({ name, type: 'image/png' });
  const at = new Date(2026, 0, 15, 11, 5, 9);

  it('a clipboard image is named by the time of the paste; a second one with the same time gets -2', () => {
    expect(pastedFileNames([png('image.png')], '', at)).toEqual(['image-20260115-110509.png']);
    expect(pastedFileNames([png('image.png'), png('image.png')], '', at)).toEqual(['image-20260115-110509.png', 'image-20260115-110509-2.png']);
    const text = 'Päivä\n\n![image-20260115-110509.png](attachment:01KF0E44M0A00000000000AAAA)';
    expect(pastedFileNames([png('image.png')], text, at)).toEqual(['image-20260115-110509-2.png']);
    // A name handed out by an earlier paste whose upload is not in the text yet.
    expect(pastedFileNames([png('image.png')], '', at, ['image-20260115-110509.png'])).toEqual(['image-20260115-110509-2.png']);
    // No name at all: the extension comes from the type.
    expect(pastedFileNames([{ name: '', type: 'image/jpeg' }], '', at)).toEqual(['image-20260115-110509.jpeg']);
  });

  it('a pasted file with a name of its own keeps it', () => {
    expect(pastedFileNames([png('Pumppu P1.png'), { name: 'raportti.pdf', type: 'application/pdf' }], '', at)).toEqual(['Pumppu P1.png', 'raportti.pdf']);
  });
});

describe('O6: the site of the open site page is the default site of a capture', () => {
  it('the path names the site; other pages name none', () => {
    expect(siteOfPath('/sites/01KF0E44M0S0000000000000AA')).toBe('01KF0E44M0S0000000000000AA');
    expect(siteOfPath('/site-visit')).toBeNull();
    expect(siteOfPath('/projects/01KF0E44M0S0000000000000AA')).toBeNull();
    expect(containerOfPath('/sites/01KF0E44M0S0000000000000AA')).toBeNull();
  });

  it('the line gets the page site; an explicit +other wins; with the feature off nothing changes', () => {
    expect(resolveLine('Mittaa', workspace, data, NOW, {}, null, 'S-KJ')).toMatchObject({ fields: { siteId: 'S-KJ', containerId: 'INBOX' }, siteFrom: 'page' });
    expect(resolveLine('Mittaa +kl', workspace, data, NOW, {}, null, 'S-KJ')).toMatchObject({ fields: { siteId: 'S-OTHER', title: 'Mittaa' }, siteFrom: 'token' });
    const off = { ...workspace, features: [] };
    expect(resolveLine('Mittaa', off, data, NOW, {}, null, 'S-KJ')).toMatchObject({ fields: { siteId: null }, siteFrom: null });
    expect(resolveLine('Mittaa', off, data, NOW, {}, null, 'S-KJ').fields).toEqual(resolveLine('Mittaa', off, data, NOW, {}, null, null).fields);
  });
});
