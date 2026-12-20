// The warning of the priority-1 limit (task T-021; spec § 7 "Limits: 3 priority-1 tasks per project.
// Exceeding it triggers a warning"). Shown above the task list of a project or an area when it has
// more open priority-1 tasks than the workspace's limit: at its fourth with the default 3. The count
// is `priorityOneCount` of the shared rules, the same function the server's project table uses.
// Belongs to the feature `weekly-review` ("Weekly review and limits"); not shown in the Inbox.
import { overPriorityOneLimit, priorityOneCount, type Task } from '@valmu/schema';
import { useTree } from '../containers/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { useActiveWorkspace } from '../workspace/active.ts';
import { useAttentionSettings } from './data.ts';

export function PriorityLimitWarning({ containerId, tasks }: { containerId: string; tasks: readonly Task[] }) {
  const { t } = useI18n();
  const on = useActiveWorkspace().settings.features.includes('weekly-review');
  const { settings } = useAttentionSettings();
  const { tree } = useTree();
  if (!on || !settings || !tree || tree.inbox.id === containerId) return null;
  const count = priorityOneCount(
    tasks.filter((task) => task.deletedAt === null),
    containerId,
  );
  if (!overPriorityOneLimit(count, settings)) return null;
  return (
    <p role="status" data-testid="priority-limit-warning" className="rounded-md border border-warn bg-warn-bg px-3 py-2 text-[13px] text-warn">
      <span aria-hidden="true" className="mr-1.5 font-bold">
        !
      </span>
      {t('attention.limitWarning', { count, limit: settings.priorityOneLimit })}
    </p>
  );
}
