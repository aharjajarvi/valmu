// The document model of the editor (task T-015; spec § 9 "Data format decision", "Editor"). A
// Markdown text is parsed into a tree of nodes in the JSON shape of ProseMirror (the model under
// TipTap), and serialised back. The node and mark names are TipTap's, so the client hands the tree
// to the editor as it is. Attributes whose name starts with `md` keep source details that the
// formatted view does not show (the blank lines between blocks, the list marker, the code fence),
// so that a text serialises back byte for byte.

export type MdAttrs = Record<string, unknown>;

export interface MdMark {
  type: string;
  attrs?: MdAttrs;
}

export interface MdNode {
  type: string;
  attrs?: MdAttrs;
  content?: MdNode[];
  text?: string;
  marks?: MdMark[];
}

/** The entity types of the stored link form `[[<type>:<id>|<title>]]` (spec § 9). */
export const ENTITY_LINK_TYPES = ['project', 'area', 'task', 'note', 'person', 'organization'] as const;
export type EntityLinkType = (typeof ENTITY_LINK_TYPES)[number];

/** Block node types of the supported subset (spec § 9 "Round-trip rule"), and the raw block that keeps the rest. */
export const BLOCK_TYPES = [
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'horizontalRule',
  'bulletList',
  'orderedList',
  'taskList',
  'table',
  'rawBlock',
] as const;

/** Attribute of every block: the exact text between the previous block (or the start) and this one. */
export const MD_BEFORE = 'mdBefore';
/** Attribute of the document and of container blocks: the exact text after their last block. */
export const MD_AFTER = 'mdAfter';

export function attr<T>(node: MdNode, name: string): T | undefined {
  const value = node.attrs?.[name];
  return value === null ? undefined : (value as T | undefined);
}
