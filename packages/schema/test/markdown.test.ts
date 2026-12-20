// T-015 C1, C2 (unit part), trap T1; spec § 9 "Round-trip rule", § 12.5 "Property-based"
// (Markdown → editor → Markdown returns the same text for generated documents within the supported
// subset; the parser never throws on arbitrary input) and "Editor toggle" (unsupported Markdown
// survives as a raw block). The editor's own schema is added by apps/web/test/unit/editor.test.ts.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  attachmentIdOf,
  attachmentMarkdown,
  extractAttachmentIds,
  extractEntityLinks,
  type MdNode,
  parseMarkdown,
  serializeMarkdown,
  unlinkUnresolved,
} from '../src/markdown/index.ts';
import { longNote, SAMPLE_IDS, SAMPLE_NOTES } from './markdown-samples.ts';
import { arbitraryDocument, arbitraryMarkdownText } from './markdown-arbitraries.ts';

function types(node: MdNode, out: string[] = []): string[] {
  out.push(node.type);
  for (const c of node.content ?? []) types(c, out);
  return out;
}

function rawSources(node: MdNode): string[] {
  return types(node).length && node.type === 'rawBlock'
    ? [String(node.attrs?.['source'])]
    : (node.content ?? []).flatMap((c) => rawSources(c));
}

describe('§ 9 round-trip rule: every sample note serialises to Markdown and back byte-identical (C1, T1)', () => {
  for (const [name, text] of Object.entries(SAMPLE_NOTES)) {
    it(name, () => {
      expect(serializeMarkdown(parseMarkdown(text))).toBe(text);
    });
  }

  it('the 23 kB note', () => {
    const text = longNote();
    expect(new TextEncoder().encode(text).length).toBeGreaterThan(23 * 1024);
    expect(serializeMarkdown(parseMarkdown(text))).toBe(text);
  });
});

describe('T1: the samples contain the hard cases, and the formatted view shows the supported ones as such', () => {
  const all = Object.values(SAMPLE_NOTES).join('\n\n');

  it('the samples include nested lists, tables, code blocks with backticks, entity links, raw HTML and a footnote', () => {
    const t = types(parseMarkdown(all));
    expect(t).toContain('table');
    expect(t).toContain('codeBlock');
    expect(t).toContain('entityLink');
    expect(t).toContain('mention');
    expect(t).toContain('taskList');
    expect(all).toMatch(/````md\n[\s\S]*```js/);
    expect(all).toContain('<div class="callout">');
    expect(all).toContain('[^1]: ');
    expect(all).toMatch(/ä|ö|å/);
    // A list nested in a list item, parsed as a list (not raw).
    const log = parseMarkdown(SAMPLE_NOTES['commissioning log (UC2)'] as string);
    const ordered = log.content?.find((b) => b.type === 'orderedList');
    expect(types(ordered as MdNode)).toContain('bulletList');
  });

  it('supported blocks are parsed into formatted nodes, not raw blocks', () => {
    const technical = parseMarkdown(SAMPLE_NOTES['long technical reference with code (UC17)'] as string);
    expect(technical.content?.map((b) => b.type)).toEqual([
      'heading',
      'heading',
      'paragraph',
      'codeBlock',
      'codeBlock',
      'codeBlock',
      'table',
      'horizontalRule',
      'paragraph',
    ]);
    const fence = technical.content?.[3];
    expect(fence?.attrs?.['mdFence']).toBe('````');
    expect(fence?.content?.[0]?.text).toContain('```js');
  });

  it('C2: Markdown outside the subset is kept as raw blocks with its source as it is', () => {
    const imported = parseMarkdown(SAMPLE_NOTES['imported from Obsidian'] as string);
    const raws = rawSources(imported);
    expect(raws).toContain('<div class="callout">\n  <b>HTML-lohko</b>\n</div>');
    expect(raws).toContain('[^1]: Alaviitteen teksti.');
    expect(raws.some((r) => r.includes('alaviite[^1] ja <br>'))).toBe(true);
    expect(raws).toContain('Setext-otsikko\n==============');
    expect(raws).toContain('    sisennetty koodi\n    toinen rivi');
    expect(raws).toContain('![[sheet:01KF0E44M0KV7ZPC9NYXPXTX31]]');
  });
});

describe('§ 12.5 Property-based: Markdown → editor tree → Markdown', () => {
  it('returns the same text for generated documents within the supported subset', () => {
    fc.assert(
      fc.property(arbitraryDocument(), (doc) => {
        const text = serializeMarkdown(doc);
        const again = parseMarkdown(text);
        expect(serializeMarkdown(again)).toBe(text);
        // Within the subset nothing becomes raw.
        expect(types(again)).not.toContain('rawBlock');
      }),
      { numRuns: 400 },
    );
  });

  it('the parser never throws and loses nothing on arbitrary input', () => {
    fc.assert(
      fc.property(arbitraryMarkdownText(), (text) => {
        expect(serializeMarkdown(parseMarkdown(text))).toBe(text);
      }),
      { numRuns: 1500 },
    );
  });
});

describe('§ 9 entity links in stored Markdown', () => {
  const text = SAMPLE_NOTES['entity links and mentions'] as string;

  it('finds each link and mention once, and none inside code or behind an escape', () => {
    expect(extractEntityLinks(text)).toEqual([
      { type: 'project', id: SAMPLE_IDS.project },
      { type: 'task', id: SAMPLE_IDS.task },
      { type: 'note', id: SAMPLE_IDS.task },
      { type: 'person', id: SAMPLE_IDS.person },
      { type: 'area', id: SAMPLE_IDS.project },
      { type: 'organization', id: SAMPLE_IDS.person },
    ]);
  });

  it('a link whose ID does not resolve becomes plain text, and nothing else changes', () => {
    const out = unlinkUnresolved(text, (ref) => ref.type !== 'task');
    expect(out).toBe(text.replace(`[[task:${SAMPLE_IDS.task}|`, `\\[[task:${SAMPLE_IDS.task}|`));
    expect(extractEntityLinks(out).map((r) => r.type)).not.toContain('task');
    const mention = unlinkUnresolved(`Hei @[person:${SAMPLE_IDS.person}|Åsa].`, () => false);
    expect(mention).toBe(`Hei \\@[person:${SAMPLE_IDS.person}|Åsa].`);
    expect(extractEntityLinks(mention)).toEqual([]);
    expect(serializeMarkdown(parseMarkdown(mention))).toBe(mention);
  });

  it('text typed in the formatted view that looks like Markdown is escaped, so it reads back as text', () => {
    const doc: MdNode = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '# ei otsikko *eikä kursiivi* [[ei]] a|b' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '1. ei lista' }] },
      ],
    };
    const text2 = serializeMarkdown(doc);
    const back = parseMarkdown(text2);
    expect(back.content?.map((b) => b.type)).toEqual(['paragraph', 'paragraph']);
    const plain = (n: MdNode): string => (n.text ?? '') + (n.content ?? []).map(plain).join('');
    expect(plain(back.content?.[0] as MdNode)).toBe('# ei otsikko *eikä kursiivi* [[ei]] a|b');
    expect(plain(back.content?.[1] as MdNode)).toBe('1. ei lista');
  });
});

describe('T-016: attachments in stored Markdown (spec § 9 "Paste images → attachment upload")', () => {
  const ID = '01KF0E44M0KV7ZPC9NYXPXTX32';

  it('an image attachment is `![name](attachment:ID)`, a file `[name](attachment:ID)`; both read back as they are, with their ID', () => {
    for (const [name, image] of [
      ['Kuvakaappaus 2026-01-15 klo 9.12.png', true],
      ['Mittaus *Ö* [v2].xlsx', false],
      ['a`b~c!d@e<f\\g.txt', false],
      ['rivi\nkaksi.png', true],
      ['[]', false],
    ] as const) {
      const md = attachmentMarkdown(ID, name, image);
      expect(md).toMatch(image ? /^!\[[^\]]*\]\(attachment:[0-9A-Z]{26}\)$/ : /^\[[^\]]+\]\(attachment:[0-9A-Z]{26}\)$/);
      for (const text of [md, `Ennen ${md} jälkeen.`, `- [ ] ${md}`, `| a |\n| --- |\n| ${md} |`]) {
        expect(serializeMarkdown(parseMarkdown(text)), text).toBe(text);
        expect(extractAttachmentIds(text), text).toEqual([ID]);
        expect(types(parseMarkdown(text)), text).not.toContain('rawBlock');
      }
    }
  });

  it('finds each attachment once, not inside code, and only with a valid ID', () => {
    const text = `![a](attachment:${ID}) [b](attachment:${ID}) \`![c](attachment:01KF0E44M0KV7ZPC9NYXPXTX33)\` ![d](attachment:ei-id) [e](https://x/attachment:${ID})`;
    expect(extractAttachmentIds(text)).toEqual([ID]);
    expect(attachmentIdOf(`attachment:${ID}`)).toBe(ID);
    expect(attachmentIdOf('attachment:../x')).toBeNull();
    expect(attachmentIdOf(`Attachment:${ID}`)).toBeNull();
  });
});
