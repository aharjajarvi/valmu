// The text of each page of a PDF that headless Chromium wrote (`page.pdf()`), for the print-layout
// tests of T-031 (spec § 12.5 "Print layouts"). A small reader of exactly what Chromium's PDF
// backend (Skia) writes: plain indirect objects (no object streams, no encryption), Flate-compressed
// content streams, Type0 fonts with a `ToUnicode` CMap, text shown with `Tj`, `TJ`, `'` and `"`.
// Anything else it meets is an error, never an empty page, so a change in Chromium's output fails
// the test instead of passing it. Not a general PDF reader; no dependency is added for it.
import { inflateSync } from 'node:zlib';

interface PdfObject {
  /** The object's text before its stream (latin1), usually a dictionary. */
  dict: string;
  /** The decoded stream, if the object has one. */
  stream: Buffer | null;
}

const OBJECT = /(\d+)\s+(\d+)\s+obj\b/g;

function readObjects(pdf: Buffer): Map<number, PdfObject> {
  const text = pdf.toString('latin1');
  const objects = new Map<number, PdfObject>();
  for (const match of text.matchAll(OBJECT)) {
    const id = Number(match[1]);
    const start = (match.index ?? 0) + match[0].length;
    const end = text.indexOf('endobj', start);
    if (end < 0) throw new Error(`pdf: object ${id} has no endobj`);
    const body = text.slice(start, end);
    const streamAt = body.search(/\bstream\r?\n/);
    if (streamAt < 0) {
      objects.set(id, { dict: body, stream: null });
      continue;
    }
    const dict = body.slice(0, streamAt);
    const dataStart = start + streamAt + (body.slice(streamAt).startsWith('stream\r\n') ? 8 : 7);
    const length = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
    if (!length) throw new Error(`pdf: object ${id} has a stream without a direct /Length`);
    let data = pdf.subarray(dataStart, dataStart + Number(length[1]));
    if (/\/Filter\s*\/FlateDecode/.test(dict)) data = inflateSync(data);
    else if (/\/Filter/.test(dict)) throw new Error(`pdf: object ${id} has an unknown filter`);
    objects.set(id, { dict, stream: data });
  }
  if (objects.size === 0) throw new Error('pdf: no objects');
  if ([...objects.values()].some((o) => /\/Type\s*\/ObjStm/.test(o.dict))) throw new Error('pdf: object streams are not read');
  return objects;
}

function get(objects: Map<number, PdfObject>, id: number): PdfObject {
  const o = objects.get(id);
  if (!o) throw new Error(`pdf: object ${id} is missing`);
  return o;
}

const ref = (s: string): number[] => [...s.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1]));

/** The text of the balanced `<< … >>` that starts at `at`. */
function dictAt(s: string, at: number): string {
  let depth = 0;
  for (let i = at; i < s.length - 1; i++) {
    if (s[i] === '<' && s[i + 1] === '<') {
      depth++;
      i++;
    } else if (s[i] === '>' && s[i + 1] === '>') {
      depth--;
      i++;
      if (depth === 0) return s.slice(at, i + 1);
    }
  }
  throw new Error('pdf: unbalanced dictionary');
}

/** The value of `/Key` in `dict`: a nested dictionary, an array or a reference, as text. */
function entry(dict: string, key: string): string | null {
  const m = new RegExp(`/${key}\\s*`).exec(dict);
  if (!m) return null;
  const at = (m.index ?? 0) + m[0].length;
  if (dict.startsWith('<<', at)) return dictAt(dict, at);
  if (dict[at] === '[') return dict.slice(at, dict.indexOf(']', at) + 1);
  const r = /^\d+\s+\d+\s+R/.exec(dict.slice(at));
  return r ? r[0] : null;
}

/** The dictionary that `value` is, or that it refers to. */
function resolveDict(objects: Map<number, PdfObject>, value: string): string {
  if (value.startsWith('<<')) return value;
  const [id] = ref(value);
  if (id === undefined) throw new Error(`pdf: not a dictionary: ${value}`);
  return get(objects, id).dict;
}

const hexBytes = (hex: string): number[] => {
  const clean = hex.replace(/\s+/g, '');
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 2) out.push(Number.parseInt(clean.slice(i, i + 2).padEnd(2, '0'), 16));
  return out;
};

const utf16 = (hex: string): string => {
  const bytes = hexBytes(hex);
  const units: number[] = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) units.push(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0));
  return String.fromCharCode(...units);
};

/** U+FFFD, the text of a glyph without a Unicode map. */
const REPLACEMENT = String.fromCodePoint(0xfffd);

interface Font {
  bytesPerCode: number;
  map: Map<number, string>;
  /** A font without a ToUnicode CMap (a colour emoji is drawn with one): its glyphs read as U+FFFD. */
  unmapped?: true;
}

function readCMap(cmap: string): Font {
  const map = new Map<number, string>();
  let bytesPerCode = 0;
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of (block[1] ?? '').matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      bytesPerCode = (m[1] ?? '').length / 2;
      map.set(Number.parseInt(m[1] ?? '', 16), utf16(m[2] ?? ''));
    }
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of (block[1] ?? '').matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]+>|\[[^\]]*\])/g)) {
      bytesPerCode = (m[1] ?? '').length / 2;
      const lo = Number.parseInt(m[1] ?? '', 16);
      const hi = Number.parseInt(m[2] ?? '', 16);
      const dst = m[3] ?? '';
      if (dst.startsWith('[')) {
        const list = [...dst.matchAll(/<([0-9A-Fa-f]+)>/g)].map((x) => utf16(x[1] ?? ''));
        for (let c = lo; c <= hi; c++) map.set(c, list[c - lo] ?? '');
      } else {
        const base = utf16(dst.slice(1, -1));
        for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - lo)));
      }
    }
  }
  if (map.size === 0) throw new Error('pdf: a ToUnicode CMap without mappings');
  return { bytesPerCode, map };
}

function decode(font: Font, bytes: number[]): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += font.bytesPerCode) {
    let code = 0;
    for (let k = 0; k < font.bytesPerCode; k++) code = (code << 8) | (bytes[i + k] ?? 0);
    const text = font.unmapped ? REPLACEMENT : font.map.get(code);
    if (text === undefined) throw new Error(`pdf: glyph code ${code} has no Unicode mapping`);
    out += text;
  }
  return out;
}

/** The bytes of a literal string `( … )` starting at `at`, and the index after it. */
function literal(s: string, at: number): { bytes: number[]; end: number } {
  const bytes: number[] = [];
  let depth = 0;
  for (let i = at; i < s.length; i++) {
    const c = s[i] ?? '';
    if (c === '\\') {
      const n = s[i + 1] ?? '';
      const oct = /^[0-7]{1,3}/.exec(s.slice(i + 1));
      if (oct) {
        bytes.push(Number.parseInt(oct[0], 8));
        i += oct[0].length;
      } else {
        const esc: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };
        bytes.push(esc[n] ?? n.charCodeAt(0));
        i++;
      }
      continue;
    }
    if (c === '(') {
      depth++;
      if (depth === 1) continue;
    }
    if (c === ')') {
      depth--;
      if (depth === 0) return { bytes, end: i + 1 };
    }
    bytes.push(c.charCodeAt(0));
  }
  throw new Error('pdf: unterminated string');
}

/** The text a content stream shows; each text object (`BT … ET`) on its own line. */
function showText(content: string, fonts: Map<string, Font>): string {
  let out = '';
  let font: Font | null = null;
  const operands: (string | number[] | (string | number[])[])[] = [];
  const show = (bytes: number[]) => {
    if (!font) throw new Error('pdf: text shown before a font was set');
    out += decode(font, bytes);
  };
  let i = 0;
  while (i < content.length) {
    const c = content[i] ?? '';
    if (/\s/.test(c)) {
      i++;
    } else if (c === '%') {
      i = content.indexOf('\n', i);
      if (i < 0) break;
    } else if (c === '(') {
      const { bytes, end } = literal(content, i);
      operands.push(bytes);
      i = end;
    } else if (c === '<' && content[i + 1] !== '<') {
      const end = content.indexOf('>', i);
      operands.push(hexBytes(content.slice(i + 1, end)));
      i = end + 1;
    } else if (c === '[') {
      const items: (string | number[])[] = [];
      i++;
      while (i < content.length && content[i] !== ']') {
        const d = content[i] ?? '';
        if (d === '(') {
          const { bytes, end } = literal(content, i);
          items.push(bytes);
          i = end;
        } else if (d === '<') {
          const end = content.indexOf('>', i);
          items.push(hexBytes(content.slice(i + 1, end)));
          i = end + 1;
        } else {
          const m = /^[^\s()<>[\]]+/.exec(content.slice(i));
          if (m) {
            items.push(m[0]);
            i += m[0].length;
          } else i++;
        }
      }
      operands.push(items);
      i++;
    } else if (c === '<' || c === '>') {
      // An inline dictionary (marked content properties): skipped.
      i += 2;
    } else {
      const m = /^[^\s()<>[\]/%]+|^\/[^\s()<>[\]/%]*/.exec(content.slice(i));
      const word = m ? m[0] : c;
      i += word.length || 1;
      if (word.startsWith('/') || /^[-+.\d]/.test(word)) {
        operands.push(word);
        continue;
      }
      switch (word) {
        case 'Tf': {
          const name = operands.at(-2);
          if (typeof name !== 'string') throw new Error('pdf: Tf without a font name');
          const f = fonts.get(name.slice(1));
          if (!f) throw new Error(`pdf: font ${name} is not in the page's resources`);
          font = f;
          break;
        }
        case 'Tj':
        case "'":
        case '"': {
          const s = operands.at(-1);
          if (Array.isArray(s) && s.every((x) => typeof x === 'number')) show(s as number[]);
          break;
        }
        case 'TJ': {
          const arr = operands.at(-1);
          if (Array.isArray(arr)) for (const item of arr) if (Array.isArray(item)) show(item);
          break;
        }
        case 'ET':
          out += '\n';
          break;
        default:
          break;
      }
      operands.length = 0;
    }
  }
  return out;
}

function pageIds(objects: Map<number, PdfObject>, node: number): number[] {
  const dict = get(objects, node).dict;
  if (/\/Type\s*\/Pages\b/.test(dict)) return ref(entry(dict, 'Kids') ?? '').flatMap((kid) => pageIds(objects, kid));
  if (/\/Type\s*\/Page\b/.test(dict)) return [node];
  throw new Error(`pdf: object ${node} is neither a page nor a page tree node`);
}

export interface PdfPage {
  /** The text the page shows; each text object on its own line. */
  text: string;
  /** The page size from its `/MediaBox`, in points (1/72 inch). */
  width: number;
  height: number;
}

/** The pages, in page order. */
export function pdfPages(pdf: Buffer): PdfPage[] {
  const objects = readObjects(pdf);
  const catalog = [...objects.values()].find((o) => /\/Type\s*\/Catalog\b/.test(o.dict));
  if (!catalog) throw new Error('pdf: no catalog');
  const [root] = ref(entry(catalog.dict, 'Pages') ?? '');
  if (root === undefined) throw new Error('pdf: the catalog has no page tree');
  return pageIds(objects, root).map((id) => {
    const page = get(objects, id).dict;
    const box = /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(page);
    if (!box) throw new Error(`pdf: page ${id} has no /MediaBox of its own`);
    const [x0, y0, x1, y1] = box.slice(1).map(Number) as [number, number, number, number];
    const resources = resolveDict(objects, entry(page, 'Resources') ?? '<<>>');
    const fontDict = entry(resources, 'Font');
    const fonts = new Map<string, Font>();
    if (fontDict) {
      const dict = resolveDict(objects, fontDict);
      for (const m of dict.matchAll(/\/([^\s/<>[\]]+)\s+(\d+)\s+\d+\s+R/g)) {
        const fontObject = get(objects, Number(m[2])).dict;
        const toUnicode = entry(fontObject, 'ToUnicode');
        const [cmapId] = ref(toUnicode ?? '');
        if (cmapId === undefined) {
          fonts.set(m[1] ?? '', { bytesPerCode: 1, map: new Map(), unmapped: true });
          continue;
        }
        const stream = get(objects, cmapId).stream;
        if (!stream) throw new Error(`pdf: the CMap of font ${m[1]} has no stream`);
        fonts.set(m[1] ?? '', readCMap(stream.toString('latin1')));
      }
    }
    const contents = ref(entry(page, 'Contents') ?? '');
    const text = contents
      .map((cid) => {
        const stream = get(objects, cid).stream;
        if (!stream) throw new Error(`pdf: content ${cid} has no stream`);
        return showText(stream.toString('latin1'), fonts);
      })
      .join('\n');
    return { text, width: x1 - x0, height: y1 - y0 };
  });
}

/** Text without white space, for comparing what Chromium placed glyph by glyph. */
export const squeeze = (s: string): string => s.replace(/\s+/g, '');
