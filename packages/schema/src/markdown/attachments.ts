// Attachments in stored Markdown (task T-016; spec § 9 "Paste images → attachment upload"). An
// attachment is written as a standard Markdown image or link whose target is `attachment:<ULID>`:
//
//   ![Kuvakaappaus 2026-01-15.png](attachment:01KF0E44M0KV7ZPC9NYXPXTX31)   an image shown inline
//   [Mittaus.xlsx](attachment:01KF0E44M0KV7ZPC9NYXPXTX32)                    a file to download
//
// Both are in the subset of the parser (images and links), so a text with attachments round-trips
// byte for byte, and another Markdown tool shows the name. The ID resolves; the name is a fallback.
import { cleanLabel } from './inline.ts';
import type { MdNode } from './model.ts';
import { parseMarkdown } from './parse.ts';

/** The URL scheme of an attachment in stored Markdown. */
export const ATTACHMENT_SCHEME = 'attachment:';

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/** Characters that start an inline construct of the parser; escaped in a link text. */
const INLINE_SPECIAL = /[\\*`~!@<]/g;

/** The attachment ID of an image source or link target, or null when it is not `attachment:<ULID>`. */
export function attachmentIdOf(href: string): string | null {
  if (!href.startsWith(ATTACHMENT_SCHEME)) return null;
  const id = href.slice(ATTACHMENT_SCHEME.length);
  return ULID.test(id) ? id : null;
}

/**
 * The stored form of an attachment: an image (`![name](attachment:ID)`) for an inline image, else a
 * link (`[name](attachment:ID)`). The name loses brackets and line breaks; in a link, characters
 * that the parser would read as formatting are escaped.
 */
export function attachmentMarkdown(id: string, name: string, image: boolean): string {
  const label = cleanLabel(name).trim();
  if (image) return `![${label}](${ATTACHMENT_SCHEME}${id})`;
  const text = label === '' ? 'file' : label.replace(INLINE_SPECIAL, (ch) => `\\${ch}`);
  return `[${text}](${ATTACHMENT_SCHEME}${id})`;
}

function walk(node: MdNode, visit: (n: MdNode) => void): void {
  visit(node);
  for (const c of node.content ?? []) walk(c, visit);
}

/** The attachment IDs of a Markdown text (images and links, not inside code or a raw block), each once, in order. */
export function extractAttachmentIds(markdown: string): string[] {
  const out: string[] = [];
  walk(parseMarkdown(markdown), (n) => {
    const hrefs: string[] = [];
    if (n.type === 'image') hrefs.push(String(n.attrs?.['src'] ?? ''));
    for (const m of n.marks ?? []) if (m.type === 'link') hrefs.push(String(m.attrs?.['href'] ?? ''));
    for (const href of hrefs) {
      const id = attachmentIdOf(href);
      if (id && !out.includes(id)) out.push(id);
    }
  });
  return out;
}
