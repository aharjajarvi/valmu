// The Markdown of notes, log entries, journal pages and task bodies (task T-015; spec § 9): the
// parser and serialiser of the editor's document tree, and the entity-link syntax. Shared by the
// server (links, invariants), the client (the editor) and the tests.
export {
  cleanLabel,
  escapeInline,
  inlineSignature,
  normalizeInline,
  parseInlineLine,
  parseInlineLines,
  serializeInline,
} from './inline.ts';
export { type ActionItem, type ActionItemLink, linkActionItems, openActionItemLines, relinkActionItems } from './action-items.ts';
export { ATTACHMENT_SCHEME, attachmentIdOf, attachmentMarkdown, extractAttachmentIds } from './attachments.ts';
export { type EntityRef, entityLinkMarkdown, extractEntityLinks, mentionMarkdown, unlinkUnresolved } from './links.ts';
export { BLOCK_TYPES, ENTITY_LINK_TYPES, type EntityLinkType, MD_AFTER, MD_BEFORE, type MdAttrs, type MdMark, type MdNode } from './model.ts';
export { parseMarkdown } from './parse.ts';
export { serializeBlock, serializeMarkdown, splitRow } from './serialize.ts';
export { startsBlock } from './syntax.ts';
