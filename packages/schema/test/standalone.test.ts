// The pure rules of T-020 (spec UC31): the open action items of a text (what "turn into project"
// makes tasks of) and the first line of a text (a row of the "Notes and meetings" tab and the tree).
import { describe, expect, it } from 'vitest';
import { markdownFirstLine, openActionItems } from '../src/note-api.ts';

const TASK = '01KF0E44M0T0000000000000A1';
const PROJECT = '01KF0E44M0C0000000000000A1';
const PERSON = '01KF0E44M0P0000000000000A1';

describe('openActionItems (spec UC31 "an unchecked checkbox line (- [ ])")', () => {
  it('takes every unchecked task-list line in the order of the text, with any list marker and in a quote', () => {
    expect(openActionItems('- [ ] Yksi\n* [ ] Kaksi åäö 🦺\n+ [ ] Kolme\n  - [ ] Sisennetty\n> - [ ] Lainauksessa')).toEqual(['Yksi', 'Kaksi åäö 🦺', 'Kolme', 'Sisennetty', 'Lainauksessa']);
  });

  it('leaves out checked lines, lines without a checkbox, empty items and lines in fenced code', () => {
    const text = ['- [x] Tehty', '- [X] Tehty myös', '- Tavallinen', '- [ ]   ', '```md', '- [ ] koodissa', '```', '~~~', '- [ ] myös koodissa', '~~~', '- [ ] Jälkeen'].join('\n');
    expect(openActionItems(text)).toEqual(['Jälkeen']);
  });

  it('leaves out a line that links to a task (turned into a task already) and writes links and mentions as their titles', () => {
    const text = [`- [ ] Vanha [[task:${TASK}|tilaus]]`, `- [ ] Soita @[person:${PERSON}|Matti] [[project:${PROJECT}|Covec]]-asiasta`].join('\n');
    expect(openActionItems(text)).toEqual(['Soita @Matti Covec-asiasta']);
  });

  it('cuts a title at 500 characters and turns control characters into spaces', () => {
    const [long] = openActionItems(`- [ ] ${'a'.repeat(600)}`);
    expect(long).toHaveLength(500);
    expect(openActionItems('- [ ] a\tb')).toEqual(['a b']);
  });

  it('finds nothing in an empty text or Windows line ends without items', () => {
    expect(openActionItems('')).toEqual([]);
    expect(openActionItems('Rivi\r\nToinen')).toEqual([]);
  });
});

describe('markdownFirstLine', () => {
  it('is the first line with text, without its list marker, heading marks, emphasis or link syntax', () => {
    expect(markdownFirstLine('\n\n## Otsikko **lihava**\nToinen')).toBe('Otsikko lihava');
    expect(markdownFirstLine(`- [ ] Tee [[project:${PROJECT}|Covec]]`)).toBe('Tee Covec');
    expect(markdownFirstLine('```\nkoodi\n```')).toBe('koodi');
    expect(markdownFirstLine('')).toBe('');
  });
});
