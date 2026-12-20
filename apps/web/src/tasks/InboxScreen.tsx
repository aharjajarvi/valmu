// The Inbox screen (task T-011; spec § 5: one Inbox container per workspace, § 6 `g i`): the task
// list of the workspace's Inbox.
import { useTree } from '../containers/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { TaskList } from './TaskList.tsx';

export function InboxScreen() {
  const { t } = useI18n();
  const { tree } = useTree();
  return (
    <div data-testid="inbox-screen" className="flex flex-col gap-3">
      <h1 className="text-xl font-bold">{t('nav.inbox')}</h1>
      {tree ? <TaskList containerId={tree.inbox.id} empty="inbox" /> : <p className="text-sm text-muted">{t('project.loading')}</p>}
    </div>
  );
}
