// The migration sets, in order. A new migration is a new file `NNNN-<name>.ts` in the folder of
// its database kind, added at the end of its list here. Never edit or reorder a listed entry.
import { migration as instance0001 } from './instance/0001-initial.ts';
import { migration as instance0002 } from './instance/0002-local-user-and-user-settings.ts';
import { migration as instance0003 } from './instance/0003-file-roots.ts';
import { migration as instance0004 } from './instance/0004-custom-themes.ts';
import type { DatabaseKind, MigrationSet } from './types.ts';
import { migration as workspace0001 } from './workspace/0001-initial.ts';
import { migration as workspace0002 } from './workspace/0002-entity-base.ts';
import { migration as workspace0003 } from './workspace/0003-workspace-settings.ts';
import { migration as workspace0004 } from './workspace/0004-projects-areas-folders-pins.ts';
import { migration as workspace0005 } from './workspace/0005-tasks.ts';
import { migration as workspace0006 } from './workspace/0006-people.ts';
import { migration as workspace0007 } from './workspace/0007-notes-and-links.ts';
import { migration as workspace0008 } from './workspace/0008-sites-and-locations.ts';
import { migration as workspace0009 } from './workspace/0009-meetings-and-agenda.ts';
import { migration as workspace0010 } from './workspace/0010-attachments.ts';
import { migration as workspace0011 } from './workspace/0011-tags-and-saved-views.ts';
import { migration as workspace0012 } from './workspace/0012-backup-and-export-settings.ts';
import { migration as workspace0013 } from './workspace/0013-search-index.ts';
import { migration as workspace0014 } from './workspace/0014-attention-settings.ts';
import { migration as workspace0015 } from './workspace/0015-custom-fields-and-links.ts';
import { migration as workspace0016 } from './workspace/0016-task-dependencies-and-recurring-tasks.ts';
import { migration as workspace0017 } from './workspace/0017-note-meeting-type-switch.ts';
import { migration as workspace0018 } from './workspace/0018-meeting-guests-and-location.ts';

export type { DatabaseKind, DeclaredTableChange, Migration, MigrationSet } from './types.ts';

export const MIGRATIONS: Readonly<Record<DatabaseKind, MigrationSet>> = {
  instance: [instance0001, instance0002, instance0003, instance0004],
  workspace: [
    workspace0001,
    workspace0002,
    workspace0003,
    workspace0004,
    workspace0005,
    workspace0006,
    workspace0007,
    workspace0008,
    workspace0009,
    workspace0010,
    workspace0011,
    workspace0012,
    workspace0013,
    workspace0014,
    workspace0015,
    workspace0016,
    workspace0017,
    workspace0018,
  ],
};
