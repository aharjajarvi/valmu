// Size of the Overview and the sidebar signals (task T-021): on a generated workspace with 200
// projects in 20 folders and 10 000 tasks, `buildOverview` and `buildAttention` (what the routes
// `GET overview` and `GET attention` answer) each read one fixed set of queries, not one query per
// project or task, and finish within a time limit. It is in the migration suite because it works on a
// real SQLite file of the head schema, like the size test of T-011.
import path from 'node:path';
import { AttentionResponse, OverviewResponse } from '@valmu/schema';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { TIME_SLACK } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/index.ts';
import type { Db } from '../../src/db/sqlite.ts';
import { buildAttention, buildOverview } from '../../src/overview/build.ts';
import { HEAD, makeWorkspaceDb, NOW } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const FOLDERS = 20;
const PROJECTS = 200;
const TASKS = 10_000;
/**
 * Both answers together, three times each (the first warms the statement cache). The development PC
 * took 0.42 s for the six on 2026-11-14 (docs/tasks/T-021.md L5); the CI runners are three to four
 * times slower (T-038), so the limit is 5 s. Reading one query per task stays under it (cached
 * statements), so the first test, which counts the statements, is the guard of that (L7). The CI
 * runners took up to 1.2 s (runs 50675558164 to 51046740746).
 */
const TIME_TARGET_MS = 5_000; // spec § 11 page loads; enforced with slack until performance work (D-097)
const TIME_LIMIT_MS = TIME_TARGET_MS * TIME_SLACK;

function id(prefix: string, n: number): string {
  return `01KF0E44M0${prefix}${String(n).padStart(16 - prefix.length, '0')}`;
}

/** A head-schema workspace file: `projects` projects in 20 folders (two levels) and `tasks` tasks, each with its audit-log row. */
function workspace(projects: number, tasks: number): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, HEAD.workspace, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: 'Iso tila', createdBy: 'U1' });
  const db = openDatabase(file);
  const common = `'${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
  const audit = db.prepare(
    `INSERT INTO audit_log (id, created_at, created_by, updated_at, updated_by, version, deleted_at, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES (?, ${common}, ?, ?, ?, 1, 'U1', NULL, '${NOW}', '${NOW}', 'create', '{}', 'create')`,
  );
  const folder = db.prepare(`INSERT INTO folder (id, created_at, created_by, updated_at, updated_by, version, deleted_at, name, parent_folder_id, rank) VALUES (?, ${common}, ?, ?, ?)`);
  const project = db.prepare(
    `INSERT INTO container (id, created_at, created_by, updated_at, updated_by, version, deleted_at, kind, name, folder_id, rank, status, review_date) VALUES (?, ${common}, 'project', ?, ?, ?, ?, ?)`,
  );
  const task = db.prepare(
    `INSERT INTO task (id, created_at, created_by, updated_at, updated_by, version, deleted_at, container_id, parent_task_id, rank, title, body_md, status, priority, due_date, waiting_since, done_at)
     VALUES (?, ${common}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  try {
  db.transaction(() => {
    for (let f = 0; f < FOLDERS; f++) {
      folder.run(id('F', f), `Kansio ${f}`, f < 5 ? null : id('F', f % 5), `f${String(f).padStart(3, '0')}`);
      audit.run(id('FA', f), 'folder', id('F', f), null);
    }
    for (let p = 0; p < projects; p++) {
      const pid = id('P', p);
      project.run(pid, `Projekti ${p} åäö`, id('F', p % FOLDERS), `p${String(p).padStart(4, '0')}`, p % 10 === 0 ? 'waiting' : 'active', p % 7 === 0 ? '2026-01-10' : null);
      audit.run(id('PA', p), 'container', pid, pid);
    }
    let parent: string | null = null;
    for (let t = 0; t < tasks; t++) {
      const tid = id('T', t);
      const containerId = id('P', t % projects);
      const parentId = t % 5 === 0 ? null : parent;
      if (t % 5 === 0) parent = tid;
      const status = t % 11 === 0 ? 'waiting' : t % 7 === 0 ? 'done' : t % 3 === 0 ? 'doing' : 'todo';
      // Due dates spread from 30 days before the clock's day to 60 days after it; every fourth task has none.
      const due = t % 4 === 0 ? null : new Date(Date.parse('2025-12-16T00:00:00Z') + (t % 90) * 86_400_000).toISOString().slice(0, 10);
      task.run(
        tid,
        containerId,
        parentId,
        `r${String(t).padStart(5, '0')}x`,
        `Tehtävä ${t} "Ö" 🧪`,
        t % 3 === 0 ? `Muistiinpano ${t}\n\n- [ ] kohta ${'x'.repeat(200)}` : null,
        status,
        t % 4 === 0 ? null : (t % 3) + 1,
        due,
        status === 'waiting' ? '2025-12-01T08:00:00.000Z' : null,
        status === 'done' ? NOW : null,
      );
      audit.run(id('TA', t), 'task', tid, containerId);
    }
  })();
  } finally {
    db.close();
  }
  return file;
}

/** The database with a counter of every statement it prepares. */
function counting(db: Db): { db: Db; count(): number } {
  let n = 0;
  const proxy = new Proxy(db, {
    get(target, key, receiver) {
      if (key === 'prepare') {
        return (sql: string) => {
          n += 1;
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db: proxy, count: () => n };
}

const now = new Date('2026-01-15T09:00:00.000Z');

describe('size: the Overview and the sidebar signals of a workspace with 200 projects and 10 000 tasks', () => {
  it('read the same number of statements as a workspace with 2 projects and 10 tasks', () => {
    const counts = [workspace(2, 10), workspace(PROJECTS, TASKS)].map((file) => {
      const raw = openDatabase(file);
      try {
        const c = counting(raw);
        buildOverview(c.db, 'U1', now);
        const overview = c.count();
        buildAttention(c.db, 'U1', now);
        return [overview, c.count() - overview];
      } finally {
        raw.close();
      }
    });
    expect(counts[1]).toEqual(counts[0]);
    // Overview: the settings row, "me", containers, folders, the open tasks and the full rows of the
    // listed tasks (the generated file has no optional feature on, so no site query). Attention: the first five.
    expect(counts[0]).toEqual([6, 5]);
  });

  it(`answer within ${TIME_TARGET_MS / 1000} s (with ${TIME_SLACK} times slack, D-097), three times each, with every project and folder in the answer`, () => {
    const db = openDatabase(workspace(PROJECTS, TASKS));
    try {
      const started = performance.now();
      let overview: OverviewResponse | undefined;
      let attention: AttentionResponse | undefined;
      const times: number[] = [];
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        overview = OverviewResponse.parse(JSON.parse(JSON.stringify(buildOverview(db, 'U1', now))));
        const t1 = performance.now();
        attention = AttentionResponse.parse(JSON.parse(JSON.stringify(buildAttention(db, 'U1', now))));
        times.push(Math.round(t1 - t0), Math.round(performance.now() - t1));
      }
      const elapsed = performance.now() - started;
      expect(overview?.projects).toHaveLength(PROJECTS);
      expect(overview?.folders).toHaveLength(FOLDERS);
      expect(overview?.next).toHaveLength(5);
      expect(overview?.lists.overdue.length).toBeGreaterThan(1000);
      expect(attention?.flagged.length).toBeGreaterThan(100);
      console.log(`overview size test: ${PROJECTS} projects, ${TASKS} tasks; overview and attention in ms: ${times.join(', ')}; total ${Math.round(elapsed)} ms`);
      expect(elapsed).toBeLessThan(TIME_LIMIT_MS);
    } finally {
      db.close();
    }
  });
});
