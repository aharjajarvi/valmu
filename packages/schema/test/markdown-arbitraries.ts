// fast-check generators for the Markdown property tests (task T-015 C1, C7; spec § 12.5
// "Property-based"): documents of the supported subset as editor trees, and arbitrary text built
// from Markdown fragments.
import fc from 'fast-check';
import type { MdMark, MdNode } from '../src/markdown/index.ts';

const ID = '01KF0E44M0KV7ZPC9NYXPXTX31';

/** Words with åäö, emoji, numbers, and characters that are Markdown syntax when typed as text. */
const WORDS = ['tehtävä', 'Åsa', 'öljy', 'linja', 'koe', 'a', 'B', 'x1', '10,5', '€', '🏭', 'ääkkönen'];
const SPECIAL = ['*', '_', '`', '[', ']', '|', '#', '<b>', '\\', '~', '!', '@', '>', '-', '1.', '+', '=', '[ ]', '**', '[[x]]'];

const safeWord = fc.constantFrom(...WORDS);
const anyWord = fc.oneof({ weight: 4, arbitrary: safeWord }, { weight: 1, arbitrary: fc.constantFrom(...SPECIAL) });
const words = (word: fc.Arbitrary<string>) => fc.array(word, { minLength: 1, maxLength: 5 }).map((w) => w.join(' '));

function text(t: string, marks: MdMark[] = []): MdNode {
  return marks.length ? { type: 'text', text: t, marks } : { type: 'text', text: t };
}

/** One inline segment: plain or marked text, a code span, a link, an entity link, a mention or an image. */
const segment: fc.Arbitrary<MdNode[]> = fc.oneof(
  { weight: 5, arbitrary: words(anyWord).map((t) => [text(t)]) },
  { weight: 2, arbitrary: fc.tuple(fc.constantFrom('bold', 'italic', 'strike'), words(anyWord)).map(([m, t]) => [text(t, [{ type: m }])]) },
  {
    weight: 1,
    arbitrary: fc
      .tuple(words(safeWord), fc.constantFrom('bold', 'italic'))
      .map(([t, m]) => [text(t, [{ type: 'bold' }, { type: m === 'bold' ? 'strike' : 'italic' }])]),
  },
  { weight: 2, arbitrary: words(fc.constantFrom(...WORDS, '`', '*', '|')).map((t) => [text(`x${t}x`, [{ type: 'code' }])]) },
  {
    weight: 1,
    arbitrary: fc
      .tuple(words(safeWord), fc.constantFrom('https://example.com/a', 'b.md', 'https://example.com/ä ö'))
      .map(([t, href]) => [text(t, [{ type: 'link', attrs: { href } }])]),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(fc.constantFrom('project', 'area', 'task', 'note', 'organization'), fc.option(words(safeWord), { nil: null }))
      .map(([type, label]) => [{ type: 'entityLink', attrs: { entityType: type, id: ID, label } }]),
  },
  { weight: 1, arbitrary: words(safeWord).map((label) => [{ type: 'mention', attrs: { id: ID, label } }]) },
  { weight: 1, arbitrary: words(safeWord).map((alt) => [{ type: 'image', attrs: { src: 'kuva.png', alt } }]) },
  // T-016: attachments, in the stored form the editor inserts (`attachmentMarkdown`): an image and a file link.
  { weight: 1, arbitrary: fc.tuple(words(safeWord), fc.constantFrom('.png', '.jpg', '')).map(([alt, ext]) => [{ type: 'image', attrs: { src: `attachment:${ID}`, alt: `${alt}${ext}` } }]) },
  { weight: 1, arbitrary: words(anyWord).map((t) => [text(t, [{ type: 'link', attrs: { href: `attachment:${ID}` } }])]) },
);

/** Inline content: segments separated by spaces, optionally by hard breaks. */
const inline = (breaks: boolean): fc.Arbitrary<MdNode[]> =>
  fc
    .array(fc.tuple(segment, breaks ? fc.boolean() : fc.constant(false)), { minLength: 1, maxLength: 5 })
    .map((parts) =>
      parts.flatMap(([nodes, hardBreak], i) => (i === 0 ? nodes : [hardBreak ? { type: 'hardBreak' } : text(' '), ...nodes])),
    );

const paragraph = fc.oneof(
  { weight: 9, arbitrary: inline(true).map((content) => ({ type: 'paragraph', content })) },
  { weight: 1, arbitrary: fc.constant({ type: 'paragraph' }) },
);

const heading = fc.tuple(fc.integer({ min: 1, max: 6 }), inline(false)).map(([level, content]) => ({ type: 'heading', attrs: { level }, content }));

const codeLine = fc.oneof(words(fc.constantFrom(...WORDS, '`', '``', '*', '#', '- ', '>')), fc.constant(''), fc.constant('```'), fc.constant('~~~'));
const codeBlock = fc
  .tuple(fc.constantFrom(null, 'js', 'sql', 'bash'), fc.array(codeLine, { maxLength: 4 }))
  .map(([language, lines]) => {
    const t = lines.join('\n');
    // One empty line and no line are the same text; a block keeps at least one character.
    return { type: 'codeBlock', attrs: { language }, ...(t === '' ? {} : { content: [text(t)] }) };
  });

const cell = (type: string) => inline(false).map((content) => ({ type, content: [{ type: 'paragraph', content }] }));
const table = fc.integer({ min: 1, max: 3 }).chain((columns) =>
  fc
    .tuple(fc.array(cell('tableHeader'), { minLength: columns, maxLength: columns }), fc.array(fc.array(cell('tableCell'), { minLength: columns, maxLength: columns }), { maxLength: 3 }))
    .map(([head, body]) => ({
      type: 'table',
      content: [head, ...body].map((cells) => ({ type: 'tableRow', content: cells })),
    })),
);

const leaves: fc.Arbitrary<MdNode>[] = [paragraph, heading, codeBlock, table, fc.constant({ type: 'horizontalRule' })];

/** A bullet, ordered or task list; its items may hold a nested list down to `depth`. */
const list: fc.Memo<MdNode> = fc.memo((depth) => {
  const item = (type: string) =>
    fc
      .tuple(paragraph, depth > 1 ? fc.option(list(depth - 1), { nil: undefined }) : fc.constant(undefined), fc.boolean())
      .map(([p, nested, checked]): MdNode => ({ type, ...(type === 'taskItem' ? { attrs: { checked } } : {}), content: nested ? [p, nested] : [p] }));
  const items = (type: string) => fc.array(item(type), { minLength: 1, maxLength: 3 });
  return fc.oneof(
    items('listItem').map((content): MdNode => ({ type: 'bulletList', content })),
    fc.tuple(fc.integer({ min: 1, max: 12 }), items('listItem')).map(([start, content]): MdNode => ({ type: 'orderedList', attrs: { start }, content })),
    items('taskItem').map((content): MdNode => ({ type: 'taskList', content })),
  );
});

const block: fc.Memo<MdNode> = fc.memo((depth) => {
  if (depth <= 1) return fc.oneof(...leaves);
  const quote = fc.array(block(depth - 1), { minLength: 1, maxLength: 2 }).map((content): MdNode => ({ type: 'blockquote', content }));
  return fc.oneof({ weight: 4, arbitrary: fc.oneof(...leaves) }, { weight: 2, arbitrary: list(depth - 1) }, { weight: 1, arbitrary: quote });
});

/** A document of the supported subset, as the formatted view could hold it. */
export function arbitraryDocument(): fc.Arbitrary<MdNode> {
  return fc.array(block(3), { minLength: 1, maxLength: 6 }).map((content) => ({ type: 'doc', content }));
}

const FRAGMENTS = [
  '\n', '\n', '\n\n', ' ', '  ', '\t', '\r\n', '#', '## ', '- ', '* ', '+ ', '1. ', '2) ', '> ', '>', '```', '~~~', '````js', '|', ' | ',
  '---', '===', ':-:', '[ ] ', '[x] ', '[[', ']]', `[[project:${ID}|Covec]]`, `@[person:${ID}|Åsa]`, `[[task:${ID}]]`, '@[', '**', '*', '`',
  '``', '~~', '\\', '<div>', '</div>', '<br>', '<!-- x -->', '[^1]', '[^1]: ', '![a](b.png)', '[l](u)', '![[sheet:x]]', 'teksti', 'åäö',
  'Ö', '🏭', '    ', '   ', 'a', 'b', '_', '__', '[a]: http://x', ' ', ' ', '&amp;', '=', '-',
  // T-016: attachment images and links, whole and broken.
  `![kuva.png](attachment:${ID})`, `[Mittaus.xlsx](attachment:${ID})`, '](attachment:', 'attachment:', `(attachment:${ID})`,
];

/** Text of random Markdown fragments: anything the parser must survive unchanged. */
export function arbitraryMarkdownText(): fc.Arbitrary<string> {
  return fc.oneof(
    { weight: 4, arbitrary: fc.array(fc.constantFrom(...FRAGMENTS), { maxLength: 40 }).map((parts) => parts.join('')) },
    { weight: 1, arbitrary: fc.string({ unit: 'binary', maxLength: 80 }) },
  );
}
