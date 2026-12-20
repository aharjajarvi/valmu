// Child process of interrupted.test.ts: runs one upgrade and kills its own process at the given
// statement boundary (spec § 12.2 "interrupted migration"). A hard kill, not an exception: no
// rollback code runs, as when the power fails or the process is killed.
// Usage: node --import tsx upgrade-child.ts '<json>', or node <bundle of this file> '<json>' (interrupted.test.ts)
//   json: { file, set, kill: { phase, version, index } | { afterCommit: phase } }
import { writeSync } from 'node:fs';
import { type MigrationPhase, upgradeDatabase } from '../../../src/db/index.ts';
import { now, SETS } from './sets.ts';

interface KillAt {
  phase?: MigrationPhase;
  version?: number;
  index?: number;
  afterCommit?: MigrationPhase;
}

const spec = JSON.parse(process.argv[2] ?? '{}') as { file: string; set: string; kill: KillAt };
const chosen = SETS[spec.set];
if (!chosen) throw new Error(`unknown set ${spec.set}`);

function die(): never {
  writeSync(1, 'KILLED\n');
  process.kill(process.pid, 'SIGKILL');
  throw new Error('unreachable');
}

const result = upgradeDatabase(spec.file, {
  kind: chosen.kind,
  migrations: chosen.set,
  now,
  hooks: {
    beforeStatement: (info) => {
      const k = spec.kill;
      if (k.phase === info.phase && k.version === info.migration.version && k.index === info.index) die();
    },
    afterCommit: (phase) => {
      if (spec.kill.afterCommit === phase) die();
    },
  },
});
result.db.close();
writeSync(1, `DONE ${result.status}\n`);
