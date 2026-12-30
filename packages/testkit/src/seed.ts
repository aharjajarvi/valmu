// Seed generator (spec § 12.2): a deterministic data directory with the instance database and
// workspace databases, filled with every entity type of the current schema and the awkward cases
// it can hold (åäö, emoji, quotes, several users and roles). The same seed and clock give the same
// content. Each feature task that adds a table adds its rows here.
//
// The databases are created with the app's own runner, so the seed always has the current schema.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  ATTACHMENT_DIR,
  addTag,
  agendaTopicEntity,
  attachmentEntity,
  containerEntity,
  createEntity,
  customFieldEntity,
  decisionEntity,
  deleteEntity,
  ensureBuiltinViews,
  folderEntity,
  getEntity,
  INSTANCE_DB_FILE,
  locationEntity,
  meetingEntity,
  meetingSeriesEntity,
  noteEntity,
  organizationEntity,
  personEntity,
  pinEntity,
  recurringTemplateEntity,
  removeTag,
  resourceLinkEntity,
  restoreEntity,
  savedViewEntity,
  setOutcome,
  siteEntity,
  switchType,
  syncLinks,
  tagEntity,
  taskDependencyEntity,
  taskEntity,
  trashItem,
  updateEntity,
  upgradeDatabase,
  WORKSPACE_DB_FILE,
  type WriteContext,
  writeBatch,
  writeValue,
} from '@valmu/server';
import { type CalendarDate, emptyDefinition, presetFeatures, rankBetween, SCHEMA_VERSION, toUtcTimestamp, type ViewDefinition } from '@valmu/schema';

export const SEED_MANIFEST = 'seed.json';

export interface SeedOptions {
  seed: number;
  /** ISO 8601 time used for every timestamp, or `system` for the system clock. */
  clock: string;
  /** Number of workspaces, 1 to 5. Default 2. */
  workspaces?: number;
}

/** The seeded workspace names, by position: åäö, quotes, an emoji, a double space. */
export const WORKSPACE_NAMES = ['Työ', `Toiminimi "Ö'ljy" 🏠`, 'Henkilökohtainen', 'Neljäs tila', 'Viides  tila'];

/** Workspace settings (T-007) by position: colours, an order that is not the creation order, feature sets, zones. */
const WORKSPACE_SETTINGS = [
  { colour: '#3b6ea5', sortOrder: 3, prefix: 'työ:', features: presetFeatures('everything'), timeZone: 'Europe/Helsinki', currency: 'EUR', vat: 2550 },
  { colour: '#c0392b', sortOrder: 1, prefix: 'tn:', features: [], timeZone: 'America/Los_Angeles', currency: 'EUR', vat: 2400 },
  { colour: '#27ae60', sortOrder: 2, prefix: null, features: ['time-journal'], timeZone: 'UTC', currency: 'SEK', vat: 0 },
  { colour: '#8e44ad', sortOrder: 5, prefix: 'ä4:', features: ['ideas', 'mcp'], timeZone: 'Asia/Kolkata', currency: 'EUR', vat: 1000 },
  { colour: '#f1c40f', sortOrder: 4, prefix: null, features: [...presetFeatures('everything'), 'mcp'], timeZone: 'Europe/Helsinki', currency: 'EUR', vat: 2550 },
] as const;

export interface SeededWorkspace {
  id: string;
  dir: string;
  name: string;
}

export interface SeedResult {
  users: { id: string; name: string }[];
  workspaces: SeededWorkspace[];
}

/** Deterministic pseudo-random numbers (mulberry32). */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A ULID-shaped ID (26 characters): the time, then randomness from the generator. */
export function seededId(time: number, random: () => number): string {
  let t = time;
  let head = '';
  for (let i = 0; i < 10; i++) {
    head = CROCKFORD[t % 32] + head;
    t = Math.floor(t / 32);
  }
  let tail = '';
  for (let i = 0; i < 16; i++) tail += CROCKFORD[Math.floor(random() * 32)];
  return head + tail;
}

/** The seeded projects and areas of each workspace (T-010), by name, for tests that look for them. */
export const SEED_ITEMS = {
  /** Project in folder `Tehdas` › `Linjat`, pinned by the owner, with a capture code, status line and review date. */
  covec: 'Covec-linja',
  /** Project at the top level, status `waiting`. */
  energy: 'Energiamittaus "Ö" 🔌',
  /** Area in folder `Tehdas`, pinned by the owner. */
  factoryIt: 'Tehdas IT',
  /** Area at the top level that was a project once (`next` status kept). */
  atex: 'ATEX',
  /** Area deleted and restored, in folder `Toiminimi`. */
  heating: 'Lämmitys',
  /** Project in the trash, in folder `Toiminimi`. */
  trashed: 'Vanha projekti',
} as const;

/** The seeded folders of each workspace (T-010). `Tyhjä` is empty; `Poistettu` is in the trash. */
export const SEED_FOLDERS = { factory: 'Tehdas', lines: 'Linjat', business: 'Toiminimi', empty: 'Tyhjä', deleted: 'Poistettu' } as const;

/**
 * Containers, folders and pins through the write path (tasks T-006, T-010), so the audit log is
 * filled the way the app fills it: the Inbox; a folder tree three levels deep with an empty folder
 * and one in the trash; projects and areas in folders and at the top level; an area that was a
 * project; a project in the trash; an area deleted and restored; pins of the owner, one of them
 * unpinned and pinned again. Every write has its audit-log row.
 */
function seedContainers(ctx: WriteContext, owner: string): SeededContainers {
  return writeBatch(ctx, () => {
    let r: string | null = null;
    const rank = (): string => {
      r = rankBetween(r, null);
      return r;
    };
    const inbox = createEntity(ctx, containerEntity, { kind: 'inbox' }).row;
    const folder = (name: string, parentFolderId: string | null = null) => createEntity(ctx, folderEntity, { name, parentFolderId, rank: rank() }).row;
    const factory = folder(SEED_FOLDERS.factory);
    const lines = folder(SEED_FOLDERS.lines, factory.id);
    const business = folder(SEED_FOLDERS.business);
    folder(SEED_FOLDERS.empty);
    const gone = folder(SEED_FOLDERS.deleted);
    deleteEntity(ctx, folderEntity, gone.id, { expectedVersion: gone.version });

    const item = (values: { kind: 'project' | 'area'; name: string; folderId?: string | null; status?: 'next' | 'active' | 'waiting' | null }) =>
      createEntity(ctx, containerEntity, { folderId: null, status: null, ...values, rank: rank() }).row;
    const covec = item({ kind: 'project', name: SEED_ITEMS.covec, folderId: lines.id, status: 'active' });
    updateEntity(
      ctx,
      containerEntity,
      covec.id,
      { captureCode: 'covec', statusLine: 'Asennus käynnissä.\nKoeajo viikolla 9.', reviewDate: '2026-01-20' },
      { expectedVersion: covec.version, merge: false },
    );
    item({ kind: 'project', name: SEED_ITEMS.energy, status: 'waiting' });
    const factoryIt = item({ kind: 'area', name: SEED_ITEMS.factoryIt, folderId: factory.id });
    const atex = item({ kind: 'project', name: SEED_ITEMS.atex, status: 'next' });
    updateEntity(ctx, containerEntity, atex.id, { kind: 'area' }, { expectedVersion: atex.version, merge: false });
    // Deleted here, then restored and deleted again with its tasks in seedTrash (T-026).
    const trashed = item({ kind: 'project', name: SEED_ITEMS.trashed, folderId: business.id, status: 'active' });
    deleteEntity(ctx, containerEntity, trashed.id, { expectedVersion: trashed.version });
    const back = item({ kind: 'area', name: SEED_ITEMS.heating, folderId: business.id });
    const deleted = deleteEntity(ctx, containerEntity, back.id, { expectedVersion: back.version });
    restoreEntity(ctx, containerEntity, back.id, { expectedVersion: deleted.row.version });

    const pin = (containerId: string) => createEntity(ctx, pinEntity, { userId: owner, containerId, rank: rank() }).row;
    pin(covec.id);
    const again = pin(factoryIt.id);
    const unpinned = deleteEntity(ctx, pinEntity, again.id, { expectedVersion: again.version });
    restoreEntity(ctx, pinEntity, again.id, { expectedVersion: unpinned.row.version });
    return { inbox: inbox.id, covec: covec.id, factoryIt: factoryIt.id, trashed: trashed.id };
  });
}

interface SeededContainers {
  inbox: string;
  covec: string;
  factoryIt: string;
  /** `Vanha projekti`, in the trash; seedTrash gives it tasks (T-026). */
  trashed: string;
}

/**
 * The seeded people and organizations of each workspace (T-014), by name. Invented names only.
 * `me` is the person of the owner user (`Åsa Öhman`); `colleague` is linked to the second user.
 */
export const SEED_PEOPLE = {
  /** The person of the owner user ("me"); named after the user. */
  me: 'Åsa Öhman',
  /** At `supplier`, with role, phone, email and notes; owns `SEED_TASKS.backups`; `SEED_TASKS.waiting` waits on him. */
  supplierContact: 'Matti Meikäläinen',
  /** At `contractor`; renamed once (a version in its history). */
  contractorContact: 'Liisa "Lissu" Lahtinen 🔧',
  /** No organization, notes over several lines. */
  loner: 'Ööpinen Äijälä',
  /** Linked to the second user of the instance. */
  colleague: 'Testi 🙂 Käyttäjä',
  /** In the trash. */
  trashed: 'Poistettu Henkilö',
} as const;

export const SEED_ORGANIZATIONS = {
  /** Kind `supplier`. */
  supplier: 'Esimerkki Konepaja Oy',
  /** Kind `contractor`. */
  contractor: 'Testi-Sähkö Ky',
  /** Kind `internal-team`, no people. */
  team: 'Sisäinen IT-tiimi',
  /** No kind, in the trash, with one person still in it. */
  trashed: 'Lakkautettu Oy',
} as const;

interface SeededPeople {
  me: string;
  supplierContact: string;
}

/**
 * People and organizations through the write path (T-014, UC13): every organization kind and none,
 * a person with every field and one with none, a person without an organization, one in the
 * trash, one edited, one in an organization in the trash, the person of each user ("me" first).
 */
function seedPeople(ctx: WriteContext, users: { owner: { id: string; name: string }; other: { id: string; name: string } }): SeededPeople {
  return writeBatch(ctx, () => {
    const org = (name: string, kind: 'supplier' | 'contractor' | 'internal-team' | null) => createEntity(ctx, organizationEntity, { name, kind }).row;
    const supplier = org(SEED_ORGANIZATIONS.supplier, 'supplier');
    const contractor = org(SEED_ORGANIZATIONS.contractor, 'contractor');
    org(SEED_ORGANIZATIONS.team, 'internal-team');
    const closed = org(SEED_ORGANIZATIONS.trashed, null);
    const person = (values: { name: string; organizationId?: string | null; role?: string; phone?: string; email?: string; notes?: string; userId?: string }) =>
      createEntity(ctx, personEntity, { organizationId: null, role: null, phone: null, email: null, notes: null, userId: null, ...values }).row;
    const me = person({ name: users.owner.name, userId: users.owner.id });
    const supplierContact = person({
      name: SEED_PEOPLE.supplierContact,
      organizationId: supplier.id,
      role: 'Myyntipäällikkö',
      phone: '+358 40 000 0000',
      email: 'matti@example.com',
      notes: 'Soita aamupäivisin.\n\n- Varaosat\n- Huolto "Ö"',
    });
    const renamed = person({ name: 'Liisa Lahtinen', organizationId: contractor.id, role: 'Asentaja' });
    updateEntity(ctx, personEntity, renamed.id, { name: SEED_PEOPLE.contractorContact }, { expectedVersion: renamed.version, merge: false });
    person({ name: SEED_PEOPLE.loner, notes: 'Ei organisaatiota.\nToinen rivi.' });
    person({ name: users.other.name, userId: users.other.id });
    const gone = person({ name: SEED_PEOPLE.trashed, organizationId: closed.id });
    deleteEntity(ctx, personEntity, gone.id, { expectedVersion: gone.version });
    deleteEntity(ctx, organizationEntity, closed.id, { expectedVersion: closed.version });
    return { me: me.id, supplierContact: supplierContact.id };
  });
}

/** The seeded tasks of each workspace (T-011), by title, for tests that look for them. */
export const SEED_TASKS = {
  /** Inbox: priority 1, due 2026-01-16, åäö, quotes and an emoji. */
  call: 'Soita toimittajalle "Ö" 📞',
  /** Inbox: status `doing`, no priority, no dates. */
  order: 'Tilaa varaosat',
  /** Inbox: `done`. */
  report: 'Lähetä raportti',
  /** Covec-linja: a parent with 4 live subtasks (1 done, 1 dropped, 2 open) and 1 in the trash. */
  trial: 'Koeajo',
  /** Subtasks of `trial`, in manual order. */
  trialSubtasks: ['Turvapiiri', 'Anturit ja kytkennät', 'Dokumentit', 'Käyttöönottopöytäkirja'],
  /** Subtask of `trial` in the trash. */
  trialTrashed: 'Vanha alitehtävä',
  /** Covec-linja: Markdown text, start and due date; created in the Inbox and moved here. */
  install: 'Asennus',
  /** Covec-linja: status `waiting`, priority 2, waits on `SEED_PEOPLE.supplierContact` (T-014). */
  waiting: 'Odottaa hyväksyntää',
  /** Covec-linja: in the trash. */
  trashed: 'Poistettu tehtävä',
  /** Tehdas IT (area): priority 3, owned by `SEED_PEOPLE.supplierContact` (T-014). Every other task is owned by "me". */
  backups: 'Varmuuskopiot',
  /** Vanha projekti (in the trash): deleted on its own before the project was deleted, so a restore of the project leaves it in the trash (T-026 T1). */
  trashedEarlier: 'Poistettu ennen projektia',
  /** Vanha projekti: a parent that went to the trash with the project. */
  withProject: 'Meni projektin mukana',
  /** Subtask of `withProject`: went to the trash with its parent. */
  withParent: 'Alitehtävä mukana',
} as const;

/**
 * Tasks through the write path (T-011): tasks in all three container kinds (spec § 12.2), a parent
 * with subtasks in every state and one in the trash, a task in the trash, a task moved between
 * containers, Markdown text with åäö, empty and null optional fields, every status and priority.
 */
function seedTasks(ctx: WriteContext, containers: SeededContainers, people: SeededPeople): { trial: string } {
  return writeBatch(ctx, () => {
    const last = new Map<string, string>();
    const rank = (list: string): string => {
      const r = rankBetween(last.get(list) ?? null, null);
      last.set(list, r);
      return r;
    };
    const task = (values: {
      containerId: string;
      parentTaskId?: string | null;
      title: string;
      status?: 'todo' | 'doing' | 'waiting' | 'done' | 'dropped';
      priority?: 1 | 2 | 3 | null;
      bodyMd?: string | null;
      dueDate?: string | null;
      startDate?: string | null;
      ownerPersonId?: string | null;
      waitingPersonId?: string | null;
    }) => {
      const status = values.status ?? 'todo';
      return createEntity(ctx, taskEntity, {
        parentTaskId: null,
        priority: null,
        bodyMd: null,
        dueDate: null,
        startDate: null,
        sourceRef: null,
        ownerPersonId: people.me,
        waitingPersonId: null,
        waitingOrganizationId: null,
        ...values,
        status,
        doneAt: status === 'done' ? toUtcTimestamp(ctx.clock.now()) : null,
        waitingSince: status === 'waiting' ? toUtcTimestamp(ctx.clock.now()) : null,
        rank: rank(`${values.containerId}/${values.parentTaskId ?? ''}`),
      }).row;
    };
    task({ containerId: containers.inbox, title: SEED_TASKS.call, priority: 1, dueDate: '2026-01-16' });
    task({ containerId: containers.inbox, title: SEED_TASKS.order, status: 'doing' });
    task({ containerId: containers.inbox, title: SEED_TASKS.report, status: 'done', priority: 2 });

    const trial = task({ containerId: containers.covec, title: SEED_TASKS.trial, priority: 1, dueDate: '2026-02-27' });
    const [safety, sensors, docs, protocol] = SEED_TASKS.trialSubtasks;
    task({ containerId: containers.covec, parentTaskId: trial.id, title: safety, status: 'done' });
    task({ containerId: containers.covec, parentTaskId: trial.id, title: sensors, priority: 2 });
    task({ containerId: containers.covec, parentTaskId: trial.id, title: docs, status: 'dropped' });
    task({ containerId: containers.covec, parentTaskId: trial.id, title: protocol, status: 'doing' });
    const old = task({ containerId: containers.covec, parentTaskId: trial.id, title: SEED_TASKS.trialTrashed });
    deleteEntity(ctx, taskEntity, old.id, { expectedVersion: old.version });

    // Created in the Inbox, then moved to the project (a change of container in its history).
    const install = task({
      containerId: containers.inbox,
      title: SEED_TASKS.install,
      bodyMd: '## Työvaiheet\n\n- [ ] Kiinnitä runko\n- [x] Tarkista **sähköt** ⚡\n\n`ä-ö` "lainaus"',
      startDate: '2026-01-19',
      dueDate: '2026-01-30',
    });
    updateEntity(ctx, taskEntity, install.id, { containerId: containers.covec, rank: rank(`${containers.covec}/`) }, { expectedVersion: install.version, merge: false });
    task({ containerId: containers.covec, title: SEED_TASKS.waiting, status: 'waiting', priority: 2, waitingPersonId: people.supplierContact });
    const gone = task({ containerId: containers.covec, title: SEED_TASKS.trashed });
    deleteEntity(ctx, taskEntity, gone.id, { expectedVersion: gone.version });

    task({ containerId: containers.factoryIt, title: SEED_TASKS.backups, priority: 3, ownerPersonId: people.supplierContact });
    return { trial: trial.id };
  });
}

/** The seeded notes of each workspace (T-015), by title or date, for tests that look for them. */
export const SEED_NOTES = {
  /** Covec-linja: a note with links to the area `Tehdas IT`, the task `Koeajo`, a mention of `SEED_PEOPLE.supplierContact`, raw HTML and a footnote; edited once. */
  install: 'Asennusohje',
  /** Tehdas IT (area): a reference note (UC12) with numbered steps and a table. */
  reference: 'Kuukausipesu',
  /** Covec-linja: log entries (UC2), newest first by date: 2026-01-15 with a code block and a table; 2026-01-14 with a link to the project. */
  logNewest: 'Koeajo aloitettu',
  logOlder: 'Käyttöönotto',
  /** Covec-linja: a log entry in the trash. */
  logTrashed: 'Poistettu loki',
  /** Journal pages (UC14): 2026-01-14, and 2026-01-15 (the test clock's day) with a code block, a table and a link. */
  journalDates: ['2026-01-14', '2026-01-15'],
} as const;

/** Body of the newest log entry: a code block whose text has backticks, a table, a task list. */
const LOG_NEWEST = [
  '## Koeajo',
  '',
  'Täyttökoneen `T2` asetukset tarkistettu.',
  '',
  '```bash',
  'linja --testaa kaikki',
  'echo "`date`" # åäö',
  '```',
  '',
  '| Akseli | Tila |',
  '| --- | :-: |',
  '| X | ok |',
  '| Y | **vika** |',
  '',
  '- [ ] Tarkista turvapiiri',
  '- [x] Varmuuskopio otettu',
].join('\n');

/**
 * Notes, log entries, a reference note and journal pages through the write path (T-015), with
 * their link rows made by the server's own `syncLinks`: entity links to an area, a project and a
 * task, a mention, a link inside code that is no link, a note edited once, a log entry in the
 * trash, and raw Markdown (an HTML block, a footnote).
 */
function seedNotes(ctx: WriteContext, containers: { inbox: string; covec: string; factoryIt: string }, people: SeededPeople, tasks: { trial: string }): void {
  writeBatch(ctx, () => {
    const note = (values: { containerId: string | null; type: 'note' | 'log' | 'reference' | 'journal'; title: string | null; date: string | null; bodyMd: string }) => {
      const row = createEntity(ctx, noteEntity, { folderId: null, ...values }).row;
      syncLinks(ctx, 'note', row.id, values.bodyMd);
      return row;
    };
    const install = note({
      containerId: containers.covec,
      type: 'note',
      title: SEED_NOTES.install,
      date: null,
      bodyMd: `# Asennus\n\nKatso [[area:${containers.factoryIt}|Tehdas IT]] ja [[task:${tasks.trial}|Koeajo]].`,
    });
    const edited = `${install.bodyMd}\n\nVastuu: @[person:${people.supplierContact}|Matti Meikäläinen]. Ei linkki: \`[[project:${containers.covec}|koodissa]]\`.\n\n<div>HTML-lohko</div>\n\nAlaviite[^1].\n\n[^1]: Selitys.`;
    updateEntity(ctx, noteEntity, install.id, { bodyMd: edited }, { expectedVersion: install.version, merge: false });
    syncLinks(ctx, 'note', install.id, edited);
    note({
      containerId: containers.factoryIt,
      type: 'reference',
      title: SEED_NOTES.reference,
      date: null,
      bodyMd: 'Pesu tehdään viimeistään kuukauden viimeisenä työpäivänä.\n\n1. Sulje syöttöventtiilit\n2. Kirjaa pesutulokset\n   | Linja | Kierroksia |\n   | --- | ---: |\n   | T2 | 1,5 |\n3. Ilmoita poikkeamat',
    });
    note({ containerId: containers.covec, type: 'log', title: SEED_NOTES.logOlder, date: '2026-01-14', bodyMd: `Anturi X vaihdettava.\nSoitettu [[project:${containers.covec}|Covec-linja]] -asiasta.` });
    note({ containerId: containers.covec, type: 'log', title: SEED_NOTES.logNewest, date: '2026-01-15', bodyMd: LOG_NEWEST });
    const gone = note({ containerId: containers.covec, type: 'log', title: SEED_NOTES.logTrashed, date: '2026-01-13', bodyMd: 'Vanha merkintä.' });
    deleteEntity(ctx, noteEntity, gone.id, { expectedVersion: gone.version });
    note({ containerId: null, type: 'journal', title: null, date: '2026-01-14', bodyMd: 'Maistelupäivä — uusi erä, *omenamehu*.' });
    note({
      containerId: null,
      type: 'journal',
      title: null,
      date: '2026-01-15',
      bodyMd: `Tehdaskäynti, [[project:${containers.covec}|Covec-linja]].\n\n\`\`\`sql\nSELECT 1; -- 'öljy'\n\`\`\`\n\n| Aika | Mitä |\n| --- | --- |\n| 9:00 | Palaveri |`,
    });
  });
}

/**
 * The project in the trash with its tasks (T-026, UC28): the project is restored; one task is
 * deleted on its own; then the delete of the project takes the others along, the subtask with its
 * parent. `ctx` has its own ID generator, so the IDs of every other seeded row stay as before.
 */
function seedTrash(ctx: WriteContext, containers: SeededContainers, people: SeededPeople): void {
  writeBatch(ctx, () => {
    const deleted = getEntity(ctx.db, containerEntity, containers.trashed);
    if (!deleted) throw new Error('seed: the project in the trash is missing');
    restoreEntity(ctx, containerEntity, deleted.id, { expectedVersion: deleted.version });
    let r: string | null = null;
    const task = (title: string, parentTaskId: string | null = null, priority: 2 | null = null) => {
      r = rankBetween(r, null);
      return createEntity(ctx, taskEntity, {
        containerId: containers.trashed,
        parentTaskId,
        rank: r,
        title,
        bodyMd: null,
        status: 'todo',
        priority,
        dueDate: null,
        startDate: null,
        doneAt: null,
        sourceRef: null,
        ownerPersonId: people.me,
        waitingPersonId: null,
        waitingOrganizationId: null,
        waitingSince: null,
      }).row;
    };
    const earlier = task(SEED_TASKS.trashedEarlier);
    deleteEntity(ctx, taskEntity, earlier.id, { expectedVersion: earlier.version });
    const parent = task(SEED_TASKS.withProject, null, 2);
    task(SEED_TASKS.withParent, parent.id);
    const project = getEntity(ctx.db, containerEntity, containers.trashed);
    if (!project) throw new Error('seed: the project to delete is missing');
    trashItem(ctx, { entity: 'container', id: project.id }, project.version);
  });
}

/** The seeded sites of each workspace (T-013), by name. Invented names only. */
export const SEED_SITES = {
  /** Code `pj`, first in the manual order; the default site of `SEED_ITEMS.energy`; has locations (one archived, one in the trash). */
  main: 'Pohjala',
  /** Code `kl`; `+kivi` matches it and `similar`, so the prefix is ambiguous. */
  second: 'Kivilahti',
  /** No code. */
  similar: 'Kivikoski',
  /** Code `vt`, archived; one open task keeps it. */
  archived: 'Vanha tehdas',
  /** In the trash, with its location deleted with it. */
  trashed: 'Suljettu toimipaikka',
} as const;

/** The seeded locations (T-013): of `SEED_SITES.main` unless named otherwise. */
export const SEED_LOCATIONS = {
  first: 'Mehuntuotanto',
  second: 'Pullotus',
  /** Archived. */
  archived: 'Vanha pullotus',
  /** In the trash, deleted on its own. */
  trashed: 'Purettu varasto',
  /** Of `SEED_SITES.second`. */
  ofSecond: 'Kylmävarasto',
  /** Of `SEED_SITES.trashed`: went to the trash with its site. */
  withSite: 'Raaka-ainevarasto',
} as const;

/** The seeded tasks with a site (T-013 trap T1: two projects with open tasks on one site, and one task on another site). */
export const SEED_SITE_TASKS = {
  /** `SEED_ITEMS.energy`, site `main`, needs presence, no owner. */
  meter: 'Asenna energiamittari',
  /** `SEED_ITEMS.energy`, site `second`, no owner. */
  readings: 'Lue mittarit',
  /** `SEED_ITEMS.energy`, site `main`, dropped (not open), no owner. */
  dropped: 'Kalibroi anturit',
  /** `SEED_ITEMS.energy`, the archived site, no owner. */
  onArchived: 'Vanha mittaus',
  /** `SEED_TASKS.install` of `SEED_ITEMS.covec` gets the site `main`: the second project on that site. */
} as const;

/**
 * Sites and locations through the write path (T-013, UC32): codes, an ambiguous prefix, an archived
 * site with a task, a site in the trash with its location, archived and deleted locations, the
 * default site of a project, tasks of two projects on one site and one on another. `ctx` has its own
 * ID generator, so the IDs of every other seeded row stay as before. The new tasks have no owner, so
 * the lists of "my tasks" stay as they were.
 */
function seedSites(ctx: WriteContext, containers: SeededContainers): void {
  writeBatch(ctx, () => {
    let r: string | null = null;
    const rank = (): string => {
      r = rankBetween(r, null);
      return r;
    };
    const site = (name: string, captureCode: string | null) => createEntity(ctx, siteEntity, { name, captureCode, rank: rank(), archivedAt: null }).row;
    const main = site(SEED_SITES.main, 'pj');
    const second = site(SEED_SITES.second, 'kl');
    site(SEED_SITES.similar, null);
    const archived = site(SEED_SITES.archived, 'vt');
    updateEntity(ctx, siteEntity, archived.id, { archivedAt: toUtcTimestamp(ctx.clock.now()) }, { expectedVersion: archived.version, merge: false });
    const closed = site(SEED_SITES.trashed, null);

    const location = (siteId: string, name: string) => createEntity(ctx, locationEntity, { siteId, name, rank: rank(), archivedAt: null }).row;
    location(main.id, SEED_LOCATIONS.first);
    location(main.id, SEED_LOCATIONS.second);
    const old = location(main.id, SEED_LOCATIONS.archived);
    updateEntity(ctx, locationEntity, old.id, { archivedAt: toUtcTimestamp(ctx.clock.now()) }, { expectedVersion: old.version, merge: false });
    const gone = location(main.id, SEED_LOCATIONS.trashed);
    deleteEntity(ctx, locationEntity, gone.id, { expectedVersion: gone.version });
    location(second.id, SEED_LOCATIONS.ofSecond);
    location(closed.id, SEED_LOCATIONS.withSite);
    trashItem(ctx, { entity: 'site', id: closed.id }, closed.version);

    const energy = ctx.db.prepare('SELECT id FROM container WHERE name = ?').pluck().get(SEED_ITEMS.energy) as string;
    const project = getEntity(ctx.db, containerEntity, energy);
    if (!project) throw new Error('seed: the project of the site tasks is missing');
    updateEntity(ctx, containerEntity, project.id, { siteId: main.id }, { expectedVersion: project.version, merge: false });
    let t: string | null = null;
    const task = (title: string, siteId: string, status: 'todo' | 'dropped' = 'todo', needsPresence = 0) => {
      t = rankBetween(t, null);
      return createEntity(ctx, taskEntity, {
        containerId: energy,
        parentTaskId: null,
        rank: t,
        title,
        bodyMd: null,
        status,
        priority: null,
        dueDate: null,
        startDate: null,
        doneAt: null,
        sourceRef: null,
        ownerPersonId: null,
        waitingPersonId: null,
        waitingOrganizationId: null,
        waitingSince: null,
        siteId,
        needsPresence,
      }).row;
    };
    task(SEED_SITE_TASKS.meter, main.id, 'todo', 1);
    task(SEED_SITE_TASKS.readings, second.id);
    task(SEED_SITE_TASKS.dropped, main.id, 'dropped');
    task(SEED_SITE_TASKS.onArchived, archived.id);
    // The second project on the site: a task of Covec-linja.
    const install = ctx.db.prepare('SELECT id FROM task WHERE container_id = ? AND title = ?').pluck().get(containers.covec, SEED_TASKS.install) as string;
    const row = getEntity(ctx.db, taskEntity, install);
    if (!row) throw new Error('seed: the task of the second project is missing');
    updateEntity(ctx, taskEntity, row.id, { siteId: main.id }, { expectedVersion: row.version, merge: false });
  });
}

/** The name of the seeded custom theme (T-067): the second user's, who uses it. The owner has none. */
export const SEED_THEME = 'Metsä "yö" 🌲';

/** The seeded meeting series, meetings, topics and decision of each workspace (T-017), by name. Invented names only. */
export const SEED_MEETINGS = {
  /** A series with three meetings, default attendees "me" and `SEED_PEOPLE.supplierContact`, cadence "joka toinen maanantai". */
  series: 'Tilannekatsaus Kallio',
  /** A series without meetings; one queued topic. */
  otherSeries: 'IT-palaveri',
  /** The meetings of `series`, oldest first; the newest is linked to the area `SEED_ITEMS.heating` and has notes, a decision and an action item. */
  dates: ['2026-01-01', '2026-01-08', '2026-01-15'],
  /** About `SEED_ITEMS.covec`: carried over in the first two meetings, discussed in the third (spec § 12.2 "agenda topics carried across several meetings"). */
  carriedTwice: 'Budjetti 2026',
  /** Discussed in the first meeting. */
  discussedFirst: 'Turvallisuuskierros 🦺 "Ö"',
  /** About `SEED_ITEMS.covec`: carried over in the newest meeting, so it is queued for the next one. */
  carriedLast: 'Koeajon aikataulu',
  /** Queued, never ticked: on the agenda of the newest meeting. */
  queued: 'Uusi työkalu',
  /** In the trash, with its outcome. */
  trashed: 'Poistettu aihe',
  /** The queued topic of `otherSeries`. */
  otherTopic: 'Varmuuskopioiden tarkistus',
  /** The default location of `series`; its two older meetings have none (T-066). */
  defaultLocation: 'Teams',
  /** The newest meeting: its own location and its free-text attendee. */
  location: 'Kallio, neuvotteluhuone "Ä"',
  guest: 'Vieras Åkerlund 🙂',
  /** The decision of the newest meeting, about `SEED_ITEMS.heating`. */
  decision: 'Hankitaan uusi kattila',
  /** The task made from an action item of the newest meeting (`source_ref` the meeting), in `SEED_ITEMS.heating`, no owner. */
  actionTask: 'Pyydä tarjous kattilasta',
} as const;

/**
 * Meeting series, meetings, the agenda backlog, outcomes and a decision through the write path
 * (T-017, UC5): a topic carried over in two meetings and discussed in the third, a topic carried in
 * the newest meeting, a queued topic, a topic in the trash with its outcome, notes with an action
 * item turned into a task (with its link rows), attendees, a second series without meetings. `ctx`
 * has its own ID generator, so the IDs of every other seeded row stay as before. The new task has no
 * owner, so the lists of "my tasks" stay as they were.
 */
function seedMeetings(ctx: WriteContext, containers: SeededContainers, people: SeededPeople): void {
  writeBatch(ctx, () => {
    const db = ctx.db;
    const heating = db.prepare("SELECT id FROM container WHERE kind = 'area' AND name = ?").pluck().get(SEED_ITEMS.heating) as string;
    const covec = containers.covec;
    const series = createEntity(ctx, meetingSeriesEntity, {
      name: SEED_MEETINGS.series,
      cadence: 'joka toinen maanantai',
      defaultAttendeeIdsJson: JSON.stringify([people.me, people.supplierContact]),
      defaultLocation: SEED_MEETINGS.defaultLocation,
    }).row;
    const other = createEntity(ctx, meetingSeriesEntity, { name: SEED_MEETINGS.otherSeries, cadence: null, defaultAttendeeIdsJson: '[]', defaultLocation: null }).row;
    let r: string | null = null;
    const topic = (seriesId: string, text: string, containerId: string | null) => {
      r = rankBetween(r, null);
      return createEntity(ctx, agendaTopicEntity, { seriesId, text, containerId, state: 'queued', rank: r }).row;
    };
    const carriedTwice = topic(series.id, SEED_MEETINGS.carriedTwice, covec);
    const discussedFirst = topic(series.id, SEED_MEETINGS.discussedFirst, null);
    const trashed = topic(series.id, SEED_MEETINGS.trashed, null);
    const carriedLast = topic(series.id, SEED_MEETINGS.carriedLast, covec);
    topic(series.id, SEED_MEETINGS.queued, null);
    topic(other.id, SEED_MEETINGS.otherTopic, null);

    const meeting = (date: string, containerId: string | null, own: { guestNamesJson: string; location: string | null } = { guestNamesJson: '[]', location: null }) =>
      createEntity(ctx, meetingEntity, {
        seriesId: series.id,
        containerId,
        folderId: null,
        date,
        title: SEED_MEETINGS.series,
        bodyMd: '',
        attendeeIdsJson: JSON.stringify([people.me, people.supplierContact]),
        ...own,
      }).row;
    const [d1, d2, d3] = SEED_MEETINGS.dates;
    const tick = (m: { id: string }, t: { id: string }, outcome: 'discussed' | 'carried') => {
      const meetingRow = getEntity(db, meetingEntity, m.id);
      const topicRow = getEntity(db, agendaTopicEntity, t.id);
      if (!meetingRow || !topicRow) throw new Error('seed: a meeting or topic is missing');
      setOutcome(ctx, meetingRow, topicRow, outcome);
    };
    const first = meeting(d1 as string, null);
    tick(first, carriedTwice, 'carried');
    tick(first, discussedFirst, 'discussed');
    tick(first, trashed, 'carried');
    const second = meeting(d2 as string, null);
    tick(second, carriedTwice, 'carried');
    const third = meeting(d3 as string, heating, { guestNamesJson: JSON.stringify([SEED_MEETINGS.guest]), location: SEED_MEETINGS.location });
    tick(third, carriedTwice, 'discussed');
    tick(third, carriedLast, 'carried');
    const gone = getEntity(db, agendaTopicEntity, trashed.id);
    if (!gone) throw new Error('seed: the topic to delete is missing');
    trashItem(ctx, { entity: 'agenda_topic', id: gone.id }, gone.version);

    // An action item turned into a task (spec UC31): the task names the meeting; the line links to the task.
    const action = createEntity(ctx, taskEntity, {
      containerId: heating,
      parentTaskId: null,
      rank: rankBetween(null, null),
      title: SEED_MEETINGS.actionTask,
      bodyMd: null,
      status: 'todo',
      priority: null,
      dueDate: null,
      startDate: null,
      doneAt: null,
      sourceRef: third.id,
      ownerPersonId: null,
      waitingPersonId: null,
      waitingOrganizationId: null,
      waitingSince: null,
    }).row;
    const body = [
      '## Muistiinpanot',
      '',
      `Paikalla @[person:${people.supplierContact}|Matti Meikäläinen].`,
      '',
      `- [ ] ${SEED_MEETINGS.actionTask} [[task:${action.id}|${SEED_MEETINGS.actionTask}]]`,
      '- [ ] Päivitä kaavio',
    ].join('\n');
    const notes = updateEntity(ctx, meetingEntity, third.id, { bodyMd: body }, { expectedVersion: third.version, merge: false }).row;
    syncLinks(ctx, 'meeting', notes.id, body);
    createEntity(ctx, decisionEntity, { meetingId: third.id, text: SEED_MEETINGS.decision, containerId: heating });
  });
}

/** The seeded item switched from a meeting to a note (T-020), by title. Invented names only. */
export const SEED_SWITCHED = {
  /**
   * A single meeting (no series) linked to the area `SEED_ITEMS.factoryIt`, with the attendee
   * `SEED_PEOPLE.supplierContact` and an open action item, switched to a note: the note is in that
   * area's "Notes and meetings" tab; the meeting half is hidden and keeps the attendee. It is not in
   * the folder tree (it is linked), so the shell looks as before.
   */
  title: 'Toimittajan aloituspalaveri',
  /** Its open action item (`- [ ]`). */
  action: 'Lähetä pöytäkirja Matille',
} as const;

/**
 * The note ↔ meeting switch of T-020 (spec UC31) through the server's own `switchType`: a meeting
 * made, given notes, and switched to a note. `ctx` has its own ID generator, so the IDs of every other
 * seeded row stay as before.
 */
function seedSwitched(ctx: WriteContext, containers: SeededContainers, people: SeededPeople): void {
  writeBatch(ctx, () => {
    const meeting = createEntity(ctx, meetingEntity, {
      seriesId: null,
      containerId: containers.factoryIt,
      folderId: null,
      date: '2026-01-12',
      title: SEED_SWITCHED.title,
      bodyMd: '',
      attendeeIdsJson: JSON.stringify([people.supplierContact]),
      guestNamesJson: '[]',
      location: null,
    }).row;
    const body = `Aloitettiin toimitus.\n\n- [ ] ${SEED_SWITCHED.action}\n- [x] Sovittu aikataulu`;
    const notes = updateEntity(ctx, meetingEntity, meeting.id, { bodyMd: body }, { expectedVersion: meeting.version, merge: false }).row;
    syncLinks(ctx, 'meeting', notes.id, body);
    switchType(ctx, 'meeting', meeting.id, notes.version, '2026-01-12' as CalendarDate);
  });
}

/** A 1×1 PNG image (70 bytes): the seeded screenshot. */
export const SEED_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
/** A tiny PDF file: the content of the seeded reference, for a test that writes it into the root (`SEED_ATTACHMENTS.referencePath`). */
export const SEED_PDF = Buffer.from('%PDF-1.4\n% Valmu seed\n%%EOF\n', 'utf8');
/** The seeded CSV file. */
const SEED_CSV = Buffer.from('Akseli;Arvo\nX;10,5\nY;"Ö"\n', 'utf8');

/** The seeded attachments of each workspace (T-016), by name, for tests that look for them. Invented names only. */
export const SEED_ATTACHMENTS = {
  /** The newest log entry of Covec-linja: a pasted screenshot (copy, PNG). */
  screenshot: 'Kuvakaappaus åäö 2026-01-15.png',
  /** The task `SEED_TASKS.install`: the same PNG again under another name; the file is stored once. */
  diagram: 'kaavio.png',
  /** Covec-linja itself: a CSV file (copy). */
  csv: 'Mittaukset "Ö".csv',
  /** Covec-linja itself: a reference to `onedrive/Projektit/Covec/sähkökaavio.pdf` (content `SEED_PDF`); a test that needs it writes the file. */
  reference: 'sähkökaavio.pdf',
  /** Covec-linja itself: a reference to a file that is never there (reported as missing, spec § 12.3). */
  missing: 'Poistettu.txt',
  /** The newest log entry of Covec-linja: a copy in the trash, deleted on its own; its file stays. */
  trashed: 'luonnos 🖼️.png',
  /**
   * The file root of every seeded workspace: `onedrive`, set to the folder `onedrive` of the data
   * directory (a relative path). The seed does not create that folder: the data directory holds only
   * workspace folders, and both references are missing until a test writes the file.
   */
  root: 'onedrive',
  /** Its path inside the root. */
  referencePath: 'Projektit/Covec/sähkökaavio.pdf',
  missingPath: 'Projektit/Poistettu.txt',
} as const;

/**
 * Attachments through the write path (T-016): a pasted screenshot on a log entry and the same file on
 * a task (one file, two rows), a CSV file and two references on the project, and a copy in the
 * trash. The copied files are written to the workspace's attachment folder by their SHA-256. `ctx`
 * has its own ID generator, so the IDs of every other seeded row stay as before.
 */
function seedAttachments(ctx: WriteContext, dataDir: string, workspaceDir: string, containers: SeededContainers): void {
  const folder = path.join(dataDir, workspaceDir, ATTACHMENT_DIR);
  mkdirSync(folder, { recursive: true });
  const store = (bytes: Buffer): string => {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(path.join(folder, sha256), bytes);
    return sha256;
  };
  writeBatch(ctx, () => {
    const db = ctx.db;
    const log = db.prepare("SELECT id FROM note WHERE type = 'log' AND title = ?").pluck().get(SEED_NOTES.logNewest) as string;
    const png = store(SEED_PNG);
    const copy = (ownerEntity: 'container' | 'note' | 'task', ownerId: string, filename: string, mime: string, bytes: Buffer, sha256: string) =>
      createEntity(ctx, attachmentEntity, { ownerEntity, ownerId, filename, mime, size: bytes.length, sha256, storage: 'copy', fileRoot: null, path: null }).row;
    copy('note', log, SEED_ATTACHMENTS.screenshot, 'image/png', SEED_PNG, png);
    const install = db.prepare('SELECT id FROM task WHERE title = ?').pluck().get(SEED_TASKS.install) as string;
    copy('task', install, SEED_ATTACHMENTS.diagram, 'image/png', SEED_PNG, png);
    copy('container', containers.covec, SEED_ATTACHMENTS.csv, 'text/csv', SEED_CSV, store(SEED_CSV));
    const reference = (filename: string, mime: string, size: number, relative: string) =>
      createEntity(ctx, attachmentEntity, {
        ownerEntity: 'container',
        ownerId: containers.covec,
        filename,
        mime,
        size,
        sha256: null,
        storage: 'reference',
        fileRoot: SEED_ATTACHMENTS.root,
        path: relative,
      }).row;
    reference(SEED_ATTACHMENTS.reference, 'application/pdf', SEED_PDF.length, SEED_ATTACHMENTS.referencePath);
    reference(SEED_ATTACHMENTS.missing, 'text/plain', 12, SEED_ATTACHMENTS.missingPath);
    const old = copy('note', log, SEED_ATTACHMENTS.trashed, 'image/png', SEED_PNG, png);
    deleteEntity(ctx, attachmentEntity, old.id, { expectedVersion: old.version });
  });
}

/** The seeded tags of each workspace (T-019, UC24), by name. Invented names only. */
export const SEED_TAGS = {
  /** On `SEED_TASKS.install`, `SEED_TASKS.call` and the project `SEED_ITEMS.covec`. */
  urgent: 'kiire',
  /** On `SEED_TASKS.install` and `SEED_TASKS.waiting`; removed from `SEED_TASKS.call` (its link is in the trash). */
  safety: 'turvallisuus',
  /** A name with a space and åäö, on no item. */
  budget: 'odottaa budjettia ä',
  /** In the trash, with its link to `SEED_TASKS.order` deleted with it. */
  trashed: 'entinen tunniste',
} as const;

/** The seeded saved views of each workspace besides the five built-in ones (T-019, UC26). */
export const SEED_VIEWS = {
  /** Pinned: open tasks of `SEED_ITEMS.covec` with the tag `urgent`, grouped by owner, sorted by due date. */
  covecUrgent: 'Covec kiireelliset',
  /** Names the project in the trash (`SEED_ITEMS.trashed`) in its filter: it shows a warning (C4). */
  stale: 'Vanhan projektin tehtävät',
  /** In the trash. */
  trashed: 'Poistettu näkymä',
} as const;

/**
 * Tags, tag links and saved views through the write path (T-019): tags on tasks and a project, a
 * removed link, a tag in the trash with its link, the five built-in views, a pinned view of the
 * owner, a view whose filter names a project in the trash, and a view in the trash. `ctx` has its own
 * ID generator, so the IDs of every other seeded row stay as before.
 */
function seedTagsAndViews(ctx: WriteContext, containers: SeededContainers): void {
  writeBatch(ctx, () => {
    const db = ctx.db;
    const taskId = (title: string) => db.prepare('SELECT id FROM task WHERE title = ?').pluck().get(title) as string;
    const tag = (name: string, colour: string) => createEntity(ctx, tagEntity, { name, colour }).row;
    const urgent = tag(SEED_TAGS.urgent, '#b42318');
    const safety = tag(SEED_TAGS.safety, '#17663a');
    tag(SEED_TAGS.budget, '#8a5300');
    const old = tag(SEED_TAGS.trashed, '#566070');
    addTag(ctx, urgent.id, 'task', taskId(SEED_TASKS.install));
    addTag(ctx, urgent.id, 'task', taskId(SEED_TASKS.call));
    addTag(ctx, urgent.id, 'container', containers.covec);
    addTag(ctx, safety.id, 'task', taskId(SEED_TASKS.install));
    addTag(ctx, safety.id, 'task', taskId(SEED_TASKS.waiting));
    addTag(ctx, safety.id, 'task', taskId(SEED_TASKS.call));
    removeTag(ctx, safety.id, taskId(SEED_TASKS.call));
    addTag(ctx, old.id, 'task', taskId(SEED_TASKS.order));
    trashItem(ctx, { entity: 'tag', id: old.id }, old.version);

    ensureBuiltinViews(ctx);
    let r = db.prepare('SELECT max(rank) FROM saved_view').pluck().get() as string;
    const view = (name: string, definition: ViewDefinition, pinned: boolean) => {
      r = rankBetween(r, null);
      return createEntity(ctx, savedViewEntity, {
        name,
        screen: 'tasks',
        ownerUserId: ctx.userId,
        shared: 0,
        pinned: pinned ? 1 : 0,
        onOverview: 0,
        rank: r,
        definitionJson: JSON.stringify(definition),
        builtinKey: null,
      }).row;
    };
    const base = emptyDefinition();
    view(
      SEED_VIEWS.covecUrgent,
      { ...base, filters: { containerIds: [containers.covec], tagIds: [urgent.id], statuses: ['todo', 'doing', 'waiting'] }, sort: [{ column: 'due', dir: 'asc' }], group: 'owner' },
      true,
    );
    view(SEED_VIEWS.stale, { ...base, filters: { containerIds: [containers.trashed, containers.covec] } }, false);
    const gone = view(SEED_VIEWS.trashed, base, false);
    deleteEntity(ctx, savedViewEntity, gone.id, { expectedVersion: gone.version });
  });
}

/** The seeded custom fields of each workspace (T-023, UC33), by name. Invented names and addresses only. */
export const SEED_CUSTOM_FIELDS = {
  /** On tasks and projects, with the URL template `taviTemplate`. */
  tavi: 'Tavi-kortti',
  taviTemplate: 'https://tavi.example/kortti/{value}',
  /** The value on `SEED_TASKS.install`: a space, a slash and åäö, so that its link shows the URL-encoding. */
  taviInstall: 'NK 4711/ä',
  /** The value on `SEED_ITEMS.covec`. */
  taviCovec: 'NK-1000',
  /** On tasks only, no URL template. */
  tuvo: 'Tuvo',
  /** The value on `SEED_TASKS.call`: itself a URL, so it renders as a link. A value on `SEED_TASKS.install` was cleared (its row is in the trash). */
  tuvoCall: 'https://tuvo.example/tiketti/88',
  /** On projects, areas, notes and meetings. */
  order: 'Tilausnumero',
  /** The values of `order` on `SEED_ITEMS.covec`, on the newest log entry of Covec-linja and on the newest meeting. */
  orderCovec: 'PO-2026-001 Ö',
  orderLog: 'PO-2026-002',
  orderMeeting: 'PO-2026-003',
  /** Archived, with a value on `SEED_TASKS.install`. */
  archived: 'Entinen viite',
  archivedValue: 'EV-7',
  /** In the trash with its value on `SEED_TASKS.order`. */
  trashed: 'Poistettu kenttä',
} as const;

/** The seeded links of each workspace (T-023, UC33), on `SEED_ITEMS.covec` unless said otherwise. Invented names and addresses only. */
export const SEED_LINKS = {
  /** A URL. */
  teams: 'Teams-kanava',
  teamsUrl: 'https://teams.example/kanava/covec',
  /** A folder: the file root `SEED_ATTACHMENTS.root` and `folderPath` (the seed does not create it). */
  folder: 'Projektikansio',
  folderPath: 'Projektit/Covec',
  /** A file: the file root `SEED_ATTACHMENTS.root` and `filePath` (the seed does not create it). */
  file: 'Avoimet asiat',
  filePath: 'Projektit/Covec/avoimet.xlsx',
  /** A URL on the newest log entry of Covec-linja. */
  logUrl: 'Mittauspöytäkirja',
  /** A link of Covec-linja in the trash. */
  trashed: 'Poistettu linkki',
} as const;

/**
 * Custom fields, their values and links through the write path (T-023): fields on several item
 * types, a URL template, an archived field and one in the trash with its value, a cleared value (in
 * the trash), values on tasks, a project, a log entry and a meeting; URL, folder and file links on a
 * project, a link on a log entry and one in the trash. `ctx` has its own ID generator, so the IDs of
 * every other seeded row stay as before.
 */
function seedCustomFields(ctx: WriteContext, containers: SeededContainers): void {
  writeBatch(ctx, () => {
    const db = ctx.db;
    const id = (sql: string, ...params: unknown[]) => db.prepare(sql).pluck().get(...params) as string;
    const install = id('SELECT id FROM task WHERE title = ?', SEED_TASKS.install);
    const call = id('SELECT id FROM task WHERE title = ?', SEED_TASKS.call);
    const order = id('SELECT id FROM task WHERE title = ?', SEED_TASKS.order);
    const log = id("SELECT id FROM note WHERE type = 'log' AND title = ?", SEED_NOTES.logNewest);
    const meeting = id('SELECT id FROM meeting WHERE date = ? AND deleted_at IS NULL', SEED_MEETINGS.dates[2]);
    let r: string | null = null;
    const rank = (): string => {
      r = rankBetween(r, null);
      return r;
    };
    const field = (name: string, appliesTo: string[], urlTemplate: string | null = null) =>
      createEntity(ctx, customFieldEntity, { name, appliesToJson: JSON.stringify(appliesTo), urlTemplate, rank: rank(), archivedAt: null }).row;
    const tavi = field(SEED_CUSTOM_FIELDS.tavi, ['project', 'task'], SEED_CUSTOM_FIELDS.taviTemplate);
    const tuvo = field(SEED_CUSTOM_FIELDS.tuvo, ['task']);
    const po = field(SEED_CUSTOM_FIELDS.order, ['project', 'area', 'note', 'meeting']);
    const archived = field(SEED_CUSTOM_FIELDS.archived, ['task']);
    const gone = field(SEED_CUSTOM_FIELDS.trashed, ['task']);
    writeValue(ctx, tavi, 'task', install, SEED_CUSTOM_FIELDS.taviInstall, null);
    writeValue(ctx, tavi, 'container', containers.covec, SEED_CUSTOM_FIELDS.taviCovec, null);
    writeValue(ctx, tuvo, 'task', call, SEED_CUSTOM_FIELDS.tuvoCall, null);
    // A cleared value: its row is in the trash.
    const cleared = writeValue(ctx, tuvo, 'task', install, 'TY-1', null);
    writeValue(ctx, tuvo, 'task', install, '', cleared?.version ?? null);
    writeValue(ctx, po, 'container', containers.covec, SEED_CUSTOM_FIELDS.orderCovec, null);
    writeValue(ctx, po, 'note', log, SEED_CUSTOM_FIELDS.orderLog, null);
    writeValue(ctx, po, 'meeting', meeting, SEED_CUSTOM_FIELDS.orderMeeting, null);
    writeValue(ctx, archived, 'task', install, SEED_CUSTOM_FIELDS.archivedValue, null);
    updateEntity(ctx, customFieldEntity, archived.id, { archivedAt: ctx.clock.now().toISOString() }, { expectedVersion: archived.version, merge: false });
    writeValue(ctx, gone, 'task', order, 'X-1', null);
    trashItem(ctx, { entity: 'custom_field', id: gone.id }, gone.version);

    let l: string | null = null;
    const link = (ownerEntity: 'container' | 'note', ownerId: string, label: string, target: { url: string } | { kind: 'file' | 'folder'; path: string }) => {
      l = rankBetween(l, null);
      const columns =
        'url' in target
          ? { kind: 'url' as const, url: target.url, fileRoot: null, path: null }
          : { kind: target.kind, url: null, fileRoot: SEED_ATTACHMENTS.root, path: target.path };
      return createEntity(ctx, resourceLinkEntity, { ownerEntity, ownerId, label, ...columns, rank: l }).row;
    };
    link('container', containers.covec, SEED_LINKS.teams, { url: SEED_LINKS.teamsUrl });
    link('container', containers.covec, SEED_LINKS.folder, { kind: 'folder', path: SEED_LINKS.folderPath });
    link('container', containers.covec, SEED_LINKS.file, { kind: 'file', path: SEED_LINKS.filePath });
    link('note', log, SEED_LINKS.logUrl, { url: 'https://docs.example/poytakirja?id=12&lang=fi' });
    const old = link('container', containers.covec, SEED_LINKS.trashed, { url: 'https://old.example/' });
    trashItem(ctx, { entity: 'resource_link', id: old.id }, old.version);
  });
}

/**
 * The seeded recurring templates and dependencies of each workspace (T-022), by title. The area
 * `ATEX` has two templates: `inspection` (the first working day of the month, public holidays
 * skipped, 10:00, 7 days ahead, from 2025-10-01, its rule set again on 2026-01-05 so it generates from
 * then, with the reference note as its instructions and no owner) with its past occurrences 2025-10-01
 * and 2025-11-03 done and 2025-12-01 dropped;
 * and `scan` (the last Thursday, 3 days ahead, from 2026-01-01, its lead days changed once) whose
 * first occurrence 2026-01-29 is not due yet. On the test clock (2026-01-15) the generator creates
 * nothing. `SEED_TASKS.backups` is blocked by the done `SEED_TASKS.report`, so it is "now unblocked"
 * (its owner is not "me", so Next 5 does not change); `SEED_TASKS.order` was blocked by
 * `SEED_TASKS.call` and the dependency was removed (in the trash).
 */
export const SEED_RECURRING = {
  inspection: 'ATEX-tarkastuskierros',
  inspectionRrule: 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1',
  inspectionOccurrences: ['2025-10-01', '2025-11-03', '2025-12-01'],
  scan: 'Lattiakaivojen tarkastus "Ö"',
  scanRrule: 'FREQ=MONTHLY;BYDAY=-1TH',
} as const;

/** T-022: recurring templates with past occurrences, and dependencies, through the write path. */
function seedRecurringAndDependencies(ctx: WriteContext, people: SeededPeople): void {
  writeBatch(ctx, () => {
    const db = ctx.db;
    const id = (sql: string, ...params: unknown[]) => db.prepare(sql).pluck().get(...params) as string;
    const atex = id('SELECT id FROM container WHERE name = ?', SEED_ITEMS.atex);
    const reference = id("SELECT id FROM note WHERE type = 'reference' AND title = ?", SEED_NOTES.reference);
    const inspection = createEntity(ctx, recurringTemplateEntity, {
      containerId: atex,
      title: SEED_RECURRING.inspection,
      bodyMd: '- [ ] Kierrä Ex-tilat\n- [ ] Kirjaa havainnot ✅',
      rrule: SEED_RECURRING.inspectionRrule,
      startsOn: '2025-10-01',
      skipHolidays: 1,
      timeOfDay: '10:00',
      leadDays: 7,
      generateFrom: '2026-01-05',
      ownerPersonId: null,
      instructionNoteId: reference,
    }).row;
    let r: string | null = null;
    SEED_RECURRING.inspectionOccurrences.forEach((date, i) => {
      r = rankBetween(r, null);
      const status = i < 2 ? 'done' : 'dropped';
      createEntity(ctx, taskEntity, {
        containerId: atex,
        parentTaskId: null,
        rank: r,
        title: SEED_RECURRING.inspection,
        bodyMd: inspection.bodyMd,
        status,
        priority: null,
        dueDate: date,
        startDate: null,
        doneAt: status === 'done' ? toUtcTimestamp(ctx.clock.now()) : null,
        sourceRef: reference,
        ownerPersonId: people.me,
        waitingPersonId: null,
        waitingOrganizationId: null,
        waitingSince: null,
        siteId: null,
        needsPresence: 0,
        recurringTemplateId: inspection.id,
        occurrenceDate: date,
      });
    });
    const scan = createEntity(ctx, recurringTemplateEntity, {
      containerId: atex,
      title: SEED_RECURRING.scan,
      bodyMd: null,
      rrule: SEED_RECURRING.scanRrule,
      startsOn: '2026-01-01',
      skipHolidays: 0,
      timeOfDay: null,
      leadDays: 7,
      generateFrom: '2026-01-01',
      ownerPersonId: null,
      instructionNoteId: null,
    }).row;
    updateEntity(ctx, recurringTemplateEntity, scan.id, { leadDays: 3 }, { expectedVersion: scan.version, merge: false });

    const task = (title: string) => id('SELECT id FROM task WHERE title = ? AND deleted_at IS NULL', title);
    createEntity(ctx, taskDependencyEntity, { taskId: task(SEED_TASKS.backups), blockerTaskId: task(SEED_TASKS.report) });
    const removed = createEntity(ctx, taskDependencyEntity, { taskId: task(SEED_TASKS.order), blockerTaskId: task(SEED_TASKS.call) }).row;
    deleteEntity(ctx, taskDependencyEntity, removed.id, { expectedVersion: removed.version });
  });
}

export function seedDataDirectory(dataDir: string, options: SeedOptions): SeedResult {
  const nowDate = options.clock === 'system' ? new Date() : new Date(Date.parse(options.clock));
  const now = () => nowDate;
  const stamp = nowDate.toISOString();
  const random = prng(options.seed);
  const id = () => seededId(nowDate.getTime(), random);
  // T-026's rows draw from their own sequence, so they do not shift the IDs of the rows above.
  const trashRandom = prng(options.seed + 26_026);
  const trashId = () => seededId(nowDate.getTime(), trashRandom);
  // T-013's rows (sites and locations) too.
  const siteRandom = prng(options.seed + 13_013);
  const siteId = () => seededId(nowDate.getTime(), siteRandom);
  // T-017's rows (meetings) too.
  const meetingRandom = prng(options.seed + 17_017);
  const meetingId = () => seededId(nowDate.getTime(), meetingRandom);
  // T-016's rows (attachments) too.
  const attachmentRandom = prng(options.seed + 16_016);
  const attachmentId = () => seededId(nowDate.getTime(), attachmentRandom);
  // T-019's rows (tags, tag links and saved views) too.
  const tagRandom = prng(options.seed + 19_019);
  const tagId = () => seededId(nowDate.getTime(), tagRandom);
  // T-023's rows (custom fields, values and links) too.
  const fieldRandom = prng(options.seed + 23_023);
  const fieldId = () => seededId(nowDate.getTime(), fieldRandom);
  // T-022's rows (recurring templates, their occurrences and dependencies) too.
  const recurringRandom = prng(options.seed + 22_022);
  const recurringId = () => seededId(nowDate.getTime(), recurringRandom);
  const switchedRandom = prng(options.seed + 20_020);
  const switchedId = () => seededId(nowDate.getTime(), switchedRandom);

  // T-067: the custom theme.
  const themeId = seededId(nowDate.getTime(), prng(options.seed + 67_067));

  const users = [
    { id: id(), name: 'Åsa Öhman' },
    { id: id(), name: 'Testi 🙂 Käyttäjä' },
  ];
  const count = options.workspaces ?? 2;
  if (!Number.isInteger(count) || count < 1 || count > WORKSPACE_NAMES.length) {
    throw new Error(`seed: workspaces must be 1-${WORKSPACE_NAMES.length}, got ${count}`);
  }
  const workspaces: SeededWorkspace[] = WORKSPACE_NAMES.slice(0, count).map((name) => {
    const wid = id();
    return { name, id: wid, dir: wid };
  });
  const owner = users[0];
  const viewer = users[1];
  if (!owner || !viewer) throw new Error('seed: users missing');

  // Workspace databases first, so the registry never names a missing file.
  for (const w of workspaces) {
    mkdirSync(path.join(dataDir, w.dir), { recursive: true });
    const result = upgradeDatabase(path.join(dataDir, w.dir, WORKSPACE_DB_FILE), { kind: 'workspace', now });
    try {
      result.db
        .prepare('INSERT INTO workspace_settings (id, workspace_id, name, created_at, created_by) VALUES (1, ?, ?, ?, ?)')
        .run(w.id, w.name, stamp, owner.id);
      // The settings of T-007, each workspace different: the sort order is not the creation order.
      const s = WORKSPACE_SETTINGS[workspaces.indexOf(w)];
      if (!s) throw new Error('seed: settings missing');
      result.db
        .prepare(
          'UPDATE workspace_settings SET accent_colour = ?, sort_order = ?, capture_prefix = ?, enabled_features_json = ?, time_zone = ?, currency = ?, vat_basis_points = ? WHERE id = 1',
        )
        .run(s.colour, s.sortOrder, s.prefix, JSON.stringify(s.features), s.timeZone, s.currency, s.vat);
      const ctx: WriteContext = { db: result.db, clock: { now }, userId: owner.id, newId: id };
      const containers = seedContainers(ctx, owner.id);
      const people = seedPeople(ctx, { owner, other: viewer });
      const tasks = seedTasks(ctx, containers, people);
      seedTrash({ ...ctx, newId: trashId }, containers, people);
      seedNotes(ctx, containers, people, tasks);
      seedSites({ ...ctx, newId: siteId }, containers);
      seedMeetings({ ...ctx, newId: meetingId }, containers, people);
      seedAttachments({ ...ctx, newId: attachmentId }, dataDir, w.dir, containers);
      seedTagsAndViews({ ...ctx, newId: tagId }, containers);
      seedCustomFields({ ...ctx, newId: fieldId }, containers);
      seedRecurringAndDependencies({ ...ctx, newId: recurringId }, people);
      seedSwitched({ ...ctx, newId: switchedId }, containers, people);
    } finally {
      result.db.close();
    }
  }

  const instance = upgradeDatabase(path.join(dataDir, INSTANCE_DB_FILE), { kind: 'instance', now, context: { dataDir } });
  try {
    instance.db.transaction(() => {
      const addUser = instance.db.prepare('INSERT INTO user (id, name, created_at) VALUES (?, ?, ?)');
      for (const u of users) addUser.run(u.id, u.name, stamp);
      const addWorkspace = instance.db.prepare('INSERT INTO workspace (id, dir, registered_at) VALUES (?, ?, ?)');
      for (const w of workspaces) addWorkspace.run(w.id, w.dir, stamp);
      const addMember = instance.db.prepare('INSERT INTO membership (user_id, workspace_id, role) VALUES (?, ?, ?)');
      for (const w of workspaces) addMember.run(owner.id, w.id, 'owner');
      const second = workspaces[1];
      if (second) addMember.run(viewer.id, second.id, 'viewer');
      // T-007: the local user of a VALMU_AUTH=none start, and one user's own settings.
      instance.db.prepare('INSERT INTO instance_settings (id, local_user_id, created_at) VALUES (1, ?, ?)').run(owner.id, stamp);
      // T-067: that user has a custom theme and uses it; the owner has none.
      instance.db
        .prepare(
          `INSERT INTO custom_theme (id, user_id, name, base, background, panel, line, text, secondary_text, created_at, updated_at)
           VALUES (?, ?, ?, 'dark', '#10201a', '#182b23', '#2f4a3e', '#e6f2ec', '#9db8ab', ?, ?)`,
        )
        .run(themeId, viewer.id, SEED_THEME, stamp, stamp);
      instance.db
        .prepare("INSERT INTO user_setting (user_id, language, theme, key_bindings_json, updated_at, custom_theme_id) VALUES (?, 'en', 'dark', ?, ?, ?)")
        .run(viewer.id, JSON.stringify({ 'switch-workspace-1': 'Alt+Shift+1', 'Ö-toiminto': 'Ctrl+Ö' }), stamp, themeId);
      // T-016: the file root `onedrive` of every workspace, relative to the data directory, so the seed stays the same in any folder.
      const addRoot = instance.db.prepare('INSERT INTO file_root (workspace_id, name, path, updated_at) VALUES (?, ?, ?, ?)');
      for (const w of workspaces) addRoot.run(w.id, SEED_ATTACHMENTS.root, SEED_ATTACHMENTS.root, stamp);
    })();
  } finally {
    instance.db.close();
  }

  const manifest = { seed: options.seed, clock: options.clock, schemaVersion: SCHEMA_VERSION };
  writeFileSync(path.join(dataDir, SEED_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  return { users, workspaces };
}
