// The content type of an attachment (task T-016): from a fixed table by the file name's extension,
// checked against the file's first bytes where the type has a signature. The type the client sends
// is never read. A file whose bytes do not match its extension is `application/octet-stream`.
//
// How a download is answered: `X-Content-Type-Options: nosniff` and a sandboxing
// `Content-Security-Policy` always; `Content-Disposition: inline` only for the images of
// `INLINE_IMAGE_TYPES` (never SVG), `attachment` for everything else, so that no HTML, SVG, XML or
// script file is ever shown as a page of the app's origin.
import { fileExtension, isInlineImage } from '@valmu/schema';

interface TypeEntry {
  mime: string;
  /** Signatures; the file must start with one of them (`null` bytes are wildcards). */
  magic?: readonly (readonly (number | null)[])[];
}

const ZIP = [[0x50, 0x4b, 0x03, 0x04], [0x50, 0x4b, 0x05, 0x06]] as const;
const OLE = [[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]] as const;
const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

/** Extension → type. Anything not here is `application/octet-stream`. */
const TYPES: Readonly<Record<string, TypeEntry>> = {
  png: { mime: 'image/png', magic: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]] },
  jpg: { mime: 'image/jpeg', magic: [[0xff, 0xd8, 0xff]] },
  jpeg: { mime: 'image/jpeg', magic: [[0xff, 0xd8, 0xff]] },
  gif: { mime: 'image/gif', magic: [ascii('GIF87a'), ascii('GIF89a')] },
  webp: { mime: 'image/webp', magic: [[...ascii('RIFF'), null, null, null, null, ...ascii('WEBP')]] },
  bmp: { mime: 'image/bmp', magic: [ascii('BM')] },
  svg: { mime: 'image/svg+xml' },
  pdf: { mime: 'application/pdf', magic: [ascii('%PDF-')] },
  zip: { mime: 'application/zip', magic: ZIP },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: ZIP },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: ZIP },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', magic: ZIP },
  doc: { mime: 'application/msword', magic: OLE },
  xls: { mime: 'application/vnd.ms-excel', magic: OLE },
  ppt: { mime: 'application/vnd.ms-powerpoint', magic: OLE },
  msg: { mime: 'application/vnd.ms-outlook', magic: OLE },
  txt: { mime: 'text/plain' },
  log: { mime: 'text/plain' },
  csv: { mime: 'text/csv' },
  md: { mime: 'text/markdown' },
  json: { mime: 'application/json' },
  xml: { mime: 'application/xml' },
  html: { mime: 'text/html' },
  htm: { mime: 'text/html' },
  js: { mime: 'text/javascript' },
  mp4: { mime: 'video/mp4' },
  dwg: { mime: 'image/vnd.dwg' },
};

export const OCTET_STREAM = 'application/octet-stream';

/** How many first bytes the type check reads. */
export const SIGNATURE_BYTES = 16;

function matches(head: Uint8Array, signature: readonly (number | null)[]): boolean {
  if (head.length < signature.length) return false;
  return signature.every((b, i) => b === null || head[i] === b);
}

/** The type of a file: the table entry of its extension, when its first bytes carry the type's signature. */
export function detectType(fileName: string, head: Uint8Array): string {
  const entry = TYPES[fileExtension(fileName)];
  if (!entry) return OCTET_STREAM;
  if (entry.magic && !entry.magic.some((m) => matches(head, m))) return OCTET_STREAM;
  return entry.mime;
}

/** `filename="…"` (ASCII, quotes and backslashes replaced) and `filename*=UTF-8''…` (RFC 6266). */
export function contentDisposition(kind: 'inline' | 'attachment', fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** The headers of a file answer. Inline only for the fixed image types, and only when not asked to download. */
export function contentHeaders(mime: string, fileName: string, size: number, download: boolean): Record<string, string> {
  const inline = isInlineImage(mime) && !download;
  return {
    'content-type': mime,
    'content-length': String(size),
    'content-disposition': contentDisposition(inline ? 'inline' : 'attachment', fileName),
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'cache-control': 'private, no-store',
  };
}

/** Extensions that the operating system would run rather than open; "open" refuses them (spec § 3.2 opens files, it never starts programs). */
const RUNNABLE = new Set([
  'exe', 'com', 'bat', 'cmd', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'msi', 'msp', 'scr', 'pif', 'lnk', 'url', 'hta', 'cpl', 'jar', 'reg', 'inf', 'scf', 'sh', 'appref-ms', 'application', 'msc', 'gadget', 'ws', 'psd1', 'library-ms', 'settingcontent-ms',
]);

export function isRunnable(fileName: string): boolean {
  return RUNNABLE.has(fileExtension(fileName));
}

/** The first bytes of a program or a script: a Windows program (`MZ`), a Linux program (ELF), or a script with `#!`. */
export function isRunnableContent(head: Uint8Array): boolean {
  const starts = (sig: number[]) => sig.every((b, i) => head[i] === b);
  return starts([0x4d, 0x5a]) || starts([0x7f, 0x45, 0x4c, 0x46]) || starts([0x23, 0x21]);
}
