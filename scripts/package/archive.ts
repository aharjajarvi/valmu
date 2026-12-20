// Zip and tar.gz, written and read with Node's own zlib (no dependency, `T-018`).
// The package command writes the Windows zip and the Linux tarball with these, so the result is the
// same on every build machine and the Linux tarball keeps the executable bit of `runtime/node`,
// which a tarball made on Windows would lose. The readers take single files out of the Node.js
// distribution archives.
import { crc32, deflateRawSync, gunzipSync, gzipSync, inflateRawSync } from 'node:zlib';

export interface ArchiveEntry {
  /** Path inside the archive, with `/` separators. A directory ends with `/` and has no data. */
  name: string;
  data?: Buffer;
  /** Unix permission bits; default 0o644 for a file and 0o755 for a directory. */
  mode?: number;
}

const DIR_MODE = 0o755;
const FILE_MODE = 0o644;

function checkName(name: string): void {
  if (name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')) {
    throw new Error(`unsafe archive path: ${name}`);
  }
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

/**
 * A zip file. `unix: true` records the Unix permission bits ("version made by" Unix);
 * otherwise the entries are plain DOS entries, as Windows Explorer writes them.
 */
export function writeZip(entries: readonly ArchiveEntry[], mtime: Date, options: { unix?: boolean } = {}): Buffer {
  const { time, date } = dosDateTime(mtime);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  if (entries.length > 0xffff) throw new Error('too many entries for a zip without Zip64');
  for (const entry of entries) {
    checkName(entry.name);
    const isDir = entry.name.endsWith('/');
    const raw = isDir ? Buffer.alloc(0) : (entry.data ?? Buffer.alloc(0));
    const deflated = raw.length > 0 ? deflateRawSync(raw, { level: 9 }) : raw;
    const useDeflate = deflated.length < raw.length;
    const body = useDeflate ? deflated : raw;
    const crc = crc32(raw);
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const mode = entry.mode ?? (isDir ? DIR_MODE : FILE_MODE);
    if (offset + 30 + nameBuf.length + body.length > 0xffffffff) throw new Error('zip larger than 4 GB');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(useDeflate ? 8 : 0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(options.unix ? (3 << 8) | 20 : 20, 4); // version made by
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(useDeflate ? 8 : 0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attributes
    const dosAttr = isDir ? 0x10 : 0;
    const unixAttr = options.unix ? ((isDir ? 0o040000 : 0o100000) | mode) << 16 : 0;
    central.writeUInt32LE((unixAttr | dosAttr) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

export interface ReadEntry {
  name: string;
  data: Buffer;
  /** Unix permission bits when the archive recorded them. */
  mode: number | undefined;
}

/** Reads the entries of a zip file; `wanted` limits the result to these names. CRC-checked. */
export function readZip(zip: Buffer, wanted?: ReadonlySet<string>): ReadEntry[] {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip file: no end of central directory');
  let count = zip.readUInt16LE(eocd + 10);
  let pos = zip.readUInt32LE(eocd + 16);
  if (count === 0xffff || pos === 0xffffffff) {
    // Zip64 (the Node.js distribution zip): read the Zip64 end record through its locator.
    const locator = eocd - 20;
    if (zip.readUInt32LE(locator) !== 0x07064b50) throw new Error('Zip64 locator missing');
    const end64 = Number(zip.readBigUInt64LE(locator + 8));
    count = Number(zip.readBigUInt64LE(end64 + 32));
    pos = Number(zip.readBigUInt64LE(end64 + 48));
  }
  const out: ReadEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(pos) !== 0x02014b50) throw new Error('bad central directory entry');
    const madeBy = zip.readUInt16LE(pos + 4);
    const method = zip.readUInt16LE(pos + 10);
    const crc = zip.readUInt32LE(pos + 16);
    let compressed = zip.readUInt32LE(pos + 20);
    let size = zip.readUInt32LE(pos + 24);
    const nameLen = zip.readUInt16LE(pos + 28);
    const extraLen = zip.readUInt16LE(pos + 30);
    const commentLen = zip.readUInt16LE(pos + 32);
    const external = zip.readUInt32LE(pos + 38);
    let localOffset = zip.readUInt32LE(pos + 42);
    const name = zip.toString('utf8', pos + 46, pos + 46 + nameLen);
    // Zip64 extra field: the 64-bit values of the fields that are 0xffffffff, in this order.
    let e = pos + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = zip.readUInt16LE(e);
      const len = zip.readUInt16LE(e + 2);
      if (id === 0x0001) {
        let p = e + 4;
        if (size === 0xffffffff) { size = Number(zip.readBigUInt64LE(p)); p += 8; }
        if (compressed === 0xffffffff) { compressed = Number(zip.readBigUInt64LE(p)); p += 8; }
        if (localOffset === 0xffffffff) { localOffset = Number(zip.readBigUInt64LE(p)); }
      }
      e += 4 + len;
    }
    pos = extraEnd + commentLen;
    if (wanted && !wanted.has(name)) continue;
    if (zip.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
    const dataStart = localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
    const body = zip.subarray(dataStart, dataStart + compressed);
    let data: Buffer;
    if (method === 0) data = Buffer.from(body);
    else if (method === 8) data = inflateRawSync(body);
    else throw new Error(`unsupported compression method ${method} for ${name}`);
    if (data.length !== size || crc32(data) !== crc) throw new Error(`CRC or size mismatch for ${name}`);
    const mode = madeBy >> 8 === 3 ? (external >>> 16) & 0o7777 : undefined;
    out.push({ name, data, mode });
  }
  return out;
}

function octal(value: number, width: number): string {
  return `${value.toString(8).padStart(width - 1, '0')}\0`;
}

function tarHeader(name: string, size: number, mode: number, type: '0' | '5', mtime: Date): Buffer {
  const h = Buffer.alloc(512);
  let prefix = '';
  let base = name;
  if (Buffer.byteLength(name) > 100) {
    // ustar: split at a `/` so that the name part fits 100 bytes and the prefix 155.
    let split = name.indexOf('/');
    while (split > 0 && Buffer.byteLength(name.slice(split + 1)) > 100) split = name.indexOf('/', split + 1);
    if (split <= 0 || split === name.length - 1 || Buffer.byteLength(name.slice(0, split)) > 155) {
      throw new Error(`path too long for ustar: ${name}`);
    }
    prefix = name.slice(0, split);
    base = name.slice(split + 1);
  }
  h.write(base, 0, 100, 'utf8');
  h.write(octal(mode, 8), 100, 8, 'ascii');
  h.write(octal(0, 8), 108, 8, 'ascii'); // uid
  h.write(octal(0, 8), 116, 8, 'ascii'); // gid
  h.write(octal(size, 12), 124, 12, 'ascii');
  h.write(octal(Math.floor(mtime.getTime() / 1000), 12), 136, 12, 'ascii');
  h.write('        ', 148, 8, 'ascii'); // checksum placeholder
  h.write(type, 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  h.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const byte of h) sum += byte;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return h;
}

/** A gzip-compressed ustar archive with the given permission bits, owner 0:0. */
export function writeTarGz(entries: readonly ArchiveEntry[], mtime: Date): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    checkName(entry.name);
    const isDir = entry.name.endsWith('/');
    const data = isDir ? Buffer.alloc(0) : (entry.data ?? Buffer.alloc(0));
    parts.push(tarHeader(entry.name, data.length, entry.mode ?? (isDir ? DIR_MODE : FILE_MODE), isDir ? '5' : '0', mtime));
    if (data.length > 0) {
      parts.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad) parts.push(Buffer.alloc(pad));
    }
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts), { level: 9 });
}

function cString(buf: Buffer, start: number, length: number): string {
  const slice = buf.subarray(start, start + length);
  const zero = slice.indexOf(0);
  return slice.toString('utf8', 0, zero < 0 ? slice.length : zero);
}

/** Reads a tar.gz (ustar, GNU long names and pax path records); `wanted` limits the result. */
export function readTarGz(archive: Buffer, wanted?: ReadonlySet<string>): ReadEntry[] {
  const tar = gunzipSync(archive);
  const out: ReadEntry[] = [];
  let pos = 0;
  let longName: string | undefined;
  while (pos + 512 <= tar.length) {
    const h = tar.subarray(pos, pos + 512);
    if (h.every((b) => b === 0)) break;
    const size = Number.parseInt(cString(h, 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] ?? 48);
    const prefix = cString(h, 345, 155);
    const base = cString(h, 0, 100);
    const name = longName ?? (prefix ? `${prefix}/${base}` : base);
    const data = tar.subarray(pos + 512, pos + 512 + size);
    pos += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') {
      longName = cString(data, 0, data.length);
      continue;
    }
    if (type === 'x') {
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString('utf8'));
      longName = m?.[1];
      continue;
    }
    longName = undefined;
    if (type === 'g') continue;
    if ((type === '0' || type === '\0') && (!wanted || wanted.has(name))) {
      out.push({ name, data: Buffer.from(data), mode: Number.parseInt(cString(h, 100, 8).trim() || '0', 8) & 0o7777 });
    }
  }
  return out;
}
