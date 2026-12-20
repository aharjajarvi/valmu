// Entity links of stored Markdown on the server (task T-015; spec § 9 "Relations are never stored
// inside Markdown; [[links]] in text are stored as entity IDs", "A hand-typed link whose ID doesn't
// exist is … saved as plain text, never as a broken relation"; spec § 5 `Link`). Before a note's or
// a task's text is stored, every link whose target does not exist becomes plain text; after it is
// stored, its `link` rows are made equal to the links of the text, in the same transaction.
import type { LinkTarget, NoteType, TaskStatus } from '@valmu/schema';
import { type EntityRef, extractEntityLinks, unlinkUnresolved } from '@valmu/schema/markdown';
import type { Db } from '../db/sqlite.ts';
import { createEntity, deleteEntity, linkEntity, restoreEntity, updateEntity, type WriteContext } from '../entities/index.ts';

/** The table of each link type (`[[project:…]]` and `[[area:…]]` are both `container` rows). */
export const LINK_TABLES: Readonly<Record<EntityRef['type'], 'container' | 'task' | 'note' | 'person' | 'organization'>> = {
  project: 'container',
  area: 'container',
  task: 'task',
  note: 'note',
  person: 'person',
  organization: 'organization',
};

/** Whether the target of a link exists, live or in the trash. The Inbox is not a link target. */
export function targetExists(db: Db, ref: EntityRef): boolean {
  const table = LINK_TABLES[ref.type];
  if (table === 'container') return db.prepare("SELECT 1 FROM container WHERE id = ? AND kind IN ('project', 'area')").get(ref.id) !== undefined;
  return db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(ref.id) !== undefined;
}

/** The Markdown to store: every link to an item that does not exist becomes plain text. */
export function storedMarkdown(db: Db, markdown: string): string {
  return unlinkUnresolved(markdown, (ref) => targetExists(db, ref));
}

interface LinkRow {
  id: string;
  from_entity: string;
  to_id: string;
  deleted_at: string | null;
  version: number;
}

/**
 * Makes the live `link` rows of a note or a task equal to the links of its Markdown, through the
 * write path: a new target gets a row, a target that left the text has its row moved to the
 * trash, a target that came back has its row restored. Call inside `writeBatch`.
 */
export function syncLinks(ctx: WriteContext, fromEntity: 'note' | 'task' | 'meeting', fromId: string, markdown: string): void {
  const wanted = new Map<string, (typeof LINK_TABLES)[EntityRef['type']]>();
  for (const ref of extractEntityLinks(markdown)) {
    if (targetExists(ctx.db, ref)) wanted.set(ref.id, LINK_TABLES[ref.type]);
  }
  const rows = ctx.db.prepare('SELECT id, from_entity, to_id, deleted_at, version FROM link WHERE from_id = ? ORDER BY id').all(fromId) as LinkRow[];
  for (const row of rows) {
    if (wanted.has(row.to_id)) {
      let version = row.version;
      if (row.deleted_at !== null) version = Number(restoreEntity(ctx, linkEntity, row.id, { expectedVersion: version }).row.version);
      // T-020: a row from before a note ↔ meeting switch names the item's current table again.
      if (row.from_entity !== fromEntity) updateEntity(ctx, linkEntity, row.id, { fromEntity }, { expectedVersion: version, merge: false });
      wanted.delete(row.to_id);
    } else if (row.deleted_at === null) {
      deleteEntity(ctx, linkEntity, row.id, { expectedVersion: row.version });
    }
  }
  for (const [toId, toEntity] of wanted) createEntity(ctx, linkEntity, { fromEntity, fromId, toEntity, toId });
}

interface TargetRow {
  id: string;
  title: string | null;
  kind?: string;
  note_type?: NoteType | null;
  date?: string | null;
  container_id?: string | null;
  deleted_at: string | null;
  status?: TaskStatus;
  switched_away_at?: string | null;
}

function toTarget(type: LinkTarget['type'], r: TargetRow): LinkTarget {
  return {
    type,
    id: r.id,
    title: r.title,
    noteType: r.note_type ?? null,
    date: r.date ?? null,
    containerId: r.container_id ?? null,
    deleted: r.deleted_at !== null,
    // T-017: a task's live status, shown on the line that links to it (spec UC31).
    ...(r.status !== undefined ? { status: r.status } : {}),
  };
}

const TARGET_QUERIES: Readonly<Record<'container' | 'task' | 'note' | 'person' | 'organization', string>> = {
  container: "SELECT id, name AS title, kind, deleted_at FROM container WHERE kind IN ('project', 'area')",
  task: 'SELECT id, title, container_id, deleted_at, status FROM task',
  note: 'SELECT id, title, type AS note_type, date, container_id, deleted_at, switched_away_at FROM note',
  person: 'SELECT id, name AS title, deleted_at FROM person',
  organization: 'SELECT id, name AS title, deleted_at FROM organization',
};

/** The target of a link with its current title, or undefined when it does not exist. */
export function readTarget(db: Db, ref: EntityRef): LinkTarget | undefined {
  const table = LINK_TABLES[ref.type];
  const row = db.prepare(`${TARGET_QUERIES[table]} ${table === 'container' ? 'AND' : 'WHERE'} id = ?`).get(ref.id) as TargetRow | undefined;
  if (!row) return undefined;
  if (table === 'note' && row.switched_away_at) {
    // T-020: the note is a meeting now; a link to it names the meeting (the note page opens it).
    const m = db.prepare('SELECT title, date, container_id, deleted_at FROM meeting WHERE id = ?').get(ref.id) as
      | { title: string; date: string; container_id: string | null; deleted_at: string | null }
      | undefined;
    if (m) return toTarget('note', { id: row.id, title: m.title, note_type: 'note', date: m.date, container_id: m.container_id, deleted_at: m.deleted_at });
  }
  // A project switched to an area keeps its links: the type follows the item (UC30).
  const type = table === 'container' ? (row.kind as 'project' | 'area') : ref.type;
  return toTarget(type, row);
}

/** Every live link target, for the picker: projects and areas, people, organizations, notes, tasks. */
export function liveTargets(db: Db, types: ReadonlySet<LinkTarget['type']>): LinkTarget[] {
  const out: LinkTarget[] = [];
  const add = (table: keyof typeof TARGET_QUERIES, typeOf: (r: TargetRow) => LinkTarget['type']) => {
    const where = table === 'container' ? 'AND deleted_at IS NULL' : 'WHERE deleted_at IS NULL';
    // T-020: a note switched to a meeting is not offered as a note.
    const extra = table === 'note' ? " AND type <> 'journal' AND switched_away_at IS NULL" : '';
    for (const r of db.prepare(`${TARGET_QUERIES[table]} ${where}${extra}`).all() as TargetRow[]) {
      const type = typeOf(r);
      if (types.has(type)) out.push(toTarget(type, r));
    }
  };
  add('container', (r) => r.kind as 'project' | 'area');
  add('person', () => 'person');
  add('organization', () => 'organization');
  add('note', () => 'note');
  add('task', () => 'task');
  return out;
}
