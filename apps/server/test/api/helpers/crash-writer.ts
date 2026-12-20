// Child process of durability.test.ts (spec § 12.4 "Crash during writes"): writes tasks into one
// workspace database through the app's own write path (`writeBatch` + `createEntity`, the database
// opened with `openDatabase`: WAL, `synchronous = FULL`), as fast as it can, and acknowledges each
// write on stdout only after its transaction committed. The parent kills it at a random moment.
// Usage: node --import tsx crash-writer.ts '<json>'   json: { file, userId, containerId }
import { writeSync } from 'node:fs';
import { systemClock } from '../../../src/clock.ts';
import { openDatabase } from '../../../src/db/sqlite.ts';
import { createEntity, taskEntity, type WriteContext, writeBatch } from '../../../src/entities/index.ts';

const spec = JSON.parse(process.argv[2] ?? '{}') as { file: string; userId: string; containerId: string };
const db = openDatabase(spec.file);
const ctx: WriteContext = { db, clock: systemClock, userId: spec.userId };
writeSync(1, 'READY\n');
for (let n = 0; ; n++) {
  // Two rows per transaction (a task and its audit row), and every few writes a batch of three tasks.
  const ids = writeBatch(ctx, () => {
    const count = n % 5 === 0 ? 3 : 1;
    const out: string[] = [];
    for (let k = 0; k < count; k++) {
      out.push(createEntity(ctx, taskEntity, { containerId: spec.containerId, rank: 'n', title: `crash ${n}.${k}`, status: 'todo' }).row.id);
    }
    return out;
  });
  // Synchronous: once the parent reads an ID, its transaction is on disk.
  writeSync(1, `ACK ${ids.join(' ')}\n`);
}
