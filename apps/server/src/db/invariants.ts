// Data invariants (spec § 12.3): one shared module, used by the migration tests, by the updater
// (spec § 12.1 step 5) and by the running app (`GET /api/health`).
//
// An invariant names the database kinds it applies to and the tables it reads. It is skipped on a
// database that does not have those tables yet (an older schema version); a skipped invariant is
// not counted as checked. A new rule of spec § 12.3 is a new entry in INVARIANTS, with a test
// whose title is the rule's text (spec § 12.8).
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  ATTENTION_SETTING_RANGES,
  CAPTURE_CODE_PATTERN,
  CapturePrefix,
  CUSTOM_FIELD_TYPES,
  CustomThemeName,
  GuestName,
  guestNameKey,
  isFeatureKey,
  isHttpUrl,
  isTimeOfDay,
  isUlid,
  isValidRrule,
  isUrlTemplate,
  isUtcTimestamp,
  isValidTimeZone,
  pathRefusal,
  tagNameKey,
  tasksOnCycles,
  themeNameKey,
  ViewDefinition,
} from '@valmu/schema';
import type { DatabaseKind } from '@valmu/schema/migrations';
import { extractEntityLinks } from '@valmu/schema/markdown';
import { COMMON_COLUMNS } from '@valmu/schema/tables';
import { hashFile, storedFilePath } from '../attachments/store.ts';
import { targetExists } from '../notes/links.ts';
import { searchIndexProblems } from '../search/maintenance.ts';
import { listTables } from './content.ts';
import type { Db } from './sqlite.ts';
import { ident, WORKSPACE_DB_FILE } from './sqlite.ts';

/** The columns of the thresholds of T-021 (workspace schema 14), by the key of `AttentionSettings`. */
export const ATTENTION_COLUMNS = {
  priorityOneLimit: 'priority_one_limit',
  waitingNudgeDays: 'waiting_nudge_days',
  staleDays: 'stale_days',
  dueSoonDays: 'due_soon_days',
  attentionListSize: 'attention_list_size',
} as const;

export interface InvariantContext {
  kind: DatabaseKind;
  db: Db;
  /** The data directory. Needed by invariants that look at files. */
  dataDir?: string;
  /** For a workspace database: the open instance database, for references across files (spec § 3.1). */
  instanceDb?: Db;
  /** For a workspace database: its ID in the instance registry. */
  workspaceId?: string;
  /** For a workspace database: its folder, relative to the data directory (T-016: the attachment files are in it). */
  workspaceDir?: string;
  /**
   * T-036: how `attachment-files` looks at a stored file. `hash` (the default) reads the whole file:
   * existence, size and SHA-256. `size` checks existence and size only; the normal start uses it, and
   * the background hash ([`background-hash.ts`](../attachments/background-hash.ts)) reads every file
   * afterwards. The verification of an update always uses `hash` (`update.ts`).
   */
  attachmentCheck?: 'hash' | 'size';
}

/** A copied attachment row, as `attachment-files` reads it. */
export interface StoredAttachmentRow {
  id: string;
  sha256: string;
  size: number;
}

/**
 * The problems of one copied attachment row with the file found for its hash (T-016, T-036): `null`
 * when there is no file; `sha256` undefined when the file was not read. The same lines come from the
 * invariant and from the background hash.
 */
export function attachmentFileProblems(r: StoredAttachmentRow, file: { size: number; sha256?: string } | null): string[] {
  if (!file) return [`attachment ${r.id}: no file ${r.sha256} in the attachment folder`];
  if (file.sha256 !== undefined && file.sha256 !== r.sha256) return [`attachment ${r.id}: the file ${r.sha256} has the sha256 ${file.sha256}`];
  if (file.size !== r.size) return [`attachment ${r.id}: size ${r.size}, but the file has ${file.size} bytes`];
  return [];
}

/** Every copied attachment row of a workspace database, live or in the trash, by hash. */
export function storedAttachmentRows(db: Db): StoredAttachmentRow[] {
  return db.prepare("SELECT id, sha256, size FROM attachment WHERE storage = 'copy' ORDER BY sha256, id").all() as StoredAttachmentRow[];
}

export interface Invariant {
  /** Stable kebab-case ID. */
  id: string;
  /** The rule, as written in spec § 12.3 or § 3.1. */
  text: string;
  appliesTo: readonly DatabaseKind[];
  /** Tables of `db` the check reads; the invariant is skipped when one is missing. */
  tables: readonly string[];
  /** Tables of the instance database the check reads (workspace invariants only). */
  instanceTables?: readonly string[];
  /** Context fields the check needs; the invariant is skipped when one is missing. */
  needs?: readonly ('dataDir' | 'workspaceId' | 'instanceDb' | 'workspaceDir')[];
  /** Returns one line per violation; empty when the invariant holds. */
  check(ctx: InvariantContext): string[];
}

/** T-020: the column of workspace schema 17 that marks the hidden half of an item switched between note and meeting. */
const SWITCHED = 'switched_away_at';

/** Whether a table has a column (a database of an older schema may not have it yet). */
function hasColumn(db: Db, table: string, column: string): boolean {
  return (db.prepare(`SELECT name FROM pragma_table_info(?)`).pluck().all(table) as string[]).includes(column);
}

function hasTables(db: Db, tables: readonly string[]): boolean {
  // sqlite_schema, not listTables: the search index tables are not in that list (T-028).
  const present = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all() as string[]);
  return tables.every((t) => present.has(t));
}

/** The audit log (spec § 5). Its rows have the common columns too. */
const AUDIT_LOG = 'audit_log';
/** The table that workspace schema 4 (T-010) adds; its presence marks the rules of that schema. */
const FOLDER = 'folder';
/** Tables whose `user_id` column holds an instance user ID (spec § 3.1: `Person.user_id`). */
export const USER_ID_TABLES: ReadonlySet<string> = new Set([AUDIT_LOG, 'pin', 'person']);
/** Other columns that hold an instance user ID, by table (T-019: the owner of a saved view). */
export const OTHER_USER_COLUMNS: Readonly<Record<string, readonly string[]>> = { saved_view: ['owner_user_id'] };
/** The tables of workspace schema 9 (T-017): meetings, series, the agenda backlog, outcomes and decisions. */
const MEETING_TABLES = ['meeting_series', 'meeting', 'agenda_topic', 'agenda_topic_outcome', 'decision'] as const;

export const INVARIANTS: readonly Invariant[] = [
  {
    id: 'foreign-keys',
    text: 'no foreign key points to a missing row',
    appliesTo: ['instance', 'workspace'],
    tables: [],
    check: ({ db }) =>
      (db.prepare('PRAGMA foreign_key_check').all() as { table: string; rowid: number; parent: string }[]).map(
        (r) => `${r.table} row ${r.rowid} points to a missing ${r.parent} row`,
      ),
  },
  {
    id: 'workspace-files',
    text: 'no foreign key points to a missing row: every registered workspace has its database file',
    appliesTo: ['instance'],
    tables: ['workspace'],
    needs: ['dataDir'],
    check: ({ db, dataDir = '' }) => {
      const rows = db.prepare(`SELECT id, dir FROM ${ident('workspace')} ORDER BY id`).all() as { id: string; dir: string }[];
      return rows
        .filter((r) => !existsSync(path.join(dataDir, r.dir, WORKSPACE_DB_FILE)))
        .map((r) => `workspace ${r.id}: no database file ${r.dir}/${WORKSPACE_DB_FILE}`);
    },
  },
  {
    id: 'workspace-identity',
    text: 'no foreign key points to a missing row: the workspace settings name the workspace ID of the registry',
    appliesTo: ['workspace'],
    tables: ['workspace_settings'],
    needs: ['workspaceId'],
    check: ({ db, workspaceId }) => {
      const rows = db.prepare('SELECT workspace_id FROM workspace_settings').pluck().all() as string[];
      if (rows.length !== 1) return [`workspace ${workspaceId}: ${rows.length} settings rows, expected 1`];
      return rows[0] === workspaceId ? [] : [`workspace ${workspaceId}: its settings name workspace ${rows[0]}`];
    },
  },
  {
    id: 'user-references',
    text: 'no foreign key points to a missing row: created_by, updated_by and audit_log.user_id hold a user ID of the instance database (spec § 3.1), and so do pin.user_id, person.user_id and saved_view.owner_user_id',
    appliesTo: ['workspace'],
    tables: ['workspace_settings'],
    instanceTables: ['user'],
    needs: ['instanceDb'],
    check: ({ db, instanceDb }) => {
      if (!instanceDb) return [];
      const users = new Set(instanceDb.prepare(`SELECT id FROM ${ident('user')}`).pluck().all() as string[]);
      // Every table with created_by or updated_by, and the user of each audit-log row.
      const problems: string[] = [];
      for (const t of listTables(db)) {
        const userColumns = t.columns.filter(
          (c) => c === 'created_by' || c === 'updated_by' || (USER_ID_TABLES.has(t.name) && c === 'user_id') || (OTHER_USER_COLUMNS[t.name] ?? []).includes(c),
        );
        for (const column of userColumns) {
          const values = db
            .prepare(`SELECT DISTINCT ${ident(column)} FROM ${ident(t.name)} WHERE ${ident(column)} IS NOT NULL`)
            .pluck()
            .all() as string[];
          for (const v of values) if (!users.has(v)) problems.push(`${t.name}.${column} = ${v} is not a user of the instance`);
        }
      }
      return problems;
    },
  },
  {
    id: 'common-columns',
    text: 'every row of an entity table has a ULID id, UTC timestamps, updated_at and deleted_at not before created_at, and version 1 or more (spec § 5, § 3.3)',
    appliesTo: ['workspace'],
    // Entity tables arrive with the audit log (workspace schema 2).
    tables: [AUDIT_LOG],
    check: ({ db }) => {
      const problems: string[] = [];
      for (const table of entityTables(db)) {
        const rows = db
          .prepare(`SELECT id, created_at, updated_at, deleted_at, version FROM ${ident(table)} ORDER BY id`)
          .all() as { id: unknown; created_at: unknown; updated_at: unknown; deleted_at: unknown; version: unknown }[];
        for (const r of rows) {
          const where = `${table} ${String(r.id)}`;
          if (!isUlid(r.id)) problems.push(`${where}: id is not a ULID`);
          if (!isUtcTimestamp(r.created_at)) problems.push(`${where}: created_at ${String(r.created_at)} is not a UTC timestamp`);
          if (!isUtcTimestamp(r.updated_at)) problems.push(`${where}: updated_at ${String(r.updated_at)} is not a UTC timestamp`);
          else if (typeof r.created_at === 'string' && r.updated_at < r.created_at) problems.push(`${where}: updated_at is before created_at`);
          if (r.deleted_at !== null) {
            if (!isUtcTimestamp(r.deleted_at)) problems.push(`${where}: deleted_at ${String(r.deleted_at)} is not a UTC timestamp`);
            else if (typeof r.created_at === 'string' && r.deleted_at < r.created_at) problems.push(`${where}: deleted_at is before created_at`);
          }
          if (!(typeof r.version === 'number' && Number.isInteger(r.version) && r.version >= 1)) {
            problems.push(`${where}: version ${String(r.version)} is not 1 or more`);
          }
        }
      }
      return problems;
    },
  },
  {
    id: 'audit-log',
    text: 'every item has its history: its first audit-log row is its create, version numbers run 1, 2, 3… without gaps, the newest row matches the item (time, user, trash state), and every write is counted once',
    appliesTo: ['workspace'],
    tables: [AUDIT_LOG],
    check: ({ db }) => auditLogProblems(db),
  },
  {
    id: 'workspace-owner',
    text: 'every registered workspace has at least one owner (spec § 3.1: memberships with role owner, editor or viewer)',
    appliesTo: ['instance'],
    tables: ['workspace', 'membership'],
    check: ({ db }) =>
      (
        db
          .prepare(
            `SELECT w.id FROM ${ident('workspace')} w WHERE NOT EXISTS (SELECT 1 FROM membership m WHERE m.workspace_id = w.id AND m.role = 'owner') ORDER BY w.id`,
          )
          .pluck()
          .all() as string[]
      ).map((id) => `workspace ${id} has no owner`),
  },
  {
    id: 'custom-themes',
    text: 'a custom theme has a name that no other theme of its user has (ignoring case), the base light or dark and five #rrggbb colours; the custom theme in use is one of the user\'s own, and the stored theme is its base (spec § 5 CustomTheme, § 6.2)',
    appliesTo: ['instance'],
    tables: ['custom_theme', 'user_setting'],
    check: ({ db }) => {
      const problems: string[] = [];
      const themes = db.prepare('SELECT id, user_id, name, base, background, panel, line, text, secondary_text FROM custom_theme ORDER BY id').all() as Record<string, string>[];
      const names = new Set<string>();
      for (const t of themes) {
        const where = `custom_theme ${t['id']}`;
        const name = t['name'] ?? '';
        if (!CustomThemeName.safeParse(name).success || name !== name.trim()) problems.push(`${where}: the name is not valid`);
        const key = `${t['user_id']} ${themeNameKey(name)}`;
        if (names.has(key)) problems.push(`${where}: another theme of the user has the same name`);
        names.add(key);
        if (t['base'] !== 'light' && t['base'] !== 'dark') problems.push(`${where}: base ${t['base']} is not light or dark`);
        for (const column of ['background', 'panel', 'line', 'text', 'secondary_text']) {
          if (!/^#[0-9a-f]{6}$/.test(t[column] ?? '')) problems.push(`${where}: ${column} ${t[column]} is not a colour #rrggbb`);
        }
      }
      const byId = new Map(themes.map((t) => [t['id'], t]));
      const uses = db.prepare('SELECT user_id, theme, custom_theme_id FROM user_setting WHERE custom_theme_id IS NOT NULL ORDER BY user_id').all() as {
        user_id: string;
        theme: string;
        custom_theme_id: string;
      }[];
      for (const u of uses) {
        const theme = byId.get(u.custom_theme_id);
        if (theme?.['user_id'] !== u.user_id) problems.push(`user_setting ${u.user_id}: ${u.custom_theme_id} is not a theme of the user`);
        else if (theme['base'] !== u.theme) problems.push(`user_setting ${u.user_id}: theme ${u.theme} is not the base of the custom theme ${u.custom_theme_id}`);
      }
      return problems;
    },
  },
  {
    id: 'workspace-settings',
    text: 'the workspace settings are valid: a #rrggbb accent colour, an IANA time zone, an ISO 4217 currency, VAT 0-100 %, a capture prefix like tn: or none, and a set of known optional features (spec § 3.1)',
    appliesTo: ['workspace'],
    // The settings columns arrive with workspace schema 3.
    tables: ['workspace_settings'],
    check: ({ db }) => {
      const columns = new Set(listTables(db).find((t) => t.name === 'workspace_settings')?.columns ?? []);
      if (!columns.has('enabled_features_json')) return [];
      const rows = db
        .prepare('SELECT accent_colour, time_zone, currency, vat_basis_points, capture_prefix, enabled_features_json FROM workspace_settings')
        .all() as {
        accent_colour: unknown;
        time_zone: unknown;
        currency: unknown;
        vat_basis_points: unknown;
        capture_prefix: unknown;
        enabled_features_json: unknown;
      }[];
      const problems: string[] = [];
      for (const r of rows) {
        if (typeof r.accent_colour !== 'string' || !/^#[0-9a-f]{6}$/.test(r.accent_colour)) problems.push(`accent_colour ${String(r.accent_colour)} is not #rrggbb`);
        if (typeof r.time_zone !== 'string' || !isValidTimeZone(r.time_zone)) problems.push(`time_zone ${String(r.time_zone)} is not an IANA time zone`);
        if (typeof r.currency !== 'string' || !/^[A-Z]{3}$/.test(r.currency)) problems.push(`currency ${String(r.currency)} is not an ISO 4217 code`);
        if (!(typeof r.vat_basis_points === 'number' && Number.isInteger(r.vat_basis_points) && r.vat_basis_points >= 0 && r.vat_basis_points <= 10_000)) {
          problems.push(`vat_basis_points ${String(r.vat_basis_points)} is not 0-10000`);
        }
        if (r.capture_prefix !== null && !(typeof r.capture_prefix === 'string' && CapturePrefix.safeParse(r.capture_prefix).success)) {
          problems.push(`capture_prefix ${String(r.capture_prefix)} is not a capture prefix`);
        }
        let features: unknown;
        try {
          features = JSON.parse(String(r.enabled_features_json));
        } catch {
          features = undefined;
        }
        if (!Array.isArray(features)) {
          problems.push('enabled_features_json is not a JSON array');
          continue;
        }
        for (const f of features) if (!isFeatureKey(f)) problems.push(`enabled_features_json names an unknown feature ${JSON.stringify(f)}`);
        if (new Set(features).size !== features.length) problems.push('enabled_features_json names a feature twice');
      }
      return problems;
    },
  },
  {
    id: 'backup-settings',
    text: 'the backup and export settings are valid: each folder is empty or an absolute path (Windows or POSIX form, so a moved workspace still passes), and the nightly export is on only with an export folder (T-029)',
    appliesTo: ['workspace'],
    // The columns arrive with workspace schema 12.
    tables: ['workspace_settings'],
    check: ({ db }) => {
      const columns = new Set(listTables(db).find((t) => t.name === 'workspace_settings')?.columns ?? []);
      if (!columns.has('export_enabled')) return [];
      const rows = db.prepare('SELECT backup_dir, export_dir, export_enabled FROM workspace_settings').all() as {
        backup_dir: unknown;
        export_dir: unknown;
        export_enabled: unknown;
      }[];
      const absolute = (p: unknown) => typeof p === 'string' && /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(p);
      const problems: string[] = [];
      for (const r of rows) {
        if (r.backup_dir !== null && !absolute(r.backup_dir)) problems.push('backup_dir is not an absolute path');
        if (r.export_dir !== null && !absolute(r.export_dir)) problems.push('export_dir is not an absolute path');
        if (r.export_enabled === 1 && r.export_dir === null) problems.push('the export is on without an export folder');
      }
      return problems;
    },
  },
  {
    id: 'attention-settings',
    text: 'the thresholds of the rules engine are whole numbers in their ranges: priority-1 limit 1-99, waiting nudge 1-365 days, staleness 1-3650 days, due soon 1-365 days, the "Needs attention" list 1-50 items (T-021, spec § 7)',
    appliesTo: ['workspace'],
    // The columns arrive with workspace schema 14.
    tables: ['workspace_settings'],
    check: ({ db }) => {
      const columns = new Set(listTables(db).find((t) => t.name === 'workspace_settings')?.columns ?? []);
      if (!columns.has('attention_list_size')) return [];
      const rows = db.prepare(`SELECT ${Object.values(ATTENTION_COLUMNS).join(', ')} FROM workspace_settings`).all() as Record<string, unknown>[];
      const problems: string[] = [];
      for (const r of rows) {
        for (const [key, column] of Object.entries(ATTENTION_COLUMNS) as [keyof typeof ATTENTION_COLUMNS, string][]) {
          const v = r[column];
          const { min, max } = ATTENTION_SETTING_RANGES[key];
          if (!(typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max)) problems.push(`${column} ${String(v)} is not a whole number ${min}-${max}`);
        }
      }
      return problems;
    },
  },
  {
    id: 'one-inbox',
    text: 'at most one Inbox container per workspace; from workspace schema 4 on, every workspace has exactly one Inbox, and it is not in the trash (D-025)',
    appliesTo: ['workspace'],
    tables: ['container', 'workspace_settings'],
    check: ({ db }) => {
      const n = db.prepare("SELECT count(*) FROM container WHERE kind = 'inbox'").pluck().get() as number;
      if (n > 1) return [`${n} Inbox containers`];
      // Schema 4 (T-010) creates the Inbox of every workspace; before it, none is required. A
      // new file has no settings row while its migrations run, and then no Inbox either.
      if (!hasTables(db, [FOLDER])) return [];
      const settings = db.prepare('SELECT count(*) FROM workspace_settings').pluck().get() as number;
      if (n !== settings) return [`${n} Inbox containers for ${settings} workspace settings row(s); expected exactly one per workspace`];
      const trashed = db.prepare("SELECT count(*) FROM container WHERE kind = 'inbox' AND deleted_at IS NOT NULL").pluck().get() as number;
      return trashed > 0 ? ['the Inbox is in the trash'] : [];
    },
  },
  {
    id: 'folder-tree',
    text: 'the folders form a tree: no folder is its own ancestor, a live folder is in a live folder or at the top level, and a live project or area is in a live folder or at the top level (spec UC30)',
    appliesTo: ['workspace'],
    tables: [FOLDER, 'container'],
    check: ({ db }) => {
      const problems: string[] = [];
      const folders = db.prepare('SELECT id, parent_folder_id, deleted_at FROM folder ORDER BY id').all() as {
        id: string;
        parent_folder_id: string | null;
        deleted_at: string | null;
      }[];
      const byId = new Map(folders.map((f) => [f.id, f]));
      for (const f of folders) {
        const seen = new Set<string>([f.id]);
        for (let p = f.parent_folder_id; p !== null; p = byId.get(p)?.parent_folder_id ?? null) {
          if (seen.has(p)) {
            problems.push(`folder ${f.id} is inside itself`);
            break;
          }
          seen.add(p);
        }
        const parent = f.parent_folder_id === null ? undefined : byId.get(f.parent_folder_id);
        if (f.deleted_at === null && parent && parent.deleted_at !== null) problems.push(`folder ${f.id} is live inside folder ${parent.id}, which is in the trash`);
      }
      const items = db
        .prepare("SELECT id, folder_id FROM container WHERE kind IN ('project', 'area') AND deleted_at IS NULL AND folder_id IS NOT NULL ORDER BY id")
        .all() as { id: string; folder_id: string }[];
      for (const item of items) {
        if (byId.get(item.folder_id)?.deleted_at !== null) problems.push(`container ${item.id} is live inside folder ${item.folder_id}, which is in the trash`);
      }
      return problems;
    },
  },
  {
    id: 'capture-codes',
    text: 'a capture code is 1-12 letters or digits in lower case, only projects and areas have one, and no two of them share it (spec UC32)',
    appliesTo: ['workspace'],
    tables: [FOLDER, 'container'],
    check: ({ db }) => {
      const rows = db.prepare('SELECT id, kind, capture_code FROM container WHERE capture_code IS NOT NULL ORDER BY id').all() as {
        id: string;
        kind: string;
        capture_code: string;
      }[];
      const problems: string[] = [];
      const seen = new Map<string, string>();
      for (const r of rows) {
        if (r.kind === 'inbox') problems.push(`the Inbox ${r.id} has a capture code`);
        if (!CAPTURE_CODE_PATTERN.test(r.capture_code) || r.capture_code !== r.capture_code.toLowerCase()) {
          problems.push(`container ${r.id}: capture code ${r.capture_code} is not 1-12 lower-case letters or digits`);
        }
        const other = seen.get(r.capture_code.toLowerCase());
        if (other) problems.push(`containers ${other} and ${r.id} share the capture code ${r.capture_code}`);
        seen.set(r.capture_code.toLowerCase(), r.id);
      }
      return problems;
    },
  },
  {
    id: 'pins',
    text: 'every pin points to a project or an area, never to the Inbox (spec UC30)',
    appliesTo: ['workspace'],
    tables: ['pin', 'container'],
    check: ({ db }) =>
      (
        db
          .prepare("SELECT p.id FROM pin p JOIN container c ON c.id = p.container_id WHERE c.kind NOT IN ('project', 'area') ORDER BY p.id")
          .pluck()
          .all() as string[]
      ).map((id) => `pin ${id} points to the Inbox`),
  },
  {
    id: 'task-container',
    text: 'every task has an existing container: a project, an area or the Inbox (spec § 5, § 12.3)',
    appliesTo: ['workspace'],
    tables: ['task', 'container'],
    check: ({ db }) =>
      (
        db
          .prepare('SELECT t.id, t.container_id FROM task t LEFT JOIN container c ON c.id = t.container_id WHERE c.id IS NULL ORDER BY t.id')
          .all() as { id: string; container_id: string | null }[]
      ).map((r) => (r.container_id === null ? `task ${r.id} has no container` : `task ${r.id} points to a missing container ${r.container_id}`)),
  },
  {
    id: 'subtasks',
    text: "a subtask's parent exists, is in the same container, and is not itself a subtask (spec UC25, § 12.3); a subtask in the trash may keep the container it was deleted from",
    appliesTo: ['workspace'],
    tables: ['task'],
    check: ({ db }) => {
      const rows = db
        .prepare(
          `SELECT s.id, s.container_id, s.deleted_at, p.id AS parent_id, p.container_id AS parent_container, p.parent_task_id AS grandparent
           FROM task s LEFT JOIN task p ON p.id = s.parent_task_id WHERE s.parent_task_id IS NOT NULL ORDER BY s.id`,
        )
        .all() as { id: string; container_id: string; deleted_at: string | null; parent_id: string | null; parent_container: string | null; grandparent: string | null }[];
      const problems: string[] = [];
      for (const r of rows) {
        if (r.parent_id === null) {
          problems.push(`task ${r.id}: its parent task does not exist`);
          continue;
        }
        if (r.grandparent !== null) problems.push(`task ${r.id}: its parent ${r.parent_id} is itself a subtask`);
        if (r.deleted_at === null && r.parent_container !== r.container_id) {
          problems.push(`task ${r.id} is in container ${r.container_id}, its parent ${r.parent_id} in ${r.parent_container}`);
        }
      }
      return problems;
    },
  },
  {
    id: 'waiting-on',
    text: 'a task waits on someone only while its status is waiting, on at most one person or organization, and since a UTC time between its creation and its last change (spec § 5 WaitingOn)',
    appliesTo: ['workspace'],
    tables: ['task', 'person', 'organization'],
    check: ({ db }) => {
      const rows = db
        .prepare(
          "SELECT id, status, created_at, updated_at, waiting_person_id, waiting_organization_id, waiting_since FROM task WHERE status = 'waiting' OR waiting_since IS NOT NULL OR waiting_person_id IS NOT NULL OR waiting_organization_id IS NOT NULL ORDER BY id",
        )
        .all() as {
        id: string;
        status: string;
        created_at: string;
        updated_at: string;
        waiting_person_id: string | null;
        waiting_organization_id: string | null;
        waiting_since: unknown;
      }[];
      const problems: string[] = [];
      for (const r of rows) {
        const where = `task ${r.id}`;
        if (r.status !== 'waiting') {
          problems.push(`${where} is ${r.status} but has a waiting-on person, organization or time`);
          continue;
        }
        if (r.waiting_person_id !== null && r.waiting_organization_id !== null) problems.push(`${where} waits on a person and an organization`);
        if (!isUtcTimestamp(r.waiting_since)) problems.push(`${where}: waiting_since ${String(r.waiting_since)} is not a UTC timestamp`);
        else if (r.waiting_since < r.created_at || r.waiting_since > r.updated_at) problems.push(`${where}: waiting_since is outside its creation and last change`);
      }
      return problems;
    },
  },
  {
    id: 'note-container',
    text: 'every note (except journal) has an existing container (spec § 12.3): a project, an area or the Inbox; a log entry has a date; a journal page belongs to a date and to no container or folder (spec § 5 Note). From workspace schema 17 on (T-020, spec UC31) a note or reference note may stand alone instead: no container, in a folder or at the top level; a log entry always has a container',
    appliesTo: ['workspace'],
    tables: ['note', 'container'],
    check: ({ db }) => {
      const standalone = hasColumn(db, 'note', SWITCHED);
      const rows = db
        .prepare('SELECT n.id, n.type, n.container_id, n.folder_id, n.date, c.id AS found FROM note n LEFT JOIN container c ON c.id = n.container_id ORDER BY n.id')
        .all() as { id: string; type: string; container_id: string | null; folder_id: string | null; date: string | null; found: string | null }[];
      const problems: string[] = [];
      for (const r of rows) {
        const where = `note ${r.id} (${r.type})`;
        if (r.type === 'journal') {
          if (r.container_id !== null || r.folder_id !== null) problems.push(`${where} is in a container or folder`);
          if (r.date === null) problems.push(`${where} has no date`);
          continue;
        }
        // T-020: a note or reference note may stand alone (schema 17); a log entry never does.
        if (r.container_id === null) {
          if (!standalone || r.type === 'log') problems.push(`${where} has no container`);
        } else if (r.found === null) problems.push(`${where} points to a missing container ${r.container_id}`);
        if (r.type === 'log' && r.date === null) problems.push(`${where} has no date`);
      }
      return problems;
    },
  },
  {
    id: 'journal-pages',
    text: 'one journal page per day: at most one live journal page has a date (spec UC14)',
    appliesTo: ['workspace'],
    tables: ['note'],
    check: ({ db }) =>
      (
        db
          .prepare("SELECT date, count(*) AS n FROM note WHERE type = 'journal' AND deleted_at IS NULL GROUP BY date HAVING count(*) > 1 ORDER BY date")
          .all() as { date: string; n: number }[]
      ).map((r) => `${r.n} live journal pages for ${r.date}`),
  },
  {
    id: 'entity-links',
    text: 'every entity link inside Markdown ([[type:id|…]]) resolves to a row (live or soft-deleted) (spec § 12.3); so does every @[person:id|…] mention',
    appliesTo: ['workspace'],
    tables: ['note', 'task', 'link'],
    check: ({ db }) => {
      const problems: string[] = [];
      for (const { entity, id, body } of markdownSources(db)) {
        for (const ref of extractEntityLinks(body)) {
          if (!targetExists(db, ref)) problems.push(`${entity} ${id} links to ${ref.type} ${ref.id}, which does not exist`);
        }
      }
      return problems;
    },
  },
  {
    id: 'link-rows',
    text: 'the live link rows of every note, task and meeting are exactly the entity links of its Markdown, and every link row points from and to an existing row (spec § 5 Link)',
    appliesTo: ['workspace'],
    tables: ['note', 'task', 'link'],
    check: ({ db }) => {
      const problems: string[] = [];
      const live = new Map<string, Set<string>>();
      const rows = db.prepare('SELECT id, from_entity, from_id, to_entity, to_id, deleted_at FROM link ORDER BY id').all() as {
        id: string;
        from_entity: string;
        from_id: string;
        to_entity: string;
        to_id: string;
        deleted_at: string | null;
      }[];
      for (const r of rows) {
        if (db.prepare(`SELECT 1 FROM ${ident(r.from_entity)} WHERE id = ?`).get(r.from_id) === undefined) problems.push(`link ${r.id}: no ${r.from_entity} ${r.from_id}`);
        if (db.prepare(`SELECT 1 FROM ${ident(r.to_entity)} WHERE id = ?`).get(r.to_id) === undefined) problems.push(`link ${r.id}: no ${r.to_entity} ${r.to_id}`);
        if (r.deleted_at !== null) continue;
        const set = live.get(r.from_id) ?? new Set<string>();
        set.add(r.to_id);
        live.set(r.from_id, set);
      }
      for (const { entity, id, body } of markdownSources(db)) {
        const wanted = new Set(
          extractEntityLinks(body)
            .filter((ref) => targetExists(db, ref))
            .map((ref) => ref.id),
        );
        const have = live.get(id) ?? new Set<string>();
        live.delete(id);
        for (const to of wanted) if (!have.has(to)) problems.push(`${entity} ${id} links to ${to} in its text but has no live link row`);
        for (const to of have) if (!wanted.has(to)) problems.push(`${entity} ${id} has a live link row to ${to} that its text does not have`);
      }
      for (const [from, set] of live) problems.push(`${set.size} live link row(s) from ${from}, which has no text`);
      return problems;
    },
  },
  {
    id: 'task-source',
    text: "no foreign key points to a missing row: a task's source_ref names an existing note, log entry or journal page (spec § 5 Task.source_ref), or from workspace schema 9 on a meeting (T-017)",
    appliesTo: ['workspace'],
    tables: ['task', 'note'],
    check: ({ db }) => {
      const meetings = hasTables(db, ['meeting']);
      return (
        db
          .prepare(
            `SELECT t.id, t.source_ref FROM task t LEFT JOIN note n ON n.id = t.source_ref
             WHERE t.source_ref IS NOT NULL AND n.id IS NULL ${meetings ? 'AND NOT EXISTS (SELECT 1 FROM meeting m WHERE m.id = t.source_ref)' : ''} ORDER BY t.id`,
          )
          .all() as { id: string; source_ref: string }[]
      ).map((r) => `task ${r.id}: source_ref ${r.source_ref} is not a note${meetings ? ' or a meeting' : ''}`);
    },
  },
  {
    id: 'trash-containers',
    text: 'no live task is in a project or area that is in the trash: deleting a project or area moves its tasks to the trash with it (spec UC28)',
    appliesTo: ['workspace'],
    tables: ['task', 'container'],
    check: ({ db }) =>
      (
        db
          .prepare('SELECT t.id, t.container_id FROM task t JOIN container c ON c.id = t.container_id WHERE t.deleted_at IS NULL AND c.deleted_at IS NOT NULL ORDER BY t.id')
          .all() as { id: string; container_id: string }[]
      ).map((r) => `task ${r.id} is live in container ${r.container_id}, which is in the trash`),
  },
  {
    id: 'trash-note-containers',
    text: 'no live note is in a project or area that is in the trash: deleting a project or area moves its notes and log entries to the trash with it (spec UC28, T-015)',
    appliesTo: ['workspace'],
    tables: ['note', 'container'],
    check: ({ db }) =>
      (
        db
          .prepare('SELECT n.id, n.container_id FROM note n JOIN container c ON c.id = n.container_id WHERE n.deleted_at IS NULL AND c.deleted_at IS NOT NULL ORDER BY n.id')
          .all() as { id: string; container_id: string }[]
      ).map((r) => `note ${r.id} is live in container ${r.container_id}, which is in the trash`),
  },
  {
    id: 'site-codes',
    text: "a site's capture code is 1-12 letters or digits in lower case, and no two sites share it (spec UC32)",
    appliesTo: ['workspace'],
    tables: ['site'],
    check: ({ db }) => {
      const rows = db.prepare('SELECT id, capture_code FROM site WHERE capture_code IS NOT NULL ORDER BY id').all() as { id: string; capture_code: string }[];
      const problems: string[] = [];
      const seen = new Map<string, string>();
      for (const r of rows) {
        if (!CAPTURE_CODE_PATTERN.test(r.capture_code) || r.capture_code !== r.capture_code.toLowerCase()) {
          problems.push(`site ${r.id}: capture code ${r.capture_code} is not 1-12 lower-case letters or digits`);
        }
        const other = seen.get(r.capture_code.toLowerCase());
        if (other) problems.push(`sites ${other} and ${r.id} share the capture code ${r.capture_code}`);
        seen.set(r.capture_code.toLowerCase(), r.id);
      }
      return problems;
    },
  },
  {
    id: 'site-references',
    text: 'no live task, project, area or location points to a site in the trash: a site in use cannot be deleted, and a merge moves everything to the other site (spec UC32)',
    appliesTo: ['workspace'],
    tables: ['site', 'location', 'task', 'container'],
    check: ({ db }) => {
      const problems: string[] = [];
      for (const table of ['task', 'container', 'location'] as const) {
        const rows = db
          .prepare(`SELECT t.id, t.site_id FROM ${table} t JOIN site s ON s.id = t.site_id WHERE t.deleted_at IS NULL AND s.deleted_at IS NOT NULL ORDER BY t.id`)
          .all() as { id: string; site_id: string }[];
        for (const r of rows) problems.push(`${table} ${r.id} is live and points to site ${r.site_id}, which is in the trash`);
      }
      return problems;
    },
  },
  {
    id: 'meeting-outcomes',
    text: 'every meeting outcome row points to a topic and a meeting of the same series (spec § 12.3)',
    appliesTo: ['workspace'],
    tables: [...MEETING_TABLES],
    check: ({ db }) =>
      (
        db
          .prepare(
            `SELECT o.id, o.topic_id, o.meeting_id, t.series_id AS topic_series, m.series_id AS meeting_series FROM agenda_topic_outcome o
             LEFT JOIN agenda_topic t ON t.id = o.topic_id LEFT JOIN meeting m ON m.id = o.meeting_id
             WHERE t.id IS NULL OR m.id IS NULL OR m.series_id IS NULL OR m.series_id <> t.series_id ORDER BY o.id`,
          )
          .all() as { id: string; topic_id: string; meeting_id: string; topic_series: string | null; meeting_series: string | null }[]
      ).map((r) =>
        r.topic_series === null || r.meeting_series === null
          ? `agenda_topic_outcome ${r.id}: no topic ${r.topic_id} or no meeting of a series ${r.meeting_id}`
          : `agenda_topic_outcome ${r.id}: topic ${r.topic_id} is in series ${r.topic_series}, meeting ${r.meeting_id} in ${r.meeting_series}`,
      ),
  },
  {
    id: 'agenda-topics',
    text: 'a live agenda topic is closed exactly while it has a live "discussed" outcome: discussing a topic closes it, carrying it over keeps it queued for the next meeting (spec UC5)',
    appliesTo: ['workspace'],
    tables: [...MEETING_TABLES],
    check: ({ db }) =>
      (
        db
          .prepare(
            `SELECT t.id, t.state, EXISTS (SELECT 1 FROM agenda_topic_outcome o WHERE o.topic_id = t.id AND o.outcome = 'discussed' AND o.deleted_at IS NULL) AS discussed
             FROM agenda_topic t WHERE t.deleted_at IS NULL ORDER BY t.id`,
          )
          .all() as { id: string; state: string; discussed: number }[]
      )
        .filter((r) => (r.state === 'closed') !== (r.discussed === 1))
        .map((r) => `agenda_topic ${r.id} is ${r.state} but has ${r.discussed === 1 ? 'a' : 'no'} live discussed outcome`),
  },
  {
    id: 'meeting-attendees',
    text: 'no foreign key points to a missing row: the attendees of a meeting and the default attendees of a series are a JSON array of existing people, each once (spec § 5 attendees (Person[]))',
    appliesTo: ['workspace'],
    tables: [...MEETING_TABLES, 'person'],
    check: ({ db }) => {
      const people = new Set(db.prepare('SELECT id FROM person').pluck().all() as string[]);
      const problems: string[] = [];
      const lists = [
        ...(db.prepare('SELECT id, attendee_ids_json AS ids FROM meeting ORDER BY id').all() as { id: string; ids: string }[]).map((r) => ({ where: `meeting ${r.id}`, ids: r.ids })),
        ...(db.prepare('SELECT id, default_attendee_ids_json AS ids FROM meeting_series ORDER BY id').all() as { id: string; ids: string }[]).map((r) => ({
          where: `meeting_series ${r.id}`,
          ids: r.ids,
        })),
      ];
      for (const { where, ids } of lists) {
        let value: unknown;
        try {
          value = JSON.parse(ids);
        } catch {
          value = undefined;
        }
        if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
          problems.push(`${where}: attendees are not a JSON array of IDs`);
          continue;
        }
        if (new Set(value).size !== value.length) problems.push(`${where}: an attendee is named twice`);
        for (const id of value as string[]) if (!people.has(id)) problems.push(`${where}: attendee ${id} is not a person of the workspace`);
      }
      return problems;
    },
  },
  {
    id: 'meeting-guests',
    text: 'the free-text attendees of a meeting are a JSON array of names, each one trimmed line and each once, ignoring case (spec UC13, § 5 Meeting)',
    appliesTo: ['workspace'],
    tables: [...MEETING_TABLES],
    check: ({ db }) => {
      // Workspace schema 18 adds the column.
      if (!hasColumn(db, 'meeting', 'guest_names_json')) return [];
      const problems: string[] = [];
      for (const r of db.prepare("SELECT id, guest_names_json AS names FROM meeting WHERE guest_names_json <> '[]' ORDER BY id").all() as { id: string; names: string }[]) {
        let value: unknown;
        try {
          value = JSON.parse(r.names);
        } catch {
          value = undefined;
        }
        if (!Array.isArray(value)) {
          problems.push(`meeting ${r.id}: free-text attendees are not a JSON array`);
          continue;
        }
        if (value.some((v) => GuestName.safeParse(v).data !== v)) problems.push(`meeting ${r.id}: a free-text attendee is not a name on one line`);
        const keys = value.filter((v): v is string => typeof v === 'string').map(guestNameKey);
        if (new Set(keys).size !== keys.length) problems.push(`meeting ${r.id}: a free-text attendee is named twice`);
      }
      return problems;
    },
  },
  {
    id: 'meeting-containers',
    text: 'a meeting, an agenda topic or a decision is linked to a project or an area, never to the Inbox (spec UC31)',
    appliesTo: ['workspace'],
    tables: [...MEETING_TABLES, 'container'],
    check: ({ db }) => {
      const problems: string[] = [];
      for (const table of ['meeting', 'agenda_topic', 'decision'] as const) {
        const rows = db
          .prepare(`SELECT t.id, t.container_id FROM ${table} t JOIN container c ON c.id = t.container_id WHERE c.kind NOT IN ('project', 'area') ORDER BY t.id`)
          .all() as { id: string; container_id: string }[];
        for (const r of rows) problems.push(`${table} ${r.id} is linked to the Inbox ${r.container_id}`);
      }
      return problems;
    },
  },
  {
    id: 'trash-meetings',
    text: 'nothing live of a meeting points into the trash: no live meeting is in a series or a project or area in the trash, no live topic in a series in the trash, no live outcome of a topic or a meeting in the trash, no live decision of a meeting in the trash (spec UC28, T-017)',
    appliesTo: ['workspace'],
    tables: [...MEETING_TABLES, 'container'],
    check: ({ db }) => {
      const checks: [string, string][] = [
        ['meeting', 'SELECT x.id, p.id AS parent FROM meeting x JOIN meeting_series p ON p.id = x.series_id WHERE x.deleted_at IS NULL AND p.deleted_at IS NOT NULL'],
        ['meeting', 'SELECT x.id, p.id AS parent FROM meeting x JOIN container p ON p.id = x.container_id WHERE x.deleted_at IS NULL AND p.deleted_at IS NOT NULL'],
        ['agenda_topic', 'SELECT x.id, p.id AS parent FROM agenda_topic x JOIN meeting_series p ON p.id = x.series_id WHERE x.deleted_at IS NULL AND p.deleted_at IS NOT NULL'],
        ['agenda_topic_outcome', 'SELECT x.id, p.id AS parent FROM agenda_topic_outcome x JOIN agenda_topic p ON p.id = x.topic_id WHERE x.deleted_at IS NULL AND p.deleted_at IS NOT NULL'],
        ['agenda_topic_outcome', 'SELECT x.id, p.id AS parent FROM agenda_topic_outcome x JOIN meeting p ON p.id = x.meeting_id WHERE x.deleted_at IS NULL AND p.deleted_at IS NOT NULL'],
        ['decision', 'SELECT x.id, p.id AS parent FROM decision x JOIN meeting p ON p.id = x.meeting_id WHERE x.deleted_at IS NULL AND p.deleted_at IS NOT NULL'],
      ];
      return checks.flatMap(([table, sql]) =>
        (db.prepare(`${sql} ORDER BY x.id`).all() as { id: string; parent: string }[]).map((r) => `${table} ${r.id} is live and points to ${r.parent}, which is in the trash`),
      );
    },
  },
  {
    id: 'attachment-files',
    text: 'every copied attachment has a file whose sha256 matches, with the size of its row, in the attachment folder of the workspace (spec § 12.3); a row in the trash keeps its file too',
    appliesTo: ['workspace'],
    tables: ['attachment'],
    needs: ['dataDir', 'workspaceDir'],
    check: ({ db, dataDir = '', workspaceDir = '', attachmentCheck = 'hash' }) => {
      const problems: string[] = [];
      // Each stored file is read once, however many rows refer to it.
      const files = new Map<string, { size: number; sha256?: string } | null>();
      for (const r of storedAttachmentRows(db)) {
        if (!files.has(r.sha256)) {
          const file = storedFilePath(dataDir, workspaceDir, r.sha256);
          // T-036: `size` reads no file content; the background hash does that after the start.
          files.set(r.sha256, file ? { size: statSync(file).size, ...(attachmentCheck === 'hash' ? { sha256: hashFile(file) } : {}) } : null);
        }
        problems.push(...attachmentFileProblems(r, files.get(r.sha256) ?? null));
      }
      return problems;
    },
  },
  {
    id: 'attachment-owners',
    text: 'no foreign key points to a missing row: every attachment belongs to a project, area, Inbox, note, task or meeting of the workspace (T-016)',
    appliesTo: ['workspace'],
    tables: ['attachment', 'container', 'note', 'task', 'meeting'],
    check: ({ db }) =>
      (
        db
          .prepare(
            `SELECT a.id, a.owner_entity, a.owner_id FROM attachment a
             WHERE (a.owner_entity = 'container' AND NOT EXISTS (SELECT 1 FROM container x WHERE x.id = a.owner_id))
                OR (a.owner_entity = 'note' AND NOT EXISTS (SELECT 1 FROM note x WHERE x.id = a.owner_id))
                OR (a.owner_entity = 'task' AND NOT EXISTS (SELECT 1 FROM task x WHERE x.id = a.owner_id))
                OR (a.owner_entity = 'meeting' AND NOT EXISTS (SELECT 1 FROM meeting x WHERE x.id = a.owner_id))
             ORDER BY a.id`,
          )
          .all() as { id: string; owner_entity: string; owner_id: string }[]
      ).map((r) => `attachment ${r.id} belongs to ${r.owner_entity} ${r.owner_id}, which does not exist`),
  },
  {
    id: 'trash-attachments',
    text: 'no live attachment belongs to a row in the trash (spec UC28, T-016)',
    appliesTo: ['workspace'],
    tables: ['attachment', 'container', 'note', 'task', 'meeting'],
    check: ({ db }) =>
      (['container', 'note', 'task', 'meeting'] as const).flatMap((table) =>
        (
          db
            .prepare(
              `SELECT a.id, p.id AS parent FROM attachment a JOIN ${table} p ON p.id = a.owner_id
               WHERE a.owner_entity = '${table}' AND a.deleted_at IS NULL AND p.deleted_at IS NOT NULL ORDER BY a.id`,
            )
            .all() as { id: string; parent: string }[]
        ).map((r) => `attachment ${r.id} is live and belongs to ${table} ${r.parent}, which is in the trash`),
      ),
  },
  {
    id: 'tag-links',
    text: 'every tag link points to an existing tag and item (spec § 12.3): a task, a note, or a project or area, never the Inbox (spec UC24)',
    appliesTo: ['workspace'],
    tables: ['tag', 'tag_link', 'task', 'note', 'container'],
    check: ({ db }) =>
      (
        db
          .prepare(
            `SELECT l.id, l.tag_id, l.entity, l.entity_id, t.id AS tag FROM tag_link l LEFT JOIN tag t ON t.id = l.tag_id
             WHERE t.id IS NULL
                OR (l.entity = 'task' AND NOT EXISTS (SELECT 1 FROM task x WHERE x.id = l.entity_id))
                OR (l.entity = 'note' AND NOT EXISTS (SELECT 1 FROM note x WHERE x.id = l.entity_id))
                OR (l.entity = 'container' AND NOT EXISTS (SELECT 1 FROM container x WHERE x.id = l.entity_id AND x.kind IN ('project', 'area')))
             ORDER BY l.id`,
          )
          .all() as { id: string; tag_id: string; entity: string; entity_id: string; tag: string | null }[]
      ).map((r) => (r.tag === null ? `tag_link ${r.id}: no tag ${r.tag_id}` : `tag_link ${r.id}: no ${r.entity === 'container' ? 'project or area' : r.entity} ${r.entity_id}`)),
  },
  {
    id: 'trash-tags',
    text: 'no live tag link belongs to a tag in the trash: deleting a tag removes the label from its items and takes its links along (spec UC24, UC28)',
    appliesTo: ['workspace'],
    tables: ['tag', 'tag_link'],
    check: ({ db }) =>
      (
        db
          .prepare('SELECT l.id, l.tag_id FROM tag_link l JOIN tag t ON t.id = l.tag_id WHERE l.deleted_at IS NULL AND t.deleted_at IS NOT NULL ORDER BY l.id')
          .all() as { id: string; tag_id: string }[]
      ).map((r) => `tag_link ${r.id} is live and belongs to tag ${r.tag_id}, which is in the trash`),
  },
  {
    id: 'tag-names',
    text: 'no two live tags share a name, ignoring case: tags are chosen from a picker, so a typo cannot create a near-duplicate (spec UC24)',
    appliesTo: ['workspace'],
    tables: ['tag'],
    check: ({ db }) => {
      const seen = new Map<string, string>();
      const problems: string[] = [];
      for (const r of db.prepare('SELECT id, name FROM tag WHERE deleted_at IS NULL ORDER BY id').all() as { id: string; name: string }[]) {
        const key = tagNameKey(r.name);
        const other = seen.get(key);
        if (other) problems.push(`tags ${other} and ${r.id} share the name ${r.name}`);
        seen.set(key, r.id);
      }
      return problems;
    },
  },
  {
    id: 'saved-views',
    text: "a saved view's definition is a valid view definition (filters, sort, grouping, columns and mode, spec UC26), and a built-in view is shared with the workspace",
    appliesTo: ['workspace'],
    tables: ['saved_view'],
    check: ({ db }) => {
      const problems: string[] = [];
      const rows = db.prepare('SELECT id, definition_json, builtin_key, shared FROM saved_view ORDER BY id').all() as {
        id: string;
        definition_json: string;
        builtin_key: string | null;
        shared: number;
      }[];
      for (const r of rows) {
        let value: unknown;
        try {
          value = JSON.parse(r.definition_json);
        } catch {
          value = undefined;
        }
        if (!ViewDefinition.safeParse(value).success) problems.push(`saved_view ${r.id}: its definition is not a valid view definition`);
        if (r.builtin_key !== null && r.shared !== 1) problems.push(`saved_view ${r.id}: the built-in view ${r.builtin_key} is not shared`);
      }
      return problems;
    },
  },
  {
    id: 'custom-field-names',
    text: 'no two live custom fields share a name, ignoring case: a field is chosen by its name on every item (spec UC33)',
    appliesTo: ['workspace'],
    tables: ['custom_field'],
    check: ({ db }) => {
      const seen = new Map<string, string>();
      const problems: string[] = [];
      for (const r of db.prepare('SELECT id, name FROM custom_field WHERE deleted_at IS NULL ORDER BY id').all() as { id: string; name: string }[]) {
        const key = tagNameKey(r.name);
        const other = seen.get(key);
        if (other) problems.push(`custom fields ${other} and ${r.id} share the name ${r.name}`);
        seen.set(key, r.id);
      }
      return problems;
    },
  },
  {
    id: 'custom-field-types',
    text: "a custom field appears on 1-5 item types of project, area, task, note and meeting, each once and in that order, and its URL template is an http(s) address with {value} in it (spec UC33, § 5 `CustomField`)",
    appliesTo: ['workspace'],
    tables: ['custom_field'],
    check: ({ db }) => {
      const problems: string[] = [];
      for (const r of db.prepare('SELECT id, applies_to_json, url_template FROM custom_field ORDER BY id').all() as { id: string; applies_to_json: string; url_template: string | null }[]) {
        let list: unknown;
        try {
          list = JSON.parse(r.applies_to_json);
        } catch {
          list = undefined;
        }
        const expected = Array.isArray(list) ? CUSTOM_FIELD_TYPES.filter((t) => list.includes(t)) : [];
        if (!Array.isArray(list) || list.length === 0 || JSON.stringify(list) !== JSON.stringify(expected)) {
          problems.push(`custom_field ${r.id}: its item types ${r.applies_to_json} are not a set of ${CUSTOM_FIELD_TYPES.join(', ')} in that order`);
        }
        if (r.url_template !== null && !isUrlTemplate(r.url_template)) problems.push(`custom_field ${r.id}: its URL template is not an http(s) address with {value}`);
      }
      return problems;
    },
  },
  {
    id: 'custom-field-values',
    text: 'no foreign key points to a missing row: every custom field value belongs to an existing field and to an existing task, note, meeting, or project or area, never the Inbox (spec UC33, T-023)',
    appliesTo: ['workspace'],
    tables: ['custom_field', 'custom_field_value', 'task', 'note', 'container', 'meeting'],
    check: ({ db }) =>
      (
        db
          .prepare(
            `SELECT v.id, v.field_id, v.entity, v.entity_id, f.id AS field FROM custom_field_value v LEFT JOIN custom_field f ON f.id = v.field_id
             WHERE f.id IS NULL
                OR (v.entity = 'task' AND NOT EXISTS (SELECT 1 FROM task x WHERE x.id = v.entity_id))
                OR (v.entity = 'note' AND NOT EXISTS (SELECT 1 FROM note x WHERE x.id = v.entity_id))
                OR (v.entity = 'meeting' AND NOT EXISTS (SELECT 1 FROM meeting x WHERE x.id = v.entity_id))
                OR (v.entity = 'container' AND NOT EXISTS (SELECT 1 FROM container x WHERE x.id = v.entity_id AND x.kind IN ('project', 'area')))
             ORDER BY v.id`,
          )
          .all() as { id: string; field_id: string; entity: string; entity_id: string; field: string | null }[]
      ).map((r) =>
        r.field === null
          ? `custom_field_value ${r.id}: no custom field ${r.field_id}`
          : `custom_field_value ${r.id}: no ${r.entity === 'container' ? 'project or area' : r.entity} ${r.entity_id}`,
      ),
  },
  {
    id: 'trash-custom-fields',
    text: 'no live custom field value belongs to a field in the trash: deleting a field takes its values along (spec UC28, UC33)',
    appliesTo: ['workspace'],
    tables: ['custom_field', 'custom_field_value'],
    check: ({ db }) =>
      (
        db
          .prepare('SELECT v.id, v.field_id FROM custom_field_value v JOIN custom_field f ON f.id = v.field_id WHERE v.deleted_at IS NULL AND f.deleted_at IS NOT NULL ORDER BY v.id')
          .all() as { id: string; field_id: string }[]
      ).map((r) => `custom_field_value ${r.id} is live and belongs to custom field ${r.field_id}, which is in the trash`),
  },
  {
    id: 'resource-links',
    text: 'no foreign key points to a missing row: every link belongs to an existing project, area, note or meeting, never the Inbox; a URL link is an http(s) address and a file or folder link a path relative to its file root (spec UC33, T-023)',
    appliesTo: ['workspace'],
    tables: ['resource_link', 'container', 'note', 'meeting'],
    check: ({ db }) => {
      const problems = (
        db
          .prepare(
            `SELECT l.id, l.owner_entity, l.owner_id FROM resource_link l
             WHERE (l.owner_entity = 'container' AND NOT EXISTS (SELECT 1 FROM container x WHERE x.id = l.owner_id AND x.kind IN ('project', 'area')))
                OR (l.owner_entity = 'note' AND NOT EXISTS (SELECT 1 FROM note x WHERE x.id = l.owner_id))
                OR (l.owner_entity = 'meeting' AND NOT EXISTS (SELECT 1 FROM meeting x WHERE x.id = l.owner_id))
             ORDER BY l.id`,
          )
          .all() as { id: string; owner_entity: string; owner_id: string }[]
      ).map((r) => `resource_link ${r.id} belongs to ${r.owner_entity === 'container' ? 'project or area' : r.owner_entity} ${r.owner_id}, which does not exist`);
      for (const r of db.prepare('SELECT id, kind, url, path FROM resource_link ORDER BY id').all() as { id: string; kind: string; url: string | null; path: string | null }[]) {
        if (r.kind === 'url' && !isHttpUrl(r.url ?? '')) problems.push(`resource_link ${r.id}: its URL is not an http(s) address`);
        if (r.kind !== 'url' && (r.path === null || pathRefusal(r.path) !== null || r.path.includes('\\'))) problems.push(`resource_link ${r.id}: its path is not a path relative to its file root, with /`);
      }
      return problems;
    },
  },
  {
    id: 'task-dependencies',
    text: 'no foreign key points to a missing row: every task dependency joins two existing, different tasks; the live dependencies have no cycle, so no task blocks itself through others (spec § 7, T-022)',
    appliesTo: ['workspace'],
    tables: ['task_dependency', 'task'],
    check: ({ db }) => {
      const problems = (
        db
          .prepare(
            `SELECT d.id, d.task_id, d.blocker_task_id FROM task_dependency d
             WHERE d.task_id = d.blocker_task_id
                OR NOT EXISTS (SELECT 1 FROM task t WHERE t.id = d.task_id)
                OR NOT EXISTS (SELECT 1 FROM task t WHERE t.id = d.blocker_task_id)
             ORDER BY d.id`,
          )
          .all() as { id: string; task_id: string; blocker_task_id: string }[]
      ).map((r) => (r.task_id === r.blocker_task_id ? `task_dependency ${r.id}: task ${r.task_id} blocks itself` : `task_dependency ${r.id} joins a task that does not exist`));
      const live = db.prepare('SELECT task_id AS taskId, blocker_task_id AS blockerTaskId FROM task_dependency WHERE deleted_at IS NULL ORDER BY id').all() as {
        taskId: string;
        blockerTaskId: string;
      }[];
      const cycle = tasksOnCycles(live.filter((e) => e.taskId !== e.blockerTaskId));
      if (cycle.length > 0) problems.push(`the live dependencies of tasks ${cycle.join(', ')} form a cycle`);
      return problems;
    },
  },
  {
    id: 'recurring-templates',
    text: 'no foreign key points to a missing row: every recurring template belongs to an existing project or area, never the Inbox; its rule is an RRULE of the supported subset, its time of day HH:MM, and it generates from no date before its start (spec § 7, UC11, T-022)',
    appliesTo: ['workspace'],
    tables: ['recurring_template', 'container'],
    check: ({ db }) => {
      const rows = db
        .prepare(
          `SELECT r.id, r.container_id, c.kind, r.rrule, r.starts_on, r.generate_from, r.time_of_day, r.lead_days
           FROM recurring_template r LEFT JOIN container c ON c.id = r.container_id ORDER BY r.id`,
        )
        .all() as { id: string; container_id: string; kind: string | null; rrule: string; starts_on: string; generate_from: string; time_of_day: string | null; lead_days: number }[];
      const problems: string[] = [];
      for (const r of rows) {
        const where = `recurring_template ${r.id}`;
        if (r.kind !== 'project' && r.kind !== 'area') problems.push(`${where} belongs to project or area ${r.container_id}, which does not exist`);
        if (!isValidRrule(r.rrule)) problems.push(`${where}: its rule ${JSON.stringify(r.rrule)} is not an RRULE of the supported subset`);
        if (r.time_of_day !== null && !isTimeOfDay(r.time_of_day)) problems.push(`${where}: its time of day ${JSON.stringify(r.time_of_day)} is not HH:MM`);
        if (r.generate_from < r.starts_on) problems.push(`${where} generates from ${r.generate_from}, before its start ${r.starts_on}`);
        if (!Number.isInteger(r.lead_days) || r.lead_days < 0 || r.lead_days > 365) problems.push(`${where}: lead_days ${r.lead_days} is not 0-365`);
      }
      return problems;
    },
  },
  {
    id: 'trash-recurring-templates',
    text: 'no live recurring template is in a project or area that is in the trash: deleting a project or area moves its templates to the trash with it (spec UC28, T-022)',
    appliesTo: ['workspace'],
    tables: ['recurring_template', 'container'],
    check: ({ db }) =>
      (
        db
          .prepare('SELECT r.id, r.container_id FROM recurring_template r JOIN container c ON c.id = r.container_id WHERE r.deleted_at IS NULL AND c.deleted_at IS NOT NULL ORDER BY r.id')
          .all() as { id: string; container_id: string }[]
      ).map((r) => `recurring_template ${r.id} is live in container ${r.container_id}, which is in the trash`),
  },
  {
    id: 'recurring-occurrences',
    text: 'no foreign key points to a missing row: a task created from a recurring template names an existing template and the date of its occurrence, and each occurrence of a template is one task at most (spec UC11, T-022)',
    appliesTo: ['workspace'],
    tables: ['recurring_template', 'task'],
    check: ({ db }) => {
      const problems = (
        db
          .prepare(
            `SELECT t.id, t.recurring_template_id AS template, t.occurrence_date AS date FROM task t
             WHERE (t.recurring_template_id IS NULL) <> (t.occurrence_date IS NULL)
                OR (t.recurring_template_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM recurring_template r WHERE r.id = t.recurring_template_id))
             ORDER BY t.id`,
          )
          .all() as { id: string; template: string | null; date: string | null }[]
      ).map((r) =>
        r.template === null || r.date === null
          ? `task ${r.id} has ${r.template === null ? 'an occurrence date without a template' : 'a template without an occurrence date'}`
          : `task ${r.id}: recurring template ${r.template} does not exist`,
      );
      for (const r of db
        .prepare('SELECT recurring_template_id AS template, occurrence_date AS date, count(*) AS n FROM task WHERE recurring_template_id IS NOT NULL GROUP BY 1, 2 HAVING n > 1 ORDER BY 1, 2')
        .all() as { template: string; date: string; n: number }[]) {
        problems.push(`recurring template ${r.template} has ${r.n} tasks for its occurrence ${r.date}`);
      }
      return problems;
    },
  },
  {
    // T-020 (workspace migration 17).
    id: 'note-meeting-switch',
    text: 'an item switched between note and meeting keeps one ID: a hidden half (switched_away_at set) has a current twin of the same ID in the other table, and no ID is current in both tables (spec UC31 "kept under the same ID", T-020)',
    appliesTo: ['workspace'],
    tables: ['note', 'meeting'],
    check: ({ db }) => {
      if (!hasColumn(db, 'note', SWITCHED) || !hasColumn(db, 'meeting', SWITCHED)) return [];
      const problems: string[] = [];
      for (const [table, other] of [
        ['note', 'meeting'],
        ['meeting', 'note'],
      ] as const) {
        const rows = db
          .prepare(
            `SELECT x.id, y.id AS twin, y.switched_away_at AS twin_hidden FROM ${table} x LEFT JOIN ${other} y ON y.id = x.id
             WHERE x.switched_away_at IS NOT NULL ORDER BY x.id`,
          )
          .all() as { id: string; twin: string | null; twin_hidden: string | null }[];
        for (const r of rows) {
          if (r.twin === null) problems.push(`${table} ${r.id} is hidden but has no ${other} of the same ID`);
          else if (r.twin_hidden !== null) problems.push(`${table} ${r.id} and ${other} ${r.id} are both hidden`);
        }
      }
      const both = db
        .prepare('SELECT n.id FROM note n JOIN meeting m ON m.id = n.id WHERE n.switched_away_at IS NULL AND m.switched_away_at IS NULL ORDER BY n.id')
        .pluck()
        .all() as string[];
      for (const id of both) problems.push(`note ${id} and meeting ${id} are both current`);
      return problems;
    },
  },
  {
    // T-020 (spec UC30: "A project, area, standalone note or standalone meeting sits in one folder or at the top level").
    id: 'standalone-folders',
    text: 'a live standalone note or meeting is in a live folder or at the top level, and a linked one is in no folder (spec UC30, UC31)',
    appliesTo: ['workspace'],
    tables: ['note', 'meeting', FOLDER],
    check: ({ db }) => {
      const problems: string[] = [];
      for (const table of ['note', 'meeting'] as const) {
        const rows = db
          .prepare(
            `SELECT x.id, x.folder_id, x.container_id, f.id AS found, f.deleted_at AS folder_deleted FROM ${table} x LEFT JOIN folder f ON f.id = x.folder_id
             WHERE x.deleted_at IS NULL AND x.folder_id IS NOT NULL ORDER BY x.id`,
          )
          .all() as { id: string; folder_id: string; container_id: string | null; found: string | null; folder_deleted: string | null }[];
        for (const r of rows) {
          if (r.container_id !== null) problems.push(`${table} ${r.id} is linked to ${r.container_id} and in folder ${r.folder_id}`);
          if (r.found === null) problems.push(`${table} ${r.id} is in a missing folder ${r.folder_id}`);
          else if (r.folder_deleted !== null) problems.push(`${table} ${r.id} is live inside folder ${r.folder_id}, which is in the trash`);
        }
      }
      return problems;
    },
  },
  {
    // T-028 (spec § 12.3 "full-text index row count equals the indexed tables"; § 12.1 step 5).
    id: 'search-index',
    text: 'full-text index row count equals the indexed tables: the search index holds exactly the rows of the indexed tables, with their text and trash state, each FTS5 index has one document per row, every computed stem list equals the stems of its text, and every trigger of the index exists',
    appliesTo: ['workspace'],
    tables: ['search_doc'],
    check: ({ db }) => searchIndexProblems(db),
  },
];

/** The Markdown texts that can hold entity links: every note's and every task's (spec § 9), and from workspace schema 9 on every meeting's (T-017). */
function markdownSources(db: Db): { entity: 'note' | 'task' | 'meeting'; id: string; body: string }[] {
  // T-020: the hidden half of a switched item has no text; its twin of the same ID holds it and its link rows.
  const current = (table: string) => (hasColumn(db, table, SWITCHED) ? 'WHERE switched_away_at IS NULL ' : '');
  const notes = db.prepare(`SELECT id, body_md FROM note ${current('note')}ORDER BY id`).all() as { id: string; body_md: string }[];
  const tasks = db.prepare('SELECT id, body_md FROM task WHERE body_md IS NOT NULL ORDER BY id').all() as { id: string; body_md: string }[];
  const meetings = hasTables(db, ['meeting']) ? (db.prepare(`SELECT id, body_md FROM meeting ${current('meeting')}ORDER BY id`).all() as { id: string; body_md: string }[]) : [];
  return [
    ...notes.map((n) => ({ entity: 'note' as const, id: n.id, body: n.body_md })),
    ...tasks.map((t) => ({ entity: 'task' as const, id: t.id, body: t.body_md })),
    ...meetings.map((m) => ({ entity: 'meeting' as const, id: m.id, body: m.body_md })),
  ];
}

/** Tables with all seven common columns (spec § 5). The audit log is one of them. */
function entityTables(db: Db): string[] {
  return listTables(db)
    .filter((t) => COMMON_COLUMNS.every((c) => t.columns.includes(c)))
    .map((t) => t.name);
}

interface AuditRow {
  id: string;
  entity: string;
  entity_id: string;
  version_no: number;
  user_id: string;
  started_at: string;
  at: string;
  action: string;
  changes_json: string;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
  version: number;
}

interface ItemRow {
  id: string;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
  version: number;
  deleted_at: string | null;
}

function auditLogProblems(db: Db): string[] {
  const problems: string[] = [];
  const audit = db.prepare(`SELECT * FROM ${AUDIT_LOG} ORDER BY entity, entity_id, version_no`).all() as AuditRow[];
  const byItem = new Map<string, AuditRow[]>();
  for (const a of audit) {
    const where = `audit_log ${a.id} (${a.entity} ${a.entity_id} v${a.version_no})`;
    // The audit row's own common columns mirror its fields: one user per version (UC23 merges only one user's edits).
    if (a.created_at !== a.started_at || a.updated_at !== a.at) problems.push(`${where}: created_at/updated_at differ from started_at/at`);
    if (a.created_by !== a.user_id || a.updated_by !== a.user_id) problems.push(`${where}: created_by/updated_by differ from user_id`);
    if (a.at < a.started_at) problems.push(`${where}: at is before started_at`);
    let changes: unknown;
    try {
      changes = JSON.parse(a.changes_json);
    } catch {
      changes = undefined;
    }
    const wellFormed =
      typeof changes === 'object' &&
      changes !== null &&
      !Array.isArray(changes) &&
      Object.values(changes).every((c) => typeof c === 'object' && c !== null && 'old' in c && 'new' in c);
    if (!wellFormed) problems.push(`${where}: changes_json is not an object of { old, new } per column`);
    const key = `${a.entity}\u0000${a.entity_id}`;
    const list = byItem.get(key) ?? [];
    list.push(a);
    byItem.set(key, list);
  }

  const tables = new Set(entityTables(db));
  tables.delete(AUDIT_LOG);
  for (const table of [...tables].sort()) {
    const rows = db
      .prepare(`SELECT id, created_at, created_by, updated_at, updated_by, version, deleted_at FROM ${ident(table)} ORDER BY id`)
      .all() as ItemRow[];
    for (const row of rows) {
      const where = `${table} ${row.id}`;
      const key = `${table}\u0000${row.id}`;
      const history = byItem.get(key) ?? [];
      byItem.delete(key);
      const first = history[0];
      const last = history.at(-1);
      if (!first || !last) {
        problems.push(`${where}: no audit-log row`);
        continue;
      }
      if (first.action !== 'create') problems.push(`${where}: its first audit-log row is ${first.action}, not create`);
      history.forEach((a, i) => {
        if (a.version_no !== i + 1) problems.push(`${where}: audit-log version ${a.version_no} where ${i + 1} was expected`);
        if (i > 0 && a.action === 'create') problems.push(`${where}: a second create at version ${a.version_no}`);
      });
      if (first.started_at !== row.created_at || first.user_id !== row.created_by) {
        problems.push(`${where}: created_at/created_by differ from its create in the audit log`);
      }
      if (last.at !== row.updated_at || last.user_id !== row.updated_by) {
        problems.push(`${where}: updated_at/updated_by differ from its newest audit-log row`);
      }
      const deletedByHistory = last.action === 'delete' || last.action === 'purge';
      if (deletedByHistory !== (row.deleted_at !== null)) {
        problems.push(`${where}: deleted_at is ${row.deleted_at === null ? 'empty' : 'set'} but its newest audit-log row is ${last.action}`);
      }
      const writes = history.reduce((n, a) => n + a.version, 0);
      if (writes !== row.version) problems.push(`${where}: version ${row.version}, but the audit log counts ${writes} write(s)`);
    }
  }
  // What is left points to no row. A purge (spec § 3.3) leaves a tombstone without its row.
  for (const history of byItem.values()) {
    const last = history.at(-1);
    if (!last || last.action === 'purge') continue;
    const reason = tables.has(last.entity) ? 'no such row' : 'no such entity table';
    problems.push(`audit_log ${last.entity} ${last.entity_id}: ${reason}`);
  }
  return problems;
}

export interface InvariantResult {
  /** Number of invariants checked; skipped ones do not count. */
  checked: number;
  violations: { invariant: string; text: string; problem: string }[];
}

/** Runs every invariant that applies to the database. */
export function checkInvariants(ctx: InvariantContext, invariants: readonly Invariant[] = INVARIANTS): InvariantResult {
  const result: InvariantResult = { checked: 0, violations: [] };
  for (const inv of invariants) {
    if (!inv.appliesTo.includes(ctx.kind)) continue;
    if (!hasTables(ctx.db, inv.tables)) continue;
    if (inv.needs?.some((field) => ctx[field] === undefined)) continue;
    if (inv.instanceTables && (!ctx.instanceDb || !hasTables(ctx.instanceDb, inv.instanceTables))) continue;
    result.checked++;
    for (const problem of inv.check(ctx)) result.violations.push({ invariant: inv.id, text: inv.text, problem });
  }
  return result;
}
