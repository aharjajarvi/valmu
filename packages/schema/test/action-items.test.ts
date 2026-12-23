// T-041 (spec UC31 "Action items to tasks"): which lines are open, the link a line gets, and the links
// put into a text the user went on editing. Trap: a link written into the text must change no other
// byte and must read back as a link, so each text is also compared with its link taken out again.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { extractEntityLinks, linkActionItems, openActionItemLines, parseMarkdown, relinkActionItems, serializeMarkdown } from '../src/markdown/index.ts';
import { arbitraryMarkdownText } from './markdown-arbitraries.ts';

const ID = (n: number) => `01KF0E44M0T0000000000000A${n}`;
const link = (line: number, n = 1, title = 'x') => ({ line, taskId: ID(n), title });
const L = (n = 1, title = 'x') => ` [[task:${ID(n)}|${title}]]`;

describe('openActionItemLines', () => {
  it('gives the line, its source and a plain title', () => {
    expect(openActionItemLines('Alku\n- [ ] Tilaa **osat** `M8`\n- [x] Tehty')).toEqual([{ line: 1, source: '- [ ] Tilaa **osat** `M8`', title: 'Tilaa osat M8' }]);
  });

  it('a line with a link to a task is not open, with or without a stored title; a CRLF text has its items', () => {
    expect(openActionItemLines(`- [ ] a [[task:${ID(1)}|a]]\n- [ ] b [[task:${ID(1)}]]`)).toEqual([]);
    expect(openActionItemLines('- [ ] a\r\n- [ ] b\r\n').map((i) => [i.line, i.title])).toEqual([[0, 'a'], [1, 'b']]);
  });

  it('nothing in a fence is an item: a shorter fence inside, a quoted fence, a fence in a list item', () => {
    expect(openActionItemLines('````\n```\n- [ ] koodi\n```\n- [ ] koodi\n````\n- [ ] a').map((i) => i.title)).toEqual(['a']);
    expect(openActionItemLines('> ```\n> - [ ] koodi\n\n- [ ] a').map((i) => i.title)).toEqual(['a']);
    expect(openActionItemLines('- ```\n  - [ ] koodi\n  ```\n- [ ] a').map((i) => i.title)).toEqual(['a']);
    expect(openActionItemLines('``` ei `aita`\n- [ ] a').map((i) => i.title)).toEqual(['a']);
  });
});

describe('linkActionItems', () => {
  it('puts the link after the text of its line and leaves white space, a hard break and a carriage return at the end', () => {
    expect(linkActionItems('- [ ] a\n- [ ] b  \n  jatko\n- [ ] c\r\n- [ ] d\\\n  jatko', [link(0), link(1, 2), link(3, 3), link(4, 4)])).toBe(
      `- [ ] a${L()}\n- [ ] b${L(2)}  \n  jatko\n- [ ] c${L(3)}\r\n- [ ] d${L(4)}\\\n  jatko`,
    );
  });

  it('for generated texts: only the links are added, the text round-trips, and no item is open afterwards', () => {
    const line = fc.oneof(arbitraryMarkdownText(), fc.string().map((s) => `- [ ] ${s.replace(/[\r\n]/g, ' ')}`));
    fc.assert(
      fc.property(fc.array(line, { maxLength: 6 }), (parts) => {
        const text = parts.join('\n');
        const items = openActionItemLines(text);
        const links = items.map((i) => ({ line: i.line, taskId: ID(1), title: i.title }));
        const linked = linkActionItems(text, links);
        expect(openActionItemLines(linked)).toEqual([]);
        expect(serializeMarkdown(parseMarkdown(linked))).toBe(linked);
        const before = text.split('\n');
        const after = linked.split('\n');
        expect(after.length).toBe(before.length);
        for (const [i, l] of after.entries()) {
          const own = links.find((x) => x.line === i);
          if (!own) expect(l).toBe(before[i]);
          else expect(l.length).toBe((before[i] as string).length + ` [[task:${ID(1)}|${own.title.replace(/[[\]]/g, '')}]]`.length);
        }
      }),
    );
  });

  it('the link of a plain item reads back as an entity link', () => {
    expect(extractEntityLinks(linkActionItems('- [ ] a `koodi`\n- [ ] b', [link(0), link(1, 2)]))).toEqual([{ type: 'task', id: ID(1) }, { type: 'task', id: ID(2) }]);
  });
});

describe('relinkActionItems: what was typed while the server worked stays', () => {
  const base = 'Alku\n- [ ] a\n- [ ] b\nLoppu';
  const links = [link(1), link(2, 2)];
  const re = (typed: string) => relinkActionItems(base, typed, links);

  it('text above, below and between keeps, and each link goes to its line', () => {
    expect(re(base)).toBe(linkActionItems(base, links));
    expect(re('Uusi\nAlku\n- [ ] a\n- [ ] b\nLoppu')).toBe(`Uusi\nAlku\n- [ ] a${L()}\n- [ ] b${L(2)}\nLoppu`);
    expect(re('Alku\n- [ ] a\nväli\n- [ ] b\nLoppu!')).toBe(`Alku\n- [ ] a${L()}\nväli\n- [ ] b${L(2)}\nLoppu!`);
  });

  it('the line itself edited or split keeps its link; a removed or ticked-off line gets none', () => {
    expect(re('Alku\n- [ ] a lisää\n- [ ] b\nLoppu')).toBe(`Alku\n- [ ] a lisää${L()}\n- [ ] b${L(2)}\nLoppu`);
    expect(re('Alku\n- [ ] a\n- [ ] b\n- [ ] \nLoppu')).toBe(`Alku\n- [ ] a${L()}\n- [ ] b${L(2)}\n- [ ] \nLoppu`);
    expect(re('Alku\n- [ ] b\nLoppu')).toBe(`Alku\n- [ ] b${L(2)}\nLoppu`);
    expect(re('Alku\n- [x] a\n- [ ] b\nLoppu')).toBe(`Alku\n- [x] a\n- [ ] b${L(2)}\nLoppu`);
  });
});
