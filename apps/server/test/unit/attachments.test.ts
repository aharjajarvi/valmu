// The attachment store and the content types (task T-016; spec § 11 "Attachments"): an upload is
// written to a temporary name and renamed to its SHA-256 only when it is complete; a failed or
// refused upload leaves nothing; the type comes from the table and the first bytes, never from the
// client; inline display is for the fixed image types only. Files are written only into a temporary
// folder of this test, removed afterwards.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { contentDisposition, contentHeaders, detectType, isRunnable, isRunnableContent } from '../../src/attachments/content-types.ts';
import { fileStream, storeUpload, UPLOAD_PREFIX } from '../../src/attachments/store.ts';

const folders: string[] = [];
afterEach(() => {
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true });
});

function folder(): string {
  const f = mkdtempSync(path.join(tmpdir(), 'valmu-test-store-'));
  folders.push(f);
  return f;
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** A body whose chunks the test hands over one by one. */
function controlledBody() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return { stream, push: (b: Buffer) => controller.enqueue(new Uint8Array(b)), end: () => controller.close(), fail: () => controller.error(new Error('yhteys katkesi')) };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('storeUpload: a temporary name first, then the SHA-256', () => {
  it('while the body is still arriving only a temporary file exists; when it ends, the file has its hash as its name', async () => {
    const dir = folder();
    const body = controlledBody();
    const stored = storeUpload(dir, body.stream, 1000, 16);
    body.push(PNG.subarray(0, 30));
    await tick();
    const during = readdirSync(dir);
    expect(during).toHaveLength(1);
    expect(during[0]).toMatch(new RegExp(`^\\${UPLOAD_PREFIX}[0-9a-f]{24}\\.tmp$`));
    body.push(PNG.subarray(30));
    body.end();
    const result = await stored;
    const hash = createHash('sha256').update(PNG).digest('hex');
    expect(result).toMatchObject({ sha256: hash, size: PNG.length, created: true });
    expect(Buffer.from(result.head)).toEqual(PNG.subarray(0, 16));
    expect(readdirSync(dir)).toEqual([hash]);
    expect(readFileSync(path.join(dir, hash))).toEqual(PNG);
    // The same bytes again: stored once, the second upload's temporary file removed.
    const again = controlledBody();
    const second = storeUpload(dir, again.stream, 1000, 16);
    again.push(PNG);
    again.end();
    expect(await second).toMatchObject({ sha256: hash, created: false });
    expect(readdirSync(dir)).toEqual([hash]);
  });

  it('a body that fails or passes the limit leaves no file at all', async () => {
    const dir = folder();
    const broken = controlledBody();
    const failing = storeUpload(dir, broken.stream, 1000, 16);
    broken.push(Buffer.alloc(100, 1));
    await tick();
    broken.fail();
    await expect(failing).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);

    const big = controlledBody();
    const refused = storeUpload(dir, big.stream, 150, 16);
    big.push(Buffer.alloc(100, 2));
    big.push(Buffer.alloc(100, 3));
    await expect(refused).rejects.toMatchObject({ code: 'file-too-large' });
    expect(readdirSync(dir)).toEqual([]);
    expect(existsSync(path.join(dir, createHash('sha256').update(Buffer.alloc(100, 2)).digest('hex')))).toBe(false);
  });
});

describe('content types from the table and the first bytes', () => {
  it.each([
    ['kuva.png', PNG, 'image/png'],
    ['KUVA.PNG', PNG, 'image/png'],
    ['kuva.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'],
    ['kuva.gif', Buffer.from('GIF89a'), 'image/gif'],
    ['kuva.webp', Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8 '), 'image/webp'],
    ['raportti.pdf', Buffer.from('%PDF-1.7'), 'application/pdf'],
    ['taulukko.xlsx', Buffer.from([0x50, 0x4b, 0x03, 0x04]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['muistio.txt', Buffer.from('teksti'), 'text/plain'],
    ['kuva.svg', Buffer.from('<svg/>'), 'image/svg+xml'],
    // The bytes are not what the extension says.
    ['valekuva.png', Buffer.from('<html>'), 'application/octet-stream'],
    ['vale.pdf', Buffer.from('<script>'), 'application/octet-stream'],
    ['lyhyt.png', Buffer.from([0x89, 0x50]), 'application/octet-stream'],
    ['tuntematon.qqq', Buffer.from('x'), 'application/octet-stream'],
    ['ei-päätettä', Buffer.from('x'), 'application/octet-stream'],
  ])('%s', (name, head, mime) => {
    expect(detectType(name, new Uint8Array(head))).toBe(mime);
  });

  it('inline only for the fixed image types and never when a download is asked; every answer has nosniff and a sandbox', () => {
    expect(contentHeaders('image/png', 'a.png', 70, false)['content-disposition']).toMatch(/^inline; /);
    expect(contentHeaders('image/png', 'a.png', 70, true)['content-disposition']).toMatch(/^attachment; /);
    for (const mime of ['image/svg+xml', 'text/html', 'application/xml', 'text/javascript', 'application/pdf', 'application/octet-stream', 'text/plain']) {
      const h = contentHeaders(mime, 'x', 1, false);
      expect(h['content-disposition'], mime).toMatch(/^attachment; /);
      expect(h['x-content-type-options'], mime).toBe('nosniff');
      expect(h['content-security-policy'], mime).toBe("default-src 'none'; sandbox");
      expect(h['content-type'], mime).toBe(mime);
    }
  });

  it('the file name of a download is quoted safely and given in UTF-8', () => {
    expect(contentDisposition('attachment', 'Kuva "åäö" 100%.png')).toBe(`attachment; filename="Kuva _____ 100_.png"; filename*=UTF-8''Kuva%20%22%C3%A5%C3%A4%C3%B6%22%20100%25.png`);
    expect(contentDisposition('inline', "a'b(c).png")).toBe(`inline; filename="a'b(c).png"; filename*=UTF-8''a%27b%28c%29.png`);
  });

  it('a file the operating system would run is not opened', () => {
    for (const name of ['a.exe', 'A.CMD', 'b.bat', 'c.ps1', 'd.lnk', 'e.js', 'f.msi', 'g.vbs', 'h.url', 'i.hta']) expect(isRunnable(name), name).toBe(true);
    for (const name of ['a.pdf', 'b.xlsx', 'c.png', 'd.txt', 'ilman']) expect(isRunnable(name), name).toBe(false);
    for (const name of ['raportti.pdf.exe', 'x.SCR', 'y.com', 'z.hta', 'w.msi', 'v.ps1', 'u.bat']) expect(isRunnable(name), name).toBe(true);
    for (const head of [Buffer.from('MZ\u0090'), Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from('#!/bin/sh')]) expect(isRunnableContent(new Uint8Array(head))).toBe(true);
    for (const head of [Buffer.from('%PDF-1.7'), Buffer.from('M'), Buffer.from(''), Buffer.from('teksti')]) expect(isRunnableContent(new Uint8Array(head))).toBe(false);
  });
});

describe('T-018 W1: a download stream holds the file only while it is read', () => {
  // On Windows a folder cannot be renamed while a file in it is open (`EPERM`); elsewhere the rename
  // always works, and only the byte checks of this test say something.
  const setUp = () => {
    const root = folder();
    const a = path.join(root, 'kansio åäö');
    const b = path.join(root, 'siirretty');
    mkdirSync(a);
    const file = path.join(a, 'iso.pdf');
    const bytes = Buffer.alloc(200 * 1024 + 7, 0x61);
    writeFileSync(file, bytes);
    const moveAndBack = () => {
      renameSync(a, b);
      renameSync(b, a);
    };
    return { file, bytes, moveAndBack };
  };

  it('opens nothing before the first read, and has closed the file when the reader gets the last bytes', async () => {
    const { file, bytes, moveAndBack } = setUp();
    const stream = fileStream(file, bytes.length);
    moveAndBack();
    const reader = stream.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      total += value.byteLength;
      // The last bytes are here: the file must already be closed.
      if (total === bytes.length) moveAndBack();
    }
    expect(Buffer.concat(chunks).equals(bytes)).toBe(true);
    expect(chunks.length).toBeGreaterThan(1);
  });

  it('holds the file while a read is unfinished, and closes it when the reader cancels', async () => {
    const { file, bytes, moveAndBack } = setUp();
    const reader = fileStream(file, bytes.length).getReader();
    const first = await reader.read();
    expect(first.value?.byteLength).toBeGreaterThan(0);
    if (process.platform === 'win32') expect(moveAndBack).toThrow(/EPERM/);
    await reader.cancel();
    moveAndBack();
  });

  it('stops at the announced size, and ends early when the file got shorter', async () => {
    const { file, bytes } = setUp();
    const read = async (size: number) => Buffer.from(await new Response(fileStream(file, size)).arrayBuffer());
    expect((await read(10)).equals(bytes.subarray(0, 10))).toBe(true);
    expect((await read(bytes.length + 50)).length).toBe(bytes.length);
    expect((await read(0)).length).toBe(0);
  });
});
