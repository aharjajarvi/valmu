// The diff of the History panel (task T-027 C3; spec § 12.5 "Version history": diff of known text
// pairs, including `åäö`, tables and code blocks, matches expected output). The expected outputs
// are written by hand.
import { describe, expect, it } from 'vitest';
import { type DiffLine, diffText } from '../../src/history/diff.ts';

const same = (text: string): DiffLine => ({ kind: 'same', parts: text === '' ? [] : [{ text, change: 'same' }] });
const del = (...parts: [string, 'same' | 'del'][]): DiffLine => ({ kind: 'del', parts: parts.map(([text, change]) => ({ text, change })) });
const add = (...parts: [string, 'same' | 'add'][]): DiffLine => ({ kind: 'add', parts: parts.map(([text, change]) => ({ text, change })) });

describe('diffText (UC23 diff view)', () => {
  it('equal texts are all unchanged lines', () => {
    const d = diffText('Yksi\nKaksi', 'Yksi\nKaksi');
    expect(d.equal).toBe(true);
    expect(d.inline).toEqual([same('Yksi'), same('Kaksi')]);
    expect(d.side).toEqual([
      { left: same('Yksi'), right: same('Yksi') },
      { left: same('Kaksi'), right: same('Kaksi') },
    ]);
  });

  it('åäö: inside a changed line only the changed word is marked', () => {
    const d = diffText('Kompressori käy hyvin', 'Kompressori pysähtyi hyvin');
    expect(d.equal).toBe(false);
    expect(d.inline).toEqual([
      del(['Kompressori ', 'same'], ['käy', 'del'], [' hyvin', 'same']),
      add(['Kompressori ', 'same'], ['pysähtyi', 'add'], [' hyvin', 'same']),
    ]);
    expect(d.side).toEqual([{ left: d.inline[0], right: d.inline[1] }]);
  });

  it('åäö: a word with ä, ö and å is one word, not split at the letter', () => {
    const d = diffText('Sähkö ok', 'Säätö ok');
    expect(d.inline).toEqual([del(['Sähkö', 'del'], [' ok', 'same']), add(['Säätö', 'add'], [' ok', 'same'])]);
  });

  it('a table: the unchanged rows stay, the changed cell is marked in its row', () => {
    const before = '| Kone | Teho |\n|---|---|\n| Pumppu | 5 kW |\n| Puhallin | 2 kW |';
    const after = '| Kone | Teho |\n|---|---|\n| Pumppu | 7,5 kW |\n| Puhallin | 2 kW |';
    const d = diffText(before, after);
    expect(d.inline).toEqual([
      same('| Kone | Teho |'),
      same('|---|---|'),
      del(['| Pumppu | ', 'same'], ['5', 'del'], [' kW |', 'same']),
      add(['| Pumppu | ', 'same'], ['7,5', 'add'], [' kW |', 'same']),
      same('| Puhallin | 2 kW |'),
    ]);
  });

  it('a code block: a changed line, an added line, and the side-by-side rows', () => {
    const before = '```js\nconst x = 1;\n```';
    const after = '```js\nconst x = 2;\nconsole.log(x);\n```';
    const d = diffText(before, after);
    const changedOld = del(['const x = ', 'same'], ['1;', 'del']);
    const changedNew = add(['const x = ', 'same'], ['2;', 'add']);
    const addedLine = add(['console.log(x);', 'add']);
    expect(d.inline).toEqual([same('```js'), changedOld, changedNew, addedLine, same('```')]);
    expect(d.side).toEqual([
      { left: same('```js'), right: same('```js') },
      { left: changedOld, right: changedNew },
      { left: null, right: addedLine },
      { left: same('```'), right: same('```') },
    ]);
  });

  it('a removed line without a partner is wholly removed', () => {
    const d = diffText('A\nB\nC', 'A\nC');
    expect(d.inline).toEqual([same('A'), del(['B', 'del']), same('C')]);
    expect(d.side).toEqual([
      { left: same('A'), right: same('A') },
      { left: del(['B', 'del']), right: null },
      { left: same('C'), right: same('C') },
    ]);
  });

  it('no text before (null) is all added; no text after is all removed', () => {
    expect(diffText(null, 'Uusi\nrivi').inline).toEqual([add(['Uusi', 'add']), add(['rivi', 'add'])]);
    expect(diffText('Vanha', null).inline).toEqual([del(['Vanha', 'del'])]);
    expect(diffText(null, '').equal).toBe(true);
  });
});
