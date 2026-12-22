// Attachments and file roots over HTTP (task T-016 C1, C2, C4, C6 and the guards of its brief; spec
// § 3 "Attachments", § 3.2 "Paths", § 11 "Attachments: 100 MB per file … stored once (by sha256)",
// § 12.3, § 12.5 "Platforms": spaces, åäö, long paths, case differences, relocated file roots).
// Trap T1: the path test uses `..`, absolute paths, drive letters, UNC paths, reserved Windows names
// and alternate data streams. Trap T2: every file root points into the isolated instance's own
// temporary data directory. Seeded: SEED_ATTACHMENTS.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  type ApiErrorBody,
  type Attachment,
  AttachmentResponse,
  FILE_NAME_HEADER,
  FileListResponse,
  FileRootListResponse,
  NoteListResponse,
  RestoreResponse,
  TaskListResponse,
  TOKEN_HEADER,
  TrashListResponse,
  TreeResponse,
  WorkspaceListResponse,
} from '@valmu/schema';
import {
  isErrorLine,
  type IsolatedInstance,
  rawRequest,
  readLogFiles,
  SEED_ATTACHMENTS,
  SEED_ITEMS,
  SEED_NOTES,
  SEED_PDF,
  SEED_PNG,
  SEED_TASKS,
  startIsolatedInstance,
  waitForAttachmentHash,
  WORKSPACE_NAMES,
} from '@valmu/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { contentDisposition } from '../../src/attachments/content-types.ts';
import { checkInvariants } from '../../src/db/invariants.ts';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

interface Ctx {
  instance: IsolatedInstance;
  /** The seeded workspace `Työ` (every feature on). */
  w: string;
  /** Its folder in the data directory. */
  dir: string;
  /** The workspace `Toiminimi` (no optional feature). */
  other: string;
  covec: string;
  /** The newest log entry of Covec-linja. */
  log: string;
  /** The task `SEED_TASKS.install`. */
  install: string;
}

async function setup(options: Parameters<typeof startIsolatedInstance>[0] = {}): Promise<Ctx> {
  const instance = await startIsolatedInstance({ workspaces: 2, ...options });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const workspace = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
  const other = list.find((x) => x.id !== workspace?.id)?.id;
  if (!workspace || !other) throw new Error('workspaces');
  const w = workspace.id;
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body);
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id ?? '';
  const logs = NoteListResponse.parse((await call(instance, 'GET', `/api/w/${w}/notes?containerId=${covec}&type=log`)).body).notes;
  const log = logs.find((n) => n.title === SEED_NOTES.logNewest)?.id ?? '';
  const tasks = TaskListResponse.parse((await call(instance, 'GET', `/api/w/${w}/tasks?containerId=${covec}`)).body).tasks;
  const install = tasks.find((t) => t.title === SEED_TASKS.install)?.id ?? '';
  return { instance, w, dir: workspace.dir, other, covec, log, install };
}

const base = (ctx: Ctx, w = ctx.w) => `/api/w/${w}`;
const filesDir = (ctx: Ctx) => path.join(ctx.instance.dataDir, ctx.dir, 'files');
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

/** Uploads bytes as `name` (percent-encoded in the header, as the client sends it). */
async function upload(ctx: Ctx, owner: string, name: string, bytes: Buffer | string, headers: Record<string, string> = {}) {
  const res = await ctx.instance.api(`${base(ctx)}/attachments?owner=${owner}`, {
    method: 'POST',
    headers: { [FILE_NAME_HEADER]: encodeURIComponent(name), 'content-type': 'application/octet-stream', ...headers },
    body: typeof bytes === 'string' ? bytes : new Uint8Array(bytes),
  });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) as { attachment: Attachment } & ApiErrorBody };
}

async function uploaded(ctx: Ctx, owner: string, name: string, bytes: Buffer | string): Promise<Attachment> {
  const r = await upload(ctx, owner, name, bytes);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return AttachmentResponse.parse(r.body).attachment;
}

async function content(ctx: Ctx, id: string, query = '') {
  const res = await ctx.instance.api(`${base(ctx)}/attachments/${id}/content${query}`);
  return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) };
}

/** Every file of the data directory, relative, with `/`. */
function allFiles(dir: string, root = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? allFiles(full, root) : [path.relative(root, full).split(path.sep).join('/')];
  });
}

/** The invariants of the workspace file, read directly (the cached result of the start does not see later writes). */
function invariants(ctx: Ctx) {
  const db = new Database(path.join(ctx.instance.dataDir, ctx.dir, 'data.db'), { readonly: true });
  try {
    return checkInvariants({ kind: 'workspace', db, dataDir: ctx.instance.dataDir, workspaceDir: ctx.dir }).violations;
  } finally {
    db.close();
  }
}

/** A folder link: a junction on Windows (no privilege needed), a symbolic link elsewhere. */
function folderLink(target: string, at: string): void {
  symlinkSync(target, at, 'junction');
}

describe('C1: the same file attached twice is stored once (spec § 11)', () => {
  it('two uploads of the same bytes, under two names and owners, are two rows and one file named by its SHA-256', async () => {
    const ctx = await setup();
    const bytes = Buffer.from('Mittaus 1;2;3\nÅÄÖ\n', 'utf8');
    const a = await uploaded(ctx, `note:${ctx.log}`, 'mittaus.csv', bytes);
    const b = await uploaded(ctx, `container:${ctx.covec}`, 'toinen nimi.csv', bytes);
    expect(a.id).not.toBe(b.id);
    expect([a.sha256, b.sha256]).toEqual([sha(bytes), sha(bytes)]);
    expect([a.storage, a.size, a.mime]).toEqual(['copy', bytes.length, 'text/csv']);
    const stored = readdirSync(filesDir(ctx)).filter((f) => f === sha(bytes));
    expect(stored).toEqual([sha(bytes)]);
    expect(readFileSync(path.join(filesDir(ctx), sha(bytes)))).toEqual(bytes);
    // The seed's two rows of one PNG are one file too.
    expect(existsSync(path.join(filesDir(ctx), sha(SEED_PNG)))).toBe(true);
    // Downloads give the bytes back, byte for byte.
    expect((await content(ctx, a.id)).bytes).toEqual(bytes);
    expect((await content(ctx, b.id)).bytes).toEqual(bytes);
    expect(invariants(ctx)).toEqual([]);
  });
});

describe('C2, T1: a file name from the user never becomes a path', () => {
  const NAMES: [given: string, stored: string][] = [
    ['../../evil.txt', 'evil.txt'],
    ['..\\..\\evil.txt', 'evil.txt'],
    ['/etc/evil.txt', 'evil.txt'],
    ['C:\\Windows\\evil.txt', 'evil.txt'],
    ['C:evil.txt', 'C_evil.txt'],
    ['\\\\palvelin\\jako\\evil.txt', 'evil.txt'],
    ['\\\\?\\C:\\evil.txt', 'evil.txt'],
    ['CON', '_CON'],
    ['nul.txt', '_nul.txt'],
    ['COM1.log', '_COM1.log'],
    ['lpt9', '_lpt9'],
    ['a.txt:salainen', 'a.txt_salainen'],
    ['a.txt::$DATA', 'a.txt__$DATA'],
    ['..', 'file'],
    ['.', 'file'],
    ['raportti. ', 'raportti'],
    ['ri\u0000vi\u001f.txt', 'ri_vi_.txt'],
    ['<>|?*".txt', '______.txt'],
    // Unicode: a decomposed ä (a + combining diaeresis) is stored composed (NFC).
    ['a\u0308iti.txt', '\u00e4iti.txt'],
  ];

  it('stores each name as a safe display name, and every file in the attachment folder is named by its SHA-256', async () => {
    const ctx = await setup();
    const before = new Set(allFiles(ctx.instance.dataDir));
    const outside = path.resolve(ctx.instance.dataDir, '..');
    const outsideBefore = new Set(readdirSync(outside));
    for (const [given, stored] of NAMES) {
      const a = await uploaded(ctx, `container:${ctx.covec}`, given, `sisältö: ${given}`);
      expect(a.filename, JSON.stringify(given)).toBe(stored);
    }
    // Nothing was written outside the attachment folder (the data directory is scanned), and no file there has a name from the user.
    const added = allFiles(ctx.instance.dataDir).filter((f) => !before.has(f) && !f.startsWith('logs/'));
    expect(added.length).toBeGreaterThan(0);
    for (const f of added) expect(f, f).toMatch(new RegExp(`^${ctx.dir}/files/[0-9a-f]{64}$`));
    expect(readdirSync(outside).filter((n) => !outsideBefore.has(n) && /evil/i.test(n))).toEqual([]);
    expect(existsSync(path.join(ctx.instance.dataDir, 'evil.txt'))).toBe(false);
    expect(existsSync(path.join(ctx.instance.dataDir, ctx.dir, 'evil.txt'))).toBe(false);
    expect(invariants(ctx)).toEqual([]);
  });

  it('refuses an upload without a name, or a name that is not percent-encoded UTF-8', async () => {
    const ctx = await setup();
    const res = await ctx.instance.api(`${base(ctx)}/attachments?owner=container:${ctx.covec}`, { method: 'POST', body: 'x' });
    expect(res.status).toBe(400);
    const bad = await ctx.instance.api(`${base(ctx)}/attachments?owner=container:${ctx.covec}`, { method: 'POST', headers: { [FILE_NAME_HEADER]: '%E0%A4%A' }, body: 'x' });
    expect(bad.status).toBe(400);
  });

  it('a reference path with .., an absolute path, a drive letter, a UNC path, a reserved name or a stream is refused (T1)', async () => {
    const ctx = await setup();
    const root = path.join(ctx.instance.dataDir, 'juuri');
    mkdirSync(path.join(root, 'kansio'), { recursive: true });
    writeFileSync(path.join(root, 'kansio', 'ok.txt'), 'ok');
    expect((await call(ctx.instance, 'PUT', `${base(ctx)}/file-roots/juuri`, { path: root })).status).toBe(200);
    const owner = { entity: 'container', id: ctx.covec };
    for (const p of [
      '../install-token',
      'kansio/../../install-token',
      '..\\install-token',
      '/etc/passwd',
      '\\Windows\\win.ini',
      `${ctx.instance.dataDir}/install-token`,
      'C:\\Windows\\win.ini',
      'C:install-token',
      '\\\\palvelin\\jako\\x.txt',
      '//palvelin/jako/x.txt',
      'kansio/CON',
      'kansio/aux.txt',
      'kansio/ok.txt:salainen',
      'kansio//ok.txt',
      'kansio/./ok.txt',
      'kansio/ok.txt.',
    ]) {
      const r = await call<ApiErrorBody>(ctx.instance, 'POST', `${base(ctx)}/attachments/reference`, { owner, root: 'juuri', path: p });
      expect([r.status, r.body.error], p).toEqual([400, 'invalid-input']);
    }
    // The rules overlap (a `..` also ends in a dot, a leading `/` also makes an empty part, a drive's `:` is
    // also a reserved character); the reason names the rule that is meant, so removing one rule fails here.
    for (const [p, reason] of [
      ['../install-token', 'dot-part'],
      ['kansio/..', 'dot-part'],
      ['/etc/passwd', 'absolute'],
      ['\\\\palvelin\\jako\\x.txt', 'absolute'],
      ['C:\\Windows\\win.ini', 'drive'],
      ['c:install-token', 'drive'],
    ] as const) {
      const r = await call<ApiErrorBody>(ctx.instance, 'POST', `${base(ctx)}/attachments/reference`, { owner, root: 'juuri', path: p });
      expect([r.status, r.body.message.match(/refused \(([a-z-]+)\)/)?.[1]], p).toEqual([400, reason]);
    }
    const ok = await call(ctx.instance, 'POST', `${base(ctx)}/attachments/reference`, { owner, root: 'juuri', path: 'kansio\\ok.txt' });
    expect(ok.status).toBe(201);
    expect(AttachmentResponse.parse(ok.body).attachment).toMatchObject({ path: 'kansio/ok.txt', filename: 'ok.txt', fileRoot: 'juuri', storage: 'reference', sha256: null, state: 'ok' });
  });
});

describe('a download never reads outside the attachment folder or a file root (junctions and links resolved, like D-041)', () => {
  it('a copy whose attachment folder is replaced by a junction to another folder is refused, and so is an upload into it', async () => {
    const ctx = await setup();
    const bytes = Buffer.from('oikea sisältö');
    const a = await uploaded(ctx, `note:${ctx.log}`, 'tieto.txt', bytes);
    expect((await content(ctx, a.id)).bytes).toEqual(bytes);
    // T-036: the start's background hash ends first; reading the folder replaced below, it would report its seeded files.
    await waitForAttachmentHash(ctx.instance);
    // Elsewhere in the data directory: a file with the same name (the hash) and other content.
    const elsewhere = path.join(ctx.instance.dataDir, 'muualla');
    mkdirSync(elsewhere);
    writeFileSync(path.join(elsewhere, sha(bytes)), 'SALAINEN');
    renameSync(filesDir(ctx), path.join(ctx.instance.dataDir, ctx.dir, 'files-oikea'));
    folderLink(elsewhere, filesDir(ctx));
    const r = await content(ctx, a.id);
    expect(r.status).toBe(409);
    expect(r.bytes.toString()).not.toContain('SALAINEN');
    expect(AttachmentResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/attachments/${a.id}`)).body).attachment.state).toBe('missing');
    // An upload is not written through the junction.
    const before = readdirSync(elsewhere);
    const up = await upload(ctx, `note:${ctx.log}`, 'uusi.txt', 'uusi');
    expect(up.status).toBe(409);
    expect(readdirSync(elsewhere)).toEqual(before);
  });

  it('a reference that reaches outside its root through a junction is refused, when it is added and when it is read', async () => {
    const ctx = await setup();
    const root = path.join(ctx.instance.dataDir, 'juuri');
    const outside = path.join(ctx.instance.dataDir, 'ulkona');
    mkdirSync(path.join(root, 'kansio'), { recursive: true });
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'salainen.txt'), 'SALAINEN');
    writeFileSync(path.join(root, 'kansio', 'julkinen.txt'), 'julkinen');
    folderLink(outside, path.join(root, 'linkki'));
    await call(ctx.instance, 'PUT', `${base(ctx)}/file-roots/juuri`, { path: root });
    const owner = { entity: 'container', id: ctx.covec };
    const added = await call<ApiErrorBody>(ctx.instance, 'POST', `${base(ctx)}/attachments/reference`, { owner, root: 'juuri', path: 'linkki/salainen.txt' });
    expect([added.status, added.body.error]).toEqual([409, 'file-missing']);
    // A reference that was inside, until its folder became a junction to the outside.
    const ok = AttachmentResponse.parse((await call(ctx.instance, 'POST', `${base(ctx)}/attachments/reference`, { owner, root: 'juuri', path: 'kansio/julkinen.txt' })).body).attachment;
    expect((await content(ctx, ok.id)).bytes.toString()).toBe('julkinen');
    rmSync(path.join(root, 'kansio'), { recursive: true });
    writeFileSync(path.join(outside, 'julkinen.txt'), 'SALAINEN');
    folderLink(outside, path.join(root, 'kansio'));
    const r = await content(ctx, ok.id);
    expect(r.status).toBe(409);
    expect(r.bytes.toString()).not.toContain('SALAINEN');
    expect(AttachmentResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/attachments/${ok.id}`)).body).attachment.state).toBe('outside');
  });

  it('a file root cannot be the data directory, a folder that contains it, a workspace folder or a missing folder', async () => {
    const ctx = await setup();
    const data = ctx.instance.dataDir;
    for (const p of [data, path.dirname(data), path.join(data, ctx.dir), path.join(data, ctx.dir, 'files'), path.join(data, 'ei-ole'), '.']) {
      const r = await call<ApiErrorBody>(ctx.instance, 'PUT', `${base(ctx)}/file-roots/juuri`, { path: p });
      expect([r.status, r.body.error], p).toEqual([400, 'invalid-input']);
    }
    const name = await call<ApiErrorBody>(ctx.instance, 'PUT', `${base(ctx)}/file-roots/Iso%20Nimi`, { path: data });
    expect(name.status).toBe(400);
  });
});

describe('downloads: the type comes from the server, and only fixed image types are shown inline', () => {
  it('an image is inline; HTML, SVG, XML, scripts and unknown types are attachments; every answer has nosniff and a sandbox', async () => {
    const ctx = await setup();
    const owner = `container:${ctx.covec}`;
    const cases: [name: string, bytes: Buffer | string, mime: string, disposition: 'inline' | 'attachment'][] = [
      ['kuva åäö 1.png', SEED_PNG, 'image/png', 'inline'],
      ['sivu.html', '<html><script>alert(1)</script></html>', 'text/html', 'attachment'],
      ['sivu.htm', '<script>alert(1)</script>', 'text/html', 'attachment'],
      ['kuva.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 'image/svg+xml', 'attachment'],
      ['tieto.xml', '<?xml version="1.0"?><x/>', 'application/xml', 'attachment'],
      ['koodi.js', 'alert(1)', 'text/javascript', 'attachment'],
      // Bytes that are not what the extension says: not an image, not inline.
      ['valekuva.png', '<html><script>alert(1)</script></html>', 'application/octet-stream', 'attachment'],
      ['tuntematon.xyz', 'x', 'application/octet-stream', 'attachment'],
      ['ilman päätettä', 'x', 'application/octet-stream', 'attachment'],
    ];
    for (const [name, bytes, mime, disposition] of cases) {
      // The client's own type is never read: it claims every file is an HTML page.
      const r = await upload(ctx, owner, name, bytes, { 'content-type': 'text/html' });
      expect(r.status, name).toBe(201);
      const a = AttachmentResponse.parse(r.body).attachment;
      expect([a.mime, a.inline], name).toEqual([mime, disposition === 'inline']);
      const got = await content(ctx, a.id);
      expect(got.status, name).toBe(200);
      expect(got.headers.get('content-type'), name).toBe(mime);
      expect(got.headers.get('content-disposition'), name).toMatch(new RegExp(`^${disposition}; filename="`));
      expect(got.headers.get('content-disposition'), name).toContain(`filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`);
      expect(got.headers.get('x-content-type-options'), name).toBe('nosniff');
      expect(got.headers.get('content-security-policy'), name).toBe("default-src 'none'; sandbox");
      expect(got.bytes, name).toEqual(Buffer.from(bytes));
    }
    // `download=1` makes an image an attachment too.
    const png = (await call(ctx.instance, 'GET', `${base(ctx)}/attachments?containerId=${ctx.covec}`)).body as { files: { attachment: Attachment }[] };
    const image = png.files.find((f) => f.attachment.filename === 'kuva åäö 1.png')?.attachment;
    expect((await content(ctx, image?.id ?? '', '?download=1')).headers.get('content-disposition')).toMatch(/^attachment; /);
  });
});

/**
 * A `Content-Disposition` value read the way RFC 6266 § 4.1 defines it: a type, then `; name=value`
 * parameters, each value a token or a quoted string; `filename*` is an RFC 5987 ext-value
 * (`charset'language'pct-encoded`, attr-chars and `%HH` only). Throws on anything else.
 */
function parseDisposition(header: string): { type: string; filename: string; filenameStar: string } {
  // A header value is ASCII here: no raw byte above 0x7e, no control character.
  if (!/^[\x20-\x7e]*$/.test(header)) throw new Error(`not printable ASCII: ${JSON.stringify(header)}`);
  const token = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+/;
  let rest = header;
  const take = (re: RegExp): string => {
    const m = re.exec(rest);
    if (!m) throw new Error(`cannot parse at ${JSON.stringify(rest)} in ${JSON.stringify(header)}`);
    rest = rest.slice(m[0].length);
    return m[0];
  };
  const type = take(token).toLowerCase();
  const params = new Map<string, string>();
  while (rest !== '') {
    take(/^\s*;\s*/);
    const name = take(token).toLowerCase();
    take(/^=/);
    let value: string;
    if (rest.startsWith('"')) {
      const quoted = take(/^"((?:[^"\\]|\\[\x20-\x7e])*)"/);
      value = quoted.slice(1, -1).replace(/\\(.)/g, '$1');
    } else value = take(token);
    if (params.has(name)) throw new Error(`parameter ${name} twice in ${JSON.stringify(header)}`);
    params.set(name, value);
  }
  const ext = /^UTF-8'[A-Za-z0-9-]*'((?:[!#$&+.^_`|~0-9A-Za-z-]|%[0-9A-F]{2})*)$/i.exec(params.get('filename*') ?? '');
  if (!ext) throw new Error(`filename* is not a UTF-8 ext-value in ${JSON.stringify(header)}`);
  const filename = params.get('filename');
  if (filename === undefined) throw new Error(`no ASCII filename in ${JSON.stringify(header)}`);
  return { type, filename, filenameStar: decodeURIComponent(ext[1] ?? '') };
}

describe('T-018 D1: the download name in Content-Disposition (RFC 6266, RFC 5987) for every browser', () => {
  it('names with spaces, åäö, quotes, a semicolon, a percent sign and an emoji: filename* gives the name back exactly, and the ASCII filename is a valid quoted string', async () => {
    const ctx = await setup();
    const owner = `container:${ctx.covec}`;
    const names = [
      'Pöytäkirja åäö.pdf',
      'kaksi  välilyöntiä ja loppu.txt',
      "lainaus 'yksi' ja (sulut).txt",
      'puoli;piste; filename=väärä.txt',
      '100% valmis %41.txt',
      'liite 📎 ja 👍🏽.txt',
      // `"` is not kept in a stored name (safeFileName makes it `_`); the header must still carry what is stored.
      'lainaus "kaksi".txt',
    ];
    for (const name of names) {
      const a = await uploaded(ctx, owner, name, 'x');
      const got = await content(ctx, a.id, '?download=1');
      expect(got.status, name).toBe(200);
      const header = got.headers.get('content-disposition') ?? '';
      const parsed = parseDisposition(header);
      expect(parsed.type, header).toBe('attachment');
      expect(parsed.filenameStar, header).toBe(a.filename);
      expect(parsed.filename, header).toMatch(/^[\x20-\x7e]+$/);
      // The fallback keeps every ASCII character but `"`, `\` and `%` and replaces the rest, one `_` per UTF-16 unit.
      expect(parsed.filename.length, header).toBe(a.filename.length);
    }
    // The stored name of the last one, and the header function on the two characters a stored name cannot have.
    expect((await uploaded(ctx, owner, 'lainaus "kaksi".txt', 'y')).filename).toBe('lainaus _kaksi_.txt');
    for (const name of ['lainaus "kaksi".txt', 'kenoviiva \\ tässä.txt']) {
      const parsed = parseDisposition(contentDisposition('attachment', name));
      expect(parsed.filenameStar).toBe(name);
      expect(parsed.filename).not.toMatch(/["\\]/);
    }
  });
});

describe('T-018 W1: no file handle stays open after a download (Windows refuses to rename a folder while a file in it is open)', () => {
  it('the folder of a file root can be moved at once after a HEAD request, after each whole GET, and soon after a GET the client stopped', async () => {
    const ctx = await setup();
    const a = path.join(ctx.instance.dataDir, 'Juuri åäö A');
    const b = path.join(ctx.instance.dataDir, 'Juuri åäö B');
    // Larger than one read of the server (64 KiB), so a download is many chunks.
    const big = Buffer.concat([SEED_PDF, Buffer.alloc(1024 * 1024 + 123, 0x20)]);
    mkdirSync(path.join(a, 'Kansio'), { recursive: true });
    writeFileSync(path.join(a, 'Kansio', 'iso tiedosto.pdf'), big);
    await call(ctx.instance, 'PUT', `${base(ctx)}/file-roots/siirto`, { path: a });
    const r = await call(ctx.instance, 'POST', `${base(ctx)}/attachments/reference`, { owner: { entity: 'container', id: ctx.covec }, root: 'siirto', path: 'Kansio/iso tiedosto.pdf' });
    expect(r.status).toBe(201);
    const id = AttachmentResponse.parse(r.body).attachment.id;
    const url = `${base(ctx)}/attachments/${id}/content`;
    // Moves the folder away and back; throws EPERM on Windows while the server holds a file in it.
    const moveAndBack = () => {
      renameSync(a, b);
      renameSync(b, a);
    };

    // HEAD: Hono answers it from the GET route and drops the body unread.
    const head = await ctx.instance.api(url, { method: 'HEAD' });
    expect([head.status, head.headers.get('content-length')]).toEqual([200, String(big.length)]);
    moveAndBack();

    // A whole GET: the folder moves the moment the client has the last byte.
    for (let i = 0; i < 10; i++) {
      const got = await content(ctx, id);
      expect(got.bytes.equals(big), `download ${i}`).toBe(true);
      moveAndBack();
    }

    // The client stops after the first chunk: the server cancels its read when the connection closes.
    const stop = new AbortController();
    const res = await ctx.instance.api(url, { signal: stop.signal });
    const reader = res.body?.getReader();
    await reader?.read();
    stop.abort();
    await reader?.cancel().catch(() => undefined);
    await expect
      .poll(() => {
        try {
          moveAndBack();
          return 'moved';
        } catch (err) {
          return (err as NodeJS.ErrnoException).code;
        }
      }, { timeout: 15_000 })
      .toBe('moved');
    // And the file is still served whole afterwards.
    expect((await content(ctx, id)).bytes.equals(big)).toBe(true);
  });
});

describe('uploads have a size limit and are written to a temporary name, then renamed', () => {
  it('refuses a file over the limit (413 file-too-large), keeps one at the limit, and leaves no temporary file', async () => {
    const ctx = await setup({ env: { VALMU_ATTACHMENT_MAX_BYTES: '1000' } });
    const over = await upload(ctx, `container:${ctx.covec}`, 'iso.bin', Buffer.alloc(1001, 7));
    expect([over.status, over.body.error]).toEqual([413, 'file-too-large']);
    // Without a length header (a stream): refused while it is read.
    const chunks = [Buffer.alloc(600, 1), Buffer.alloc(600, 2)];
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = chunks.shift();
        if (next) controller.enqueue(new Uint8Array(next));
        else controller.close();
      },
    });
    const streamed = await ctx.instance.api(`${base(ctx)}/attachments?owner=container:${ctx.covec}`, {
      method: 'POST',
      headers: { [FILE_NAME_HEADER]: 'virta.bin' },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect(streamed.status).toBe(413);
    expect(await uploaded(ctx, `container:${ctx.covec}`, 'raja.bin', Buffer.alloc(1000, 9))).toMatchObject({ size: 1000 });
    const names = readdirSync(filesDir(ctx));
    expect(names.filter((n) => !/^[0-9a-f]{64}$/.test(n))).toEqual([]);
    expect(names).not.toContain(sha(Buffer.alloc(1001, 7)));
  });

  it('a start removes the temporary files that a stopped upload left behind', async () => {
    const first = await setup();
    const leftover = path.join(filesDir(first), '.upload-0123456789abcdef.tmp');
    writeFileSync(leftover, 'kesken');
    await first.instance.stop();
    const again = await startIsolatedInstance({ dataDir: first.instance.dataDir });
    instances.push(again);
    expect(existsSync(leftover)).toBe(false);
    await again.stop();
    rmSync(first.instance.dataDir, { recursive: true, force: true });
  });
});

describe('every attachment route needs the install token and passes the Host/Origin rule', () => {
  it('refuses each route without the token (401), with a foreign Host or a foreign Origin (403)', async () => {
    const ctx = await setup();
    const files = FileListResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/attachments?containerId=${ctx.covec}`)).body).files;
    const id = files[0]?.attachment.id ?? '';
    const own = `127.0.0.1:${ctx.instance.port}`;
    const routes: [string, string][] = [
      ['GET', `${base(ctx)}/attachments?containerId=${ctx.covec}`],
      ['GET', `${base(ctx)}/attachments/${id}`],
      ['GET', `${base(ctx)}/attachments/${id}/content`],
      ['POST', `${base(ctx)}/attachments?owner=container:${ctx.covec}`],
      ['POST', `${base(ctx)}/attachments/reference`],
      ['POST', `${base(ctx)}/attachments/${id}/open`],
      ['DELETE', `${base(ctx)}/attachments/${id}`],
      ['GET', `${base(ctx)}/file-roots`],
      ['PUT', `${base(ctx)}/file-roots/juuri`],
      ['DELETE', `${base(ctx)}/file-roots/onedrive`],
    ];
    const token = { [TOKEN_HEADER]: ctx.instance.token };
    for (const [method, p] of routes) {
      const body = method === 'POST' || method === 'PUT' ? { body: '{"path":"."}' } : {};
      const send = (headers: Record<string, string>) =>
        rawRequest({ port: ctx.instance.port, method, path: p, headers: { 'content-type': 'application/json', [FILE_NAME_HEADER]: 'x.txt', ...headers }, ...body });
      expect((await send({ host: own })).status, `${method} ${p} without token`).toBe(401);
      expect((await send({ host: 'evil.example', ...token })).status, `${method} ${p} foreign Host`).toBe(403);
      expect((await send({ host: own, origin: 'http://evil.example', ...token })).status, `${method} ${p} foreign Origin`).toBe(403);
    }
    // Nothing changed: the seeded root and the attachment are still there.
    expect(FileRootListResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/file-roots`)).body).roots.map((r) => r.name)).toEqual([SEED_ATTACHMENTS.root]);
    expect(AttachmentResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/attachments/${id}`)).body).attachment.deletedAt).toBeNull();
  });
});

describe('C4, C6: a reference resolves after the path of its file root changes; path handling of spec § 12.5 "Platforms"', () => {
  it('a reference under a root with spaces and åäö resolves; it is missing while the root points to the old folder, and resolves again when the root is set to the new one', async () => {
    const ctx = await setup();
    const oldRoot = path.join(ctx.instance.dataDir, 'OneDrive - Yritys åäö');
    const file = path.join(oldRoot, 'Projektit', 'Covec linja', 'sähkö kaavio.pdf');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, SEED_PDF);
    const set = await call(ctx.instance, 'PUT', `${base(ctx)}/file-roots/onedrive`, { path: oldRoot });
    expect(FileRootListResponse.parse(set.body).roots).toEqual([{ name: 'onedrive', path: oldRoot, exists: true }]);
    const r = await call(ctx.instance, 'POST', `${base(ctx)}/attachments/reference`, {
      owner: { entity: 'note', id: ctx.log },
      root: 'onedrive',
      path: 'Projektit/Covec linja/sähkö kaavio.pdf',
    });
    expect(r.status).toBe(201);
    const ref = AttachmentResponse.parse(r.body).attachment;
    expect(ref).toMatchObject({ storage: 'reference', mime: 'application/pdf', size: SEED_PDF.length, state: 'ok', filename: 'sähkö kaavio.pdf' });
    expect((await content(ctx, ref.id)).bytes).toEqual(SEED_PDF);

    // The folder moves (OneDrive relocated): the reference is missing until this machine's root follows it.
    const newRoot = path.join(ctx.instance.dataDir, 'siirretty', 'OneDrive');
    mkdirSync(path.dirname(newRoot), { recursive: true });
    renameSync(oldRoot, newRoot);
    expect(AttachmentResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/attachments/${ref.id}`)).body).attachment.state).toBe('missing');
    expect((await content(ctx, ref.id)).status).toBe(409);
    await call(ctx.instance, 'PUT', `${base(ctx)}/file-roots/onedrive`, { path: newRoot });
    expect(AttachmentResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/attachments/${ref.id}`)).body).attachment).toMatchObject({ state: 'ok', path: 'Projektit/Covec linja/sähkö kaavio.pdf' });
    expect((await content(ctx, ref.id)).bytes).toEqual(SEED_PDF);
    // The workspace file holds no machine path: only the root's name and the relative path.
    const db = new Database(path.join(ctx.instance.dataDir, ctx.dir, 'data.db'), { readonly: true });
    const row = db.prepare('SELECT file_root, path FROM attachment WHERE id = ?').get(ref.id);
    db.close();
    expect(row).toEqual({ file_root: 'onedrive', path: 'Projektit/Covec linja/sähkö kaavio.pdf' });
    // The seeded reference resolves too, once its file is in the seeded root (the relative folder `onedrive` of the data directory).
    const seeded = path.join(ctx.instance.dataDir, SEED_ATTACHMENTS.root, ...SEED_ATTACHMENTS.referencePath.split('/'));
    mkdirSync(path.dirname(seeded), { recursive: true });
    writeFileSync(seeded, SEED_PDF);
    expect((await call(ctx.instance, 'PUT', `${base(ctx)}/file-roots/onedrive`, { path: SEED_ATTACHMENTS.root })).status).toBe(200);
    const list = FileListResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/attachments?containerId=${ctx.covec}`)).body).files;
    expect(list.find((f) => f.attachment.filename === SEED_ATTACHMENTS.reference)?.attachment.state).toBe('ok');
    expect(list.find((f) => f.attachment.filename === SEED_ATTACHMENTS.missing)?.attachment.state).toBe('missing');
  });

  it('a long path (over 260 characters) and a name that differs only in case', async () => {
    const ctx = await setup();
    const root = path.join(ctx.instance.dataDir, 'pitkä juuri');
    const parts = Array.from({ length: 8 }, (_, i) => `kansio ${i} ${'åäö'.repeat(8)} ${'x'.repeat(12)}`);
    const file = path.join(root, ...parts, 'Pöytäkirja.PDF');
    expect(file.length).toBeGreaterThan(260);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, SEED_PDF);
    await call(ctx.instance, 'PUT', `${base(ctx)}/file-roots/pitka`, { path: root });
    const owner = { entity: 'container', id: ctx.covec };
    const long = await call(ctx.instance, 'POST', `${base(ctx)}/attachments/reference`, { owner, root: 'pitka', path: [...parts, 'Pöytäkirja.PDF'].join('/') });
    expect(long.status).toBe(201);
    const ref = AttachmentResponse.parse(long.body).attachment;
    expect([ref.state, ref.mime]).toEqual(['ok', 'application/pdf']);
    expect((await content(ctx, ref.id)).bytes).toEqual(SEED_PDF);
    // Another case: Windows finds the same file (its file system ignores case), Linux does not (names are case-sensitive, spec § 3.2).
    const lower = await call<ApiErrorBody>(ctx.instance, 'POST', `${base(ctx)}/attachments/reference`, { owner, root: 'pitka', path: [...parts, 'pöytäkirja.pdf'].join('/') });
    if (process.platform === 'win32') expect(lower.status).toBe(201);
    else expect([lower.status, lower.body.error]).toEqual([409, 'file-missing']);
    // Copies never collide by name: two names that differ only in case, with other content, are two files.
    const a = await uploaded(ctx, `container:${ctx.covec}`, 'Kuva.png', SEED_PNG);
    const b = await uploaded(ctx, `container:${ctx.covec}`, 'kuva.png', Buffer.concat([SEED_PNG, Buffer.from([0])]));
    expect(a.sha256).not.toBe(b.sha256);
    expect([a.filename, b.filename]).toEqual(['Kuva.png', 'kuva.png']);
    expect((await content(ctx, a.id)).bytes).toEqual(SEED_PNG);
  });
});

describe('opening a referenced file with the operating system goes through the stand-in, and logs hold no file name or path', () => {
  it('logs the attachment ID only; refuses a copy, a program, and a file that is not there', async () => {
    const ctx = await setup();
    const root = path.join(ctx.instance.dataDir, 'Salainen juuri åäö');
    mkdirSync(root);
    writeFileSync(path.join(root, 'Luottamuksellinen raportti.pdf'), SEED_PDF);
    // Programs and scripts by extension (harmless text content, so only the extension refuses them),
    // a double extension, and programs and scripts by content under a harmless extension.
    const byExtension = ['exe', 'cmd', 'bat', 'ps1', 'vbs', 'js', 'lnk', 'msi', 'scr', 'com', 'hta'].map((ext) => `ohjelma.${ext}`);
    const byName = [...byExtension, 'raportti.pdf.exe', 'Lasku 2026.PDF.Bat'];
    for (const name of byName) writeFileSync(path.join(root, name), 'teksti');
    const byContent: [string, Buffer][] = [
      ['raportti.pdf', Buffer.from('MZ\u0090\u0000ohjelma')],
      ['muistio.txt', Buffer.from('#!/bin/sh\necho x\n')],
      ['tiedot.dat', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1])],
    ];
    for (const [name, bytes] of byContent) writeFileSync(path.join(root, name), bytes);
    await call(ctx.instance, 'PUT', `${base(ctx)}/file-roots/salainen`, { path: root });
    const owner = { entity: 'container', id: ctx.covec };
    const attach = async (p: string) => AttachmentResponse.parse((await call(ctx.instance, 'POST', `${base(ctx)}/attachments/reference`, { owner, root: 'salainen', path: p })).body).attachment;
    const report = await attach('Luottamuksellinen raportti.pdf');
    const opened = await call(ctx.instance, 'POST', `${base(ctx)}/attachments/${report.id}/open`, {});
    expect([opened.status, opened.body]).toEqual([200, { opened: true }]);
    for (const name of [...byName, ...byContent.map(([n]) => n)]) {
      const program = await attach(name);
      const r = await call<ApiErrorBody>(ctx.instance, 'POST', `${base(ctx)}/attachments/${program.id}/open`, {});
      expect([r.status, r.body.error], name).toEqual([409, 'file-not-openable']);
    }
    const copy = await uploaded(ctx, `container:${ctx.covec}`, 'Toinen salainen.txt', 'x');
    expect((await call(ctx.instance, 'POST', `${base(ctx)}/attachments/${copy.id}/open`, {})).status).toBe(400);
    rmSync(path.join(root, 'Luottamuksellinen raportti.pdf'));
    const gone = await call<ApiErrorBody>(ctx.instance, 'POST', `${base(ctx)}/attachments/${report.id}/open`, {});
    expect([gone.status, gone.body.error]).toEqual([409, 'file-missing']);

    // The stand-in wrote one line, with the ID; no line of the server names a file or a folder of the user.
    const lines = ctx.instance.log.map((l) => l.text);
    const open = lines.filter((l) => l.includes('"open file"'));
    expect(open.map((l) => JSON.parse(l) as Record<string, unknown>).map((l) => [l['opener'], l['attachment']])).toEqual([['log', report.id]]);
    // The real opener was never reached: it would have written `"opener":"system"`.
    expect(lines.filter((l) => l.includes('"opener":"system"'))).toEqual([]);
    const text = [...lines, ...Object.values(readLogFiles(ctx.instance.dataDir))].join('\n');
    for (const secret of ['Luottamuksellinen', 'Salainen juuri', 'salainen.txt', 'Toinen salainen', 'ohjelma.exe', 'raportti.pdf.exe', root, encodeURIComponent('Toinen salainen.txt')]) {
      expect(text, secret).not.toContain(secret);
    }
  });
});

describe('the trash: an item takes its attachments along, and the file stays while a row refers to it', () => {
  it('a note, a task and a project in the trash take their attachments (delete:with:); a restore brings them back; files stay on disk', async () => {
    const ctx = await setup();
    const bytes = Buffer.from('lokin kuva');
    const onLog = await uploaded(ctx, `note:${ctx.log}`, 'loki.txt', bytes);
    const note = NoteListResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/notes?containerId=${ctx.covec}&type=log`)).body).notes.find((n) => n.id === ctx.log);
    expect((await call(ctx.instance, 'DELETE', `${base(ctx)}/notes/${ctx.log}`, { expectedVersion: note?.version })).status).toBe(200);
    const trashed = AttachmentResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/attachments/${onLog.id}`)).body).attachment;
    expect(trashed.deletedAt).not.toBeNull();
    const db = () => new Database(path.join(ctx.instance.dataDir, ctx.dir, 'data.db'), { readonly: true });
    const cause = (id: string) => {
      const d = db();
      try {
        return d.prepare("SELECT summary_code FROM audit_log WHERE entity = 'attachment' AND entity_id = ? ORDER BY version_no DESC LIMIT 1").pluck().get(id);
      } finally {
        d.close();
      }
    };
    expect(cause(onLog.id)).toBe(`delete:with:note:${ctx.log}`);
    // The file is still there while the row in the trash refers to it, and the trash does not list it on its own.
    expect(existsSync(path.join(filesDir(ctx), sha(bytes)))).toBe(true);
    expect(invariants(ctx)).toEqual([]);
    const items = TrashListResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/trash?type=attachment`)).body).items;
    expect(items.find((i) => i.id === onLog.id)).toMatchObject({ type: 'attachment', title: 'loki.txt', deletedWith: { entity: 'note', id: ctx.log }, parentInTrash: { entity: 'note' } });
    const noteItem = TrashListResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/trash?type=log`)).body).items.find((i) => i.id === ctx.log);
    const restored = RestoreResponse.parse((await call(ctx.instance, 'POST', `${base(ctx)}/trash/note/${ctx.log}/restore`, { expectedVersion: noteItem?.version })).body).restored;
    expect(restored).toContainEqual({ entity: 'attachment', id: onLog.id });
    expect(AttachmentResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/attachments/${onLog.id}`)).body).attachment.deletedAt).toBeNull();

    // An attachment alone: to the trash and back; its owner in the trash blocks a plain restore and has no "detach".
    const alone = await uploaded(ctx, `task:${ctx.install}`, 'yksin.txt', 'yksin');
    expect((await call(ctx.instance, 'DELETE', `${base(ctx)}/attachments/${alone.id}`, { expectedVersion: alone.version })).status).toBe(200);
    expect(cause(alone.id)).toBe('delete');

    // The project: its tasks, notes and their attachments go along; the restore brings back exactly those.
    const project = (await call(ctx.instance, 'GET', `${base(ctx)}/items/${ctx.covec}`)).body as { item: { version: number } };
    expect((await call(ctx.instance, 'DELETE', `${base(ctx)}/items/${ctx.covec}`, { expectedVersion: project.item.version })).status).toBe(200);
    const all = TrashListResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/trash?type=attachment`)).body).items;
    const names = all.map((i) => i.title).sort();
    expect(names).toEqual(expect.arrayContaining([SEED_ATTACHMENTS.csv, SEED_ATTACHMENTS.screenshot, SEED_ATTACHMENTS.diagram, 'loki.txt', 'yksin.txt']));
    expect(invariants(ctx)).toEqual([]);
    const blocked = await call<ApiErrorBody>(ctx.instance, 'POST', `${base(ctx)}/trash/attachment/${alone.id}/restore`, { expectedVersion: alone.version + 1, parent: 'detach' });
    expect([blocked.status, blocked.body.error]).toEqual([409, 'parent-in-trash']);
    const projectItem = TrashListResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/trash?type=project`)).body).items.find((i) => i.id === ctx.covec);
    const back = RestoreResponse.parse((await call(ctx.instance, 'POST', `${base(ctx)}/trash/container/${ctx.covec}/restore`, { expectedVersion: projectItem?.version })).body).restored;
    expect(back.filter((r) => r.entity === 'attachment').length).toBeGreaterThanOrEqual(4);
    expect(back).not.toContainEqual({ entity: 'attachment', id: alone.id });
    expect(invariants(ctx)).toEqual([]);
  });

  it('refuses an owner in the trash, of another workspace, or a meeting while the feature is off', async () => {
    const ctx = await setup();
    const trashedNote = NoteListResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/notes?containerId=${ctx.covec}&type=log`)).body).notes[0];
    if (!trashedNote) throw new Error('seed');
    await call(ctx.instance, 'DELETE', `${base(ctx)}/notes/${trashedNote.id}`, { expectedVersion: trashedNote.version });
    const deleted = await upload(ctx, `note:${trashedNote.id}`, 'x.txt', 'x');
    expect([deleted.status, deleted.body.error]).toEqual([409, 'deleted']);
    const res = await ctx.instance.api(`${base(ctx, ctx.other)}/attachments?owner=container:${ctx.covec}`, { method: 'POST', headers: { [FILE_NAME_HEADER]: 'x.txt' }, body: 'x' });
    expect(res.status).toBe(404);
    const meeting = await ctx.instance.api(`${base(ctx, ctx.other)}/attachments?owner=meeting:01KF0E44M0ZZZZZZZZZZZZZZZZ`, { method: 'POST', headers: { [FILE_NAME_HEADER]: 'x.txt' }, body: 'x' });
    expect(meeting.status).toBe(404);
    expect((await upload(ctx, 'nobody:01KF0E44M0ZZZZZZZZZZZZZZZZ', 'x.txt', 'x')).status).toBe(400);
  });
});

describe('the Files tab lists the attachments of a project and of its notes, log entries and tasks (C5, API part)', () => {
  it('lists the live attachments of the item, its log entry and its task, newest first, with their owners; not those in the trash', async () => {
    const ctx = await setup();
    const added = await uploaded(ctx, `task:${ctx.install}`, 'uusin.txt', 'uusin');
    const files = FileListResponse.parse((await call(ctx.instance, 'GET', `${base(ctx)}/attachments?containerId=${ctx.covec}`)).body).files;
    expect(files[0]?.attachment.id).toBe(added.id);
    const byName = new Map(files.map((f) => [f.attachment.filename, f]));
    expect(byName.get(SEED_ATTACHMENTS.screenshot)).toMatchObject({ attachment: { owner: { entity: 'note', id: ctx.log }, inline: true, state: 'ok' }, noteType: 'log', ownerTitle: SEED_NOTES.logNewest });
    expect(byName.get(SEED_ATTACHMENTS.diagram)).toMatchObject({ attachment: { owner: { entity: 'task', id: ctx.install } }, ownerTitle: SEED_TASKS.install });
    expect(byName.get(SEED_ATTACHMENTS.csv)).toMatchObject({ attachment: { owner: { entity: 'container', id: ctx.covec }, mime: 'text/csv' }, ownerTitle: SEED_ITEMS.covec });
    expect(byName.get(SEED_ATTACHMENTS.missing)?.attachment.state).toBe('missing');
    expect(byName.has(SEED_ATTACHMENTS.trashed)).toBe(false);
    const bad = await call<ApiErrorBody>(ctx.instance, 'GET', `${base(ctx)}/attachments?containerId=01KF0E44M0ZZZZZZZZZZZZZZZZ`);
    expect(bad.status).toBe(404);
    // A file's size on disk: the seeded copy holds exactly its bytes.
    expect(statSync(path.join(filesDir(ctx), sha(SEED_PNG))).size).toBe(SEED_PNG.length);
  });
});
