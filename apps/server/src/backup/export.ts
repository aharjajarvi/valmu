// The nightly Markdown and CSV export of a workspace (task T-029, spec § 9 "Export", § 3.3 "The
// Markdown/JSON export is plain text by design"). A folder tree that Obsidian can open as a read-only
// archive, and that any text tool can read without the app:
//
//   Projects/<name>/project.md        a project: YAML front matter (id, name, status, folder, tags, …)
//   Projects/<name>/<note>.md         its notes, log entries and reference notes: front matter + body
//   Areas/<name>/area.md, <note>.md   the same for an area
//   Inbox/<note>.md                   notes of the Inbox, if any
//   Journal/<date>.md                 journal pages
//   meetings/<date> <title>.md        meetings (while the feature `meetings` is on), with decisions
//   tasks.csv                         every live task, one row each, the Markdown body in a column
//   attachments/<id> <name>           every live copied attachment, byte for byte
//   .valmu-export.json                the files this export wrote (the next export removes only those)
//
// Rows in the trash are not exported. Entity links keep their stored form with the CURRENT title
// after `|` (spec § 9 "The export rewrites links to current titles"): `[[project:<id>|Current
// name]]`; an attachment link points at its file in `attachments/`. Front matter values are JSON
// scalars and lists, which YAML reads as they are.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { safeFileName } from '@valmu/schema';
import { attachmentIdOf, type MdNode, parseMarkdown, serializeMarkdown } from '@valmu/schema/markdown';
import { storedFilePath } from '../attachments/store.ts';
import type { Db } from '../db/sqlite.ts';
import { enabledFeatures } from '../workspaces/settings.ts';

export const EXPORT_MANIFEST = '.valmu-export.json';

/** Path parts that name a folder a sync client owns (spec § 3.3: a warning when the export goes there). */
const SYNCED_PART = /^(?:onedrive(?: - .+)?|dropbox|nextcloud|owncloud|google drive|my drive|icloud ?drive|icloud~.*|mega|box sync|sync)$/i;

/** True when `dir` looks like a synced folder: a known sync client's folder name, or inside the OneDrive folders the environment names. */
export function isSyncedFolder(dir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const parts = path.resolve(dir).split(/[\\/]+/);
  if (parts.some((p) => SYNCED_PART.test(p))) return true;
  const norm = (p: string) => path.resolve(p).toLowerCase().replace(/[\\/]+$/, '');
  const d = norm(dir);
  for (const key of ['OneDrive', 'OneDriveCommercial', 'OneDriveConsumer']) {
    const root = env[key];
    if (root && (d === norm(root) || d.startsWith(`${norm(root)}${path.sep}`))) return true;
  }
  return false;
}

interface ContainerRow {
  id: string;
  kind: 'project' | 'area' | 'inbox';
  name: string | null;
  folder_id: string | null;
  status: string | null;
  status_line: string | null;
  review_date: string | null;
  capture_code: string | null;
  created_at: string;
  updated_at: string;
}

interface NoteRow {
  id: string;
  container_id: string | null;
  folder_id: string | null;
  type: string;
  date: string | null;
  title: string | null;
  body_md: string;
  created_at: string;
  updated_at: string;
}

interface TaskRow {
  id: string;
  container_id: string;
  parent_task_id: string | null;
  rank: string;
  title: string;
  body_md: string | null;
  status: string;
  priority: number | null;
  due_date: string | null;
  start_date: string | null;
  done_at: string | null;
  owner_person_id: string | null;
  waiting_person_id: string | null;
  waiting_organization_id: string | null;
  site_id: string | null;
  created_at: string;
  updated_at: string;
}

interface MeetingRow {
  id: string;
  series_id: string | null;
  container_id: string | null;
  folder_id: string | null;
  date: string;
  title: string;
  body_md: string;
  attendee_ids_json: string;
  guest_names_json: string;
  location: string | null;
  created_at: string;
  updated_at: string;
}

interface AttachmentRow {
  id: string;
  owner_entity: string;
  owner_id: string;
  filename: string;
  sha256: string | null;
  storage: string;
}

function hasTable(db: Db, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

/** A front matter block: `---`, one `key: <JSON value>` line per field, `---`. */
export function frontMatter(fields: Record<string, string | number | null | readonly string[]>): string {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  return `---\n${lines.join('\n')}\n---\n`;
}

/** One CSV field (RFC 4180): quoted when it holds a comma, a quote or a line break. */
export function csvField(value: string | number | null): string {
  if (value === null) return '';
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvLine(values: readonly (string | number | null)[]): string {
  return `${values.map(csvField).join(',')}\r\n`;
}

/**
 * The text with each entity link's and mention's label set to the current title of its target, and
 * each attachment link pointing at its exported file. Everything else is unchanged byte for byte
 * (the parser's round-trip rule); links inside code or a raw block are text and stay as they are.
 */
export function rewriteForExport(markdown: string, titleOf: (type: string, id: string) => string | undefined, attachmentHref: (id: string) => string | undefined): string {
  let changed = false;
  const visit = (node: MdNode): MdNode => {
    let next = node;
    if (node.type === 'entityLink' || node.type === 'mention') {
      const type = node.type === 'mention' ? 'person' : String(node.attrs?.['entityType']);
      const title = titleOf(type, String(node.attrs?.['id']));
      if (title !== undefined && title !== node.attrs?.['label']) {
        next = { ...node, attrs: { ...node.attrs, label: title } };
        changed = true;
      }
    } else if (node.type === 'image') {
      const id = attachmentIdOf(String(node.attrs?.['src'] ?? ''));
      const href = id ? attachmentHref(id) : undefined;
      if (href) {
        next = { ...node, attrs: { ...node.attrs, src: href } };
        changed = true;
      }
    }
    if (next.marks?.some((m) => m.type === 'link')) {
      const marks = next.marks.map((m) => {
        const id = m.type === 'link' ? attachmentIdOf(String(m.attrs?.['href'] ?? '')) : null;
        const href = id ? attachmentHref(id) : undefined;
        if (!href) return m;
        changed = true;
        return { ...m, attrs: { ...m.attrs, href } };
      });
      next = { ...next, marks };
    }
    return next.content ? { ...next, content: next.content.map(visit) } : next;
  };
  const doc = visit(parseMarkdown(markdown));
  return changed ? serializeMarkdown(doc) : markdown;
}

/** Assigns unique names within one folder; a name taken (ignoring case) gets the item's ID added. */
function namer(): (base: string, id: string) => string {
  const taken = new Set<string>();
  return (base, id) => {
    let name = safeFileName(base);
    if (taken.has(name.toLowerCase())) name = safeFileName(`${base} (${id})`);
    taken.add(name.toLowerCase());
    return name;
  };
}

export interface ExportResult {
  files: string[];
  written: number;
}

/** Writes `content` to `file` unless it holds exactly that already (a temporary name, then a rename). */
function writeIfChanged(file: string, content: string | Buffer): boolean {
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  if (existsSync(file)) {
    try {
      if (readFileSync(file).equals(bytes)) return false;
    } catch {
      // Unreadable: written again below.
    }
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.valmu-tmp`;
  writeFileSync(temp, bytes);
  renameSync(temp, file);
  return true;
}

/**
 * Exports the live content of a workspace into `dir` (an existing folder). Files of an earlier
 * export that this one does not write are removed; no other file in `dir` is touched.
 */
export function exportWorkspace(db: Db, dataDir: string, workspaceDir: string, workspaceId: string, dir: string, now: Date): ExportResult {
  const files: string[] = [];
  let written = 0;
  const put = (rel: string, content: string | Buffer) => {
    files.push(rel);
    if (writeIfChanged(path.join(dir, ...rel.split('/')), content)) written++;
  };
  const meetingsOn = enabledFeatures(db).includes('meetings') && hasTable(db, 'meeting');

  // --- titles, for the links ------------------------------------------------------------------
  const titles = new Map<string, string>();
  for (const r of db.prepare('SELECT id, name FROM container').all() as { id: string; name: string | null }[]) titles.set(r.id, r.name ?? 'Inbox');
  for (const r of db.prepare('SELECT id, title FROM task').all() as { id: string; title: string }[]) titles.set(r.id, r.title);
  for (const r of db.prepare('SELECT id, title, date, type FROM note').all() as { id: string; title: string | null; date: string | null; type: string }[]) {
    titles.set(r.id, r.title ?? r.date ?? r.type);
  }
  for (const r of db.prepare('SELECT id, name FROM person').all() as { id: string; name: string }[]) titles.set(r.id, r.name);
  for (const r of db.prepare('SELECT id, name FROM organization').all() as { id: string; name: string }[]) titles.set(r.id, r.name);
  const titleOf = (_type: string, id: string) => titles.get(id);

  // --- attachments ------------------------------------------------------------------------------
  const attachmentPath = new Map<string, string>();
  const attachmentNames = namer();
  const attachments = db
    .prepare("SELECT id, owner_entity, owner_id, filename, sha256, storage FROM attachment WHERE deleted_at IS NULL AND storage = 'copy' ORDER BY id")
    .all() as AttachmentRow[];
  for (const a of attachments) {
    if (!a.sha256) continue;
    const source = storedFilePath(dataDir, workspaceDir, a.sha256);
    if (!source) continue;
    const rel = `attachments/${attachmentNames(`${a.id} ${a.filename}`, a.id)}`;
    attachmentPath.set(a.id, rel);
    files.push(rel);
    const target = path.join(dir, ...rel.split('/'));
    const same = existsSync(target) && statSync(target).size === statSync(source).size && sha256File(target) === a.sha256;
    if (!same) {
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(source, `${target}.valmu-tmp`);
      renameSync(`${target}.valmu-tmp`, target);
      written++;
    }
  }
  const rewrite = (markdown: string, fileRel: string) =>
    rewriteForExport(markdown, titleOf, (id) => {
      const rel = attachmentPath.get(id);
      return rel ? path.posix.relative(path.posix.dirname(fileRel), rel) : undefined;
    });

  // --- tags and folders ------------------------------------------------------------------------
  const tagsOf = new Map<string, string[]>();
  if (hasTable(db, 'tag_link')) {
    const rows = db
      .prepare('SELECT l.entity_id AS id, t.name AS name FROM tag_link l JOIN tag t ON t.id = l.tag_id WHERE l.deleted_at IS NULL AND t.deleted_at IS NULL ORDER BY t.name, t.id')
      .all() as { id: string; name: string }[];
    for (const r of rows) tagsOf.set(r.id, [...(tagsOf.get(r.id) ?? []), r.name]);
  }
  const folders = new Map(
    (db.prepare('SELECT id, name, parent_folder_id FROM folder WHERE deleted_at IS NULL').all() as { id: string; name: string; parent_folder_id: string | null }[]).map((f) => [f.id, f]),
  );
  const folderPath = (id: string | null): string | null => {
    const parts: string[] = [];
    for (let f = id ? folders.get(id) : undefined; f && parts.length < 100; f = f.parent_folder_id ? folders.get(f.parent_folder_id) : undefined) parts.unshift(f.name);
    return parts.length ? parts.join(' / ') : null;
  };

  // --- projects, areas and their notes ---------------------------------------------------------
  const containers = db.prepare('SELECT * FROM container WHERE deleted_at IS NULL ORDER BY kind, name, id').all() as ContainerRow[];
  const containerDir = new Map<string, string>();
  const projectNames = namer();
  const areaNames = namer();
  for (const c of containers) {
    if (c.kind === 'inbox') {
      containerDir.set(c.id, 'Inbox');
      continue;
    }
    const top = c.kind === 'project' ? 'Projects' : 'Areas';
    const folder = `${top}/${(c.kind === 'project' ? projectNames : areaNames)(c.name ?? c.id, c.id)}`;
    containerDir.set(c.id, folder);
    const rel = `${folder}/${c.kind}.md`;
    const fields: Record<string, string | number | null | readonly string[]> = {
      id: c.id,
      type: c.kind,
      name: c.name,
      folder: folderPath(c.folder_id),
      captureCode: c.capture_code,
      created: c.created_at,
      updated: c.updated_at,
      tags: tagsOf.get(c.id) ?? [],
    };
    if (c.kind === 'project') {
      fields['status'] = c.status;
      fields['reviewDate'] = c.review_date;
    }
    put(rel, `${frontMatter(fields)}\n# ${c.name ?? ''}\n${c.status_line ? `\n${c.status_line}\n` : ''}`);
  }
  const notes = db.prepare('SELECT * FROM note WHERE deleted_at IS NULL AND switched_away_at IS NULL ORDER BY date, id').all() as NoteRow[];
  const noteNames = new Map<string, (base: string, id: string) => string>();
  for (const n of notes) {
    let folder: string;
    let base: string;
    if (n.type === 'journal') {
      folder = 'Journal';
      base = n.date ?? n.id;
    } else {
      // T-020: a standalone note is in `Notes/`, with its folder of the tree in its front matter.
      folder = n.container_id ? containerDir.get(n.container_id) || 'Inbox' : 'Notes';
      base = [n.date, n.title ?? (n.date ? null : n.type)].filter(Boolean).join(' ') || n.id;
    }
    const names = noteNames.get(folder) ?? namer();
    noteNames.set(folder, names);
    if (!noteNames.has(`${folder}#reserved`)) {
      // The container's own file name is taken in its folder.
      names('project', '');
      names('area', '');
      noteNames.set(`${folder}#reserved`, names);
    }
    const rel = `${folder}/${names(base, n.id)}.md`;
    const fields = {
      id: n.id,
      type: n.type,
      title: n.title,
      date: n.date,
      container: n.container_id,
      ...(n.type !== 'journal' && n.container_id === null ? { folder: folderPath(n.folder_id) } : {}),
      created: n.created_at,
      updated: n.updated_at,
      tags: tagsOf.get(n.id) ?? [],
    };
    put(rel, `${frontMatter(fields)}${rewrite(n.body_md, rel)}`);
  }

  // --- tasks ------------------------------------------------------------------------------------
  const people = new Map((db.prepare('SELECT id, name FROM person').all() as { id: string; name: string }[]).map((p) => [p.id, p.name]));
  const orgs = new Map((db.prepare('SELECT id, name FROM organization').all() as { id: string; name: string }[]).map((p) => [p.id, p.name]));
  const sites = hasTable(db, 'site') ? new Map((db.prepare('SELECT id, name FROM site').all() as { id: string; name: string }[]).map((p) => [p.id, p.name])) : new Map<string, string>();
  const tasks = db.prepare('SELECT * FROM task WHERE deleted_at IS NULL ORDER BY container_id, rank, id').all() as TaskRow[];
  const header = ['id', 'title', 'status', 'priority', 'due_date', 'start_date', 'done_at', 'container_id', 'container', 'parent_task_id', 'owner', 'waiting_on', 'site', 'tags', 'created_at', 'updated_at', 'body_md'];
  let csv = csvLine(header);
  for (const t of tasks) {
    csv += csvLine([
      t.id,
      t.title,
      t.status,
      t.priority,
      t.due_date,
      t.start_date,
      t.done_at,
      t.container_id,
      titles.get(t.container_id) ?? null,
      t.parent_task_id,
      t.owner_person_id ? (people.get(t.owner_person_id) ?? null) : null,
      t.waiting_person_id ? (people.get(t.waiting_person_id) ?? null) : t.waiting_organization_id ? (orgs.get(t.waiting_organization_id) ?? null) : null,
      t.site_id ? (sites.get(t.site_id) ?? null) : null,
      (tagsOf.get(t.id) ?? []).join('; '),
      t.created_at,
      t.updated_at,
      t.body_md === null ? null : rewrite(t.body_md, 'tasks.csv'),
    ]);
  }
  put('tasks.csv', csv);

  // --- meetings ---------------------------------------------------------------------------------
  if (meetingsOn) {
    const series = new Map((db.prepare('SELECT id, name FROM meeting_series').all() as { id: string; name: string }[]).map((s) => [s.id, s.name]));
    const meetings = db.prepare('SELECT * FROM meeting WHERE deleted_at IS NULL AND switched_away_at IS NULL ORDER BY date, id').all() as MeetingRow[];
    const decisions = db.prepare('SELECT meeting_id, text FROM decision WHERE deleted_at IS NULL ORDER BY created_at, id').all() as { meeting_id: string; text: string }[];
    const meetingNames = namer();
    for (const m of meetings) {
      const rel = `meetings/${meetingNames(`${m.date} ${m.title}`, m.id)}.md`;
      let attendees: string[] = [];
      try {
        attendees = (JSON.parse(m.attendee_ids_json) as string[]).map((id) => people.get(id) ?? id);
        // T-066: the free-text attendees of the meeting, after the people.
        attendees.push(...(JSON.parse(m.guest_names_json) as string[]));
      } catch {
        attendees = [];
      }
      const fields = {
        id: m.id,
        type: 'meeting',
        title: m.title,
        date: m.date,
        series: m.series_id ? (series.get(m.series_id) ?? null) : null,
        container: m.container_id,
        ...(m.container_id === null && m.folder_id !== null ? { folder: folderPath(m.folder_id) } : {}),
        attendees,
        location: m.location,
        created: m.created_at,
        updated: m.updated_at,
      };
      const own = decisions.filter((d) => d.meeting_id === m.id).map((d) => `- ${d.text.replace(/\s*\n\s*/g, ' ')}`);
      const tail = own.length ? `\n\n## Decisions\n\n${own.join('\n')}\n` : '';
      put(rel, `${frontMatter(fields)}${rewrite(m.body_md, rel)}${tail}`);
    }
  }

  // --- the manifest, and the files of the previous export that are gone -------------------------
  const manifestFile = path.join(dir, EXPORT_MANIFEST);
  let previous: string[] = [];
  try {
    const old = JSON.parse(readFileSync(manifestFile, 'utf8')) as { workspaceId?: string; files?: unknown };
    if (old.workspaceId === workspaceId && Array.isArray(old.files)) previous = old.files.filter((f): f is string => typeof f === 'string');
  } catch {
    previous = [];
  }
  const now_ = new Set(files);
  for (const rel of previous) {
    if (now_.has(rel) || rel.includes('..') || path.isAbsolute(rel)) continue;
    rmSync(path.join(dir, ...rel.split('/')), { force: true });
  }
  writeIfChanged(manifestFile, `${JSON.stringify({ app: 'valmu', workspaceId, exportedAt: now.toISOString(), files: [...files].sort() }, null, 2)}\n`);
  return { files, written };
}

function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}
