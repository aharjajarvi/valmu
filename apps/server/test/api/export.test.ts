// Spec § 12.4 "Export" and § 9 "Export" (task T-029 C4, O5): the export of the seeded workspace is
// read back by a parser (front matter, Markdown, CSV) and compared with the canonical dump of the
// database: titles, bodies and relations. The seed has no amounts or hours yet (the time journal is
// not built), so there are none to compare.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type ApiErrorBody, ExportResponse, WorkspaceBackupsResponse, WorkspaceListResponse } from '@valmu/schema';
import { extractEntityLinks, type MdNode, parseMarkdown } from '@valmu/schema/markdown';
import { isErrorLine, type IsolatedInstance, startIsolatedInstance, WORKSPACE_NAMES } from '@valmu/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];
const folders: string[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// --- the parser ---------------------------------------------------------------------------------

interface MdFile {
  fields: Record<string, unknown>;
  body: string;
}

/** Front matter (`key: <JSON>` lines between `---`) and the body after it. */
function parseMd(text: string): MdFile {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!m) throw new Error('no front matter');
  const fields: Record<string, unknown> = {};
  for (const line of (m[1] ?? '').split('\n')) {
    const at = line.indexOf(': ');
    fields[line.slice(0, at)] = JSON.parse(line.slice(at + 2));
  }
  return { fields, body: m[2] ?? '' };
}

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF records, line breaks inside quotes. */
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else field += ch;
  }
  const [header, ...data] = rows;
  return data.map((r) => Object.fromEntries((header ?? []).map((h, k) => [h, r[k] ?? ''])));
}

function walk(dir: string, base = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full, base) : [path.relative(base, full).split(path.sep).join('/')];
  });
}

/** A text with every link label removed and every exported attachment path turned back into `attachment:<id>`. */
function normalised(markdown: string): string {
  return markdown
    .replace(/(\[\[[a-z]+:[0-9A-Z]{26})\|[^\]]*\]\]/g, '$1]]')
    .replace(/(@\[person:[0-9A-Z]{26})\|[^\]]*\]/g, '$1]')
    .replace(/\((?:\.\.\/)*attachments\/([0-9A-Z]{26})[^)]*\)/g, '(attachment:$1)');
}

// --- the test -----------------------------------------------------------------------------------

describe('T-029 C4: the export of the seed workspace, read back, equals the database in titles, bodies and relations', () => {
  it('projects, areas, notes, journal pages, tasks, meetings and attachments; links carry the current titles; nothing from the trash', async () => {
    const i = await startIsolatedInstance();
    instances.push(i);
    const list = WorkspaceListResponse.parse((await call(i, 'GET', '/api/workspaces')).body).workspaces;
    const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
    if (!w) throw new Error('workspace');
    const out = mkdtempSync(path.join(tmpdir(), 'valmu-test-export-'));
    folders.push(out);
    const settings = WorkspaceBackupsResponse.parse((await call(i, 'GET', `/api/w/${w.id}/backups`)).body).settings;
    expect((await call(i, 'PATCH', `/api/w/${w.id}/backup-settings`, { expectedVersion: settings.version, exportDir: out, exportEnabled: true })).status).toBe(200);
    const res = await call(i, 'POST', '/api/backup/export', { workspaceId: w.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const exported = ExportResponse.parse(res.body);
    expect(exported).toMatchObject({ synced: false, result: { ok: true, job: 'export' } });

    const files = walk(out);
    expect(files.length).toBe(exported.files + 1);
    const db = new Database(path.join(i.dataDir, w.dir, 'data.db'), { readonly: true });
    try {
      const titles = new Map<string, string>();
      for (const t of ['container', 'person', 'organization']) for (const r of db.prepare(`SELECT id, name FROM ${t}`).all() as { id: string; name: string | null }[]) titles.set(r.id, r.name ?? 'Inbox');
      for (const r of db.prepare('SELECT id, title FROM task').all() as { id: string; title: string }[]) titles.set(r.id, r.title);
      for (const r of db.prepare('SELECT id, title, date, type FROM note').all() as { id: string; title: string | null; date: string | null; type: string }[]) titles.set(r.id, r.title ?? r.date ?? r.type);

      const md = new Map<string, MdFile & { path: string }>();
      for (const f of files.filter((p) => p.endsWith('.md'))) {
        const parsed = parseMd(readFileSync(path.join(out, ...f.split('/')), 'utf8'));
        md.set(String(parsed.fields['id']), { ...parsed, path: f });
      }
      // Read with the app's Markdown parser: a link-shaped text inside code is text, not a link.
      const checkLabels = (body: string) => {
        const visit = (node: MdNode) => {
          if (node.type === 'entityLink' || node.type === 'mention') {
            const id = String(node.attrs?.['id']);
            expect(node.attrs?.['label'], `label of ${id}`).toBe(titles.get(id));
          }
          for (const c of node.content ?? []) visit(c);
        };
        visit(parseMarkdown(body));
      };

      // Projects and areas.
      const containers = db.prepare("SELECT id, kind, name, status FROM container WHERE kind != 'inbox'").all() as { id: string; kind: string; name: string; status: string | null }[];
      const live = db.prepare("SELECT id FROM container WHERE kind != 'inbox' AND deleted_at IS NULL").pluck().all() as string[];
      for (const c of containers) {
        const file = md.get(c.id);
        if (!live.includes(c.id)) {
          expect(file, `${c.id} is in the trash`).toBeUndefined();
          continue;
        }
        expect(file?.fields).toMatchObject({ id: c.id, type: c.kind, name: c.name });
        if (c.kind === 'project') expect(file?.fields['status']).toBe(c.status);
        expect(file?.path).toMatch(new RegExp(`^${c.kind === 'project' ? 'Projects' : 'Areas'}/[^/]+/${c.kind}\\.md$`));
      }

      // Notes and journal pages: title, type, date, container, body; the links are the link rows.
      const notes = db.prepare('SELECT id, container_id, type, date, title, body_md, deleted_at FROM note').all() as {
        id: string;
        container_id: string | null;
        type: string;
        date: string | null;
        title: string | null;
        body_md: string;
        deleted_at: string | null;
      }[];
      expect(notes.filter((n) => n.deleted_at === null).length).toBeGreaterThan(4);
      for (const n of notes) {
        const file = md.get(n.id);
        if (n.deleted_at !== null) {
          expect(file).toBeUndefined();
          continue;
        }
        expect(file?.fields).toMatchObject({ id: n.id, type: n.type, title: n.title, date: n.date, container: n.container_id });
        expect(normalised(file?.body ?? '')).toBe(normalised(n.body_md));
        checkLabels(file?.body ?? '');
        const rows = (db.prepare('SELECT to_id FROM link WHERE from_id = ? AND deleted_at IS NULL').pluck().all(n.id) as string[]).sort();
        expect(extractEntityLinks(file?.body ?? '').map((r) => r.id).sort(), `links of ${n.id}`).toEqual(rows);
        if (n.container_id && file) expect(path.posix.dirname(file.path)).toBe(path.posix.dirname(md.get(n.container_id)?.path ?? 'Inbox/x'));
      }

      // Tasks: one CSV row per live task; title, status, container, parent, body.
      const csv = parseCsv(readFileSync(path.join(out, 'tasks.csv'), 'utf8'));
      const tasks = db.prepare('SELECT id, title, status, container_id, parent_task_id, body_md FROM task WHERE deleted_at IS NULL').all() as Record<string, string | null>[];
      expect(csv.map((r) => r['id']).sort()).toEqual(tasks.map((t) => t['id']).sort());
      for (const t of tasks) {
        const row = csv.find((r) => r['id'] === t['id']);
        expect(row).toMatchObject({ title: t['title'], status: t['status'], container_id: t['container_id'], parent_task_id: t['parent_task_id'] ?? '' });
        expect(row?.['container']).toBe(titles.get(t['container_id'] ?? ''));
        expect(normalised(row?.['body_md'] ?? '')).toBe(normalised(t['body_md'] ?? ''));
        checkLabels(row?.['body_md'] ?? '');
      }

      // Meetings (the feature is on in this workspace) with their decisions.
      const meetings = db.prepare('SELECT id, title, date, container_id, body_md, guest_names_json, location FROM meeting WHERE deleted_at IS NULL AND switched_away_at IS NULL').all() as { id: string; title: string; date: string; container_id: string | null; body_md: string; guest_names_json: string; location: string | null }[];
      expect(meetings.length).toBeGreaterThan(0);
      // T-066: the seed has a meeting with a free-text attendee and a location.
      expect(meetings.some((m) => m.guest_names_json !== '[]' && m.location !== null)).toBe(true);
      for (const m of meetings) {
        const file = md.get(m.id);
        expect(file?.path.startsWith('meetings/')).toBe(true);
        expect(file?.fields).toMatchObject({ id: m.id, type: 'meeting', title: m.title, date: m.date, container: m.container_id, location: m.location });
        expect(file?.fields['attendees']).toEqual(expect.arrayContaining(JSON.parse(m.guest_names_json) as string[]));
        expect(normalised(file?.body ?? '').startsWith(normalised(m.body_md))).toBe(true);
        for (const d of db.prepare('SELECT text FROM decision WHERE meeting_id = ? AND deleted_at IS NULL').pluck().all(m.id) as string[]) expect(file?.body).toContain(`- ${d}`);
      }

      // Attachments: each live copy, byte for byte; none from the trash.
      const attachments = db.prepare("SELECT id, sha256, deleted_at FROM attachment WHERE storage = 'copy'").all() as { id: string; sha256: string; deleted_at: string | null }[];
      const exportedFiles = files.filter((f) => f.startsWith('attachments/'));
      for (const a of attachments) {
        const f = exportedFiles.find((x) => x.startsWith(`attachments/${a.id} `));
        if (a.deleted_at !== null) {
          expect(f).toBeUndefined();
          continue;
        }
        expect(createHash('sha256').update(readFileSync(path.join(out, ...(f ?? '').split('/')))).digest('hex')).toBe(a.sha256);
      }
      // No ID of a row in the trash appears in any file.
      const trashed = ['task', 'note', 'container', 'meeting'].flatMap((t) => db.prepare(`SELECT id FROM ${t} WHERE deleted_at IS NOT NULL`).pluck().all() as string[]);
      expect(trashed.length).toBeGreaterThan(3);
      const all = files.map((f) => readFileSync(path.join(out, ...f.split('/')), 'utf8')).join('\n');
      const leaked = trashed.filter((id) => all.includes(`"id": "${id}"`) || all.includes(`"${id}"`) || all.includes(`\r\n${id},`));
      expect(leaked).toEqual([]);
    } finally {
      db.close();
    }

    // A second export rewrites nothing that did not change; a file the user put there stays.
    const mine = path.join(out, 'oma muistio.txt');
    mkdirSync(path.dirname(mine), { recursive: true });
    const { writeFileSync } = await import('node:fs');
    writeFileSync(mine, 'user file');
    const mtimes = new Map(files.filter((f) => f !== '.valmu-export.json').map((f) => [f, statSync(path.join(out, ...f.split('/'))).mtimeMs]));
    expect((await call(i, 'POST', '/api/backup/export', { workspaceId: w.id })).status).toBe(201);
    for (const [f, t] of mtimes) expect(statSync(path.join(out, ...f.split('/'))).mtimeMs, f).toBe(t);
    expect(existsSync(mine)).toBe(true);
  });

  it('a synced export folder is reported (the warning of spec § 3.3); a missing one fails with export-target-missing', async () => {
    const i = await startIsolatedInstance();
    instances.push(i);
    const w = WorkspaceListResponse.parse((await call(i, 'GET', '/api/workspaces')).body).workspaces[0];
    if (!w) throw new Error('workspace');
    const root = mkdtempSync(path.join(tmpdir(), 'valmu-test-export-'));
    folders.push(root);
    const synced = path.join(root, 'OneDrive - Testi', 'Valmu');
    mkdirSync(synced, { recursive: true });
    const status = WorkspaceBackupsResponse.parse((await call(i, 'GET', `/api/w/${w.id}/backups`)).body);
    expect(status.exportTarget).toBeNull();
    const none = await call<ApiErrorBody>(i, 'POST', '/api/backup/export', { workspaceId: w.id });
    expect([none.status, none.body.error]).toEqual([409, 'export-target-missing']);
    const patched = await call<{ exportTarget: { synced: boolean } }>(i, 'PATCH', `/api/w/${w.id}/backup-settings`, { expectedVersion: status.settings.version, exportDir: synced });
    expect(patched.body.exportTarget.synced).toBe(true);
    const res = ExportResponse.parse((await call(i, 'POST', '/api/backup/export', { workspaceId: w.id })).body);
    expect(res.synced).toBe(true);
    const v = WorkspaceBackupsResponse.parse((await call(i, 'GET', `/api/w/${w.id}/backups`)).body).settings.version;
    rmSync(synced, { recursive: true });
    const enable = await call<ApiErrorBody>(i, 'PATCH', `/api/w/${w.id}/backup-settings`, { expectedVersion: v, exportEnabled: true });
    expect([enable.status, enable.body.error]).toEqual([409, 'export-target-missing']);
  });
});
