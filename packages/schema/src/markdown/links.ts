// Entity links in stored Markdown (spec § 9): `[[project:01HX…|Title when written]]` and
// `@[person:01HX…|Name]`. The ID is what resolves; the text after `|` is only a fallback. Links
// are read from the parsed tree, so a link-shaped text inside code or inside a raw block is not a
// link. A link whose ID does not resolve is saved as plain text (its first character escaped),
// never as a broken relation.
import { cleanLabel } from './inline.ts';
import type { EntityLinkType, MdNode } from './model.ts';
import { parseMarkdown } from './parse.ts';
import { serializeMarkdown } from './serialize.ts';

export interface EntityRef {
  type: EntityLinkType | 'person';
  id: string;
}

function walk(node: MdNode, visit: (n: MdNode) => MdNode | undefined): MdNode {
  const replaced = visit(node);
  if (replaced) return replaced;
  if (!node.content) return node;
  return { ...node, content: node.content.map((c) => walk(c, visit)) };
}

function refOf(node: MdNode): EntityRef | null {
  if (node.type === 'entityLink') return { type: node.attrs?.['entityType'] as EntityLinkType, id: String(node.attrs?.['id']) };
  if (node.type === 'mention') return { type: 'person', id: String(node.attrs?.['id']) };
  return null;
}

/** The entity links and mentions of a Markdown text, each target once, in order of appearance. */
export function extractEntityLinks(markdown: string): EntityRef[] {
  const out: EntityRef[] = [];
  const seen = new Set<string>();
  walk(parseMarkdown(markdown), (n) => {
    const ref = refOf(n);
    if (ref && !seen.has(`${ref.type}:${ref.id}`)) {
      seen.add(`${ref.type}:${ref.id}`);
      out.push(ref);
    }
    return undefined;
  });
  return out;
}

/**
 * The text with every link whose target does not resolve turned into plain text: `[[project:X|T]]`
 * becomes `\[[project:X|T]]`, which reads back as that text and not as a link. Everything else is
 * unchanged byte for byte.
 */
export function unlinkUnresolved(markdown: string, resolves: (ref: EntityRef) => boolean): string {
  let changed = false;
  const doc = walk(parseMarkdown(markdown), (n) => {
    const ref = refOf(n);
    if (!ref || resolves(ref)) return undefined;
    changed = true;
    const label = n.attrs?.['label'];
    const tail = label === null || label === undefined ? '' : `|${String(label)}`;
    const marks = n.marks ?? [];
    const first = n.type === 'mention' ? '@' : '[';
    const rest = n.type === 'mention' ? `[person:${ref.id}${tail}]` : `[${ref.type}:${ref.id}${tail}]]`;
    return {
      type: 'paragraphPart',
      content: [
        { type: 'text', text: first, marks: [...marks, { type: 'mdEscape' }] },
        { type: 'text', text: rest, ...(marks.length ? { marks } : {}) },
      ],
    };
  });
  if (!changed) return markdown;
  // Splice the parts into their parent's inline content.
  const flatten = (node: MdNode): MdNode => {
    if (!node.content) return node;
    return { ...node, content: node.content.flatMap((c) => (c.type === 'paragraphPart' ? (c.content ?? []) : [flatten(c)])) };
  };
  return serializeMarkdown(flatten(doc));
}

/** The stored form of a link to an entity, with its current title as the fallback text. */
export function entityLinkMarkdown(type: EntityLinkType, id: string, title: string): string {
  return `[[${type}:${id}|${cleanLabel(title)}]]`;
}

/** The stored form of a mention of a person. */
export function mentionMarkdown(id: string, name: string): string {
  return `@[person:${id}|${cleanLabel(name)}]`;
}
