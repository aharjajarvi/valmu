// The two questions of the task screens (task T-011): completing a parent that has open subtasks
// (spec UC25: "complete all, or leave them open"), and an edit based on an outdated task (spec
// § 3.3, § 12.5 "A stale edit is rejected and nothing is lost": the current content and the unsaved
// text side by side).
import type { OpenSubtaskChoice } from '@valmu/schema';
import { useId } from 'react';
import { Button } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { useI18n } from '../i18n/context.tsx';
import type { TaskText } from './logic.ts';

export function CompletePrompt({ open, count, onChoose }: { open: boolean; count: number; onChoose(choice: OpenSubtaskChoice | null): void }) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <Dialog open={open} onClose={() => onChoose(null)} labelledBy={titleId} testId="task-complete-prompt" className="w-[min(440px,calc(100vw-32px))]">
      <div className="flex flex-col gap-3 p-4">
        <h2 id={titleId} className="text-base font-semibold">
          {t('task.complete.title')}
        </h2>
        <p className="text-sm text-muted">{t('task.complete.body', { count })}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" data-testid="task-complete-all" onClick={() => onChoose('complete')}>
            {t('task.complete.all')}
          </Button>
          <Button size="sm" data-testid="task-complete-keep" onClick={() => onChoose('keep')}>
            {t('task.complete.keep')}
          </Button>
          <Button variant="ghost" size="sm" data-testid="task-complete-cancel" onClick={() => onChoose(null)}>
            {t('task.cancel')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function TextColumn({ heading, text, testId }: { heading: string; text: TaskText; testId: string }) {
  const { t } = useI18n();
  return (
    <section data-testid={testId} className="flex min-w-0 flex-1 flex-col gap-1.5 rounded-md border border-line bg-surface-2 p-2.5">
      <h3 className="text-xs font-semibold text-muted">{heading}</h3>
      <p data-testid={`${testId}-title`} className="break-words text-sm font-semibold">
        {text.title}
      </p>
      <pre data-testid={`${testId}-body`} className="whitespace-pre-wrap break-words font-sans text-[13px]">
        {text.bodyMd === '' ? t('task.conflict.noText') : text.bodyMd}
      </pre>
    </section>
  );
}

/** The task changed elsewhere while this tab had unsaved text. Nothing is saved until the user chooses. */
export function ConflictDialog({
  current,
  mine,
  onKeepMine,
  onUseCurrent,
}: {
  current: TaskText | null;
  mine: TaskText;
  onKeepMine(): void;
  onUseCurrent(): void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <Dialog open={current !== null} onClose={onUseCurrent} labelledBy={titleId} testId="task-conflict">
      {current ? (
        <div className="flex flex-col gap-3 p-4">
          <h2 id={titleId} className="text-base font-semibold">
            {t('task.conflict.title')}
          </h2>
          <p className="text-sm text-muted">{t('task.conflict.body')}</p>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <TextColumn heading={t('task.conflict.current')} text={current} testId="task-conflict-current" />
            <TextColumn heading={t('task.conflict.mine')} text={mine} testId="task-conflict-mine" />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" size="sm" data-testid="task-conflict-keep-mine" onClick={onKeepMine}>
              {t('task.conflict.keepMine')}
            </Button>
            <Button size="sm" data-testid="task-conflict-use-current" onClick={onUseCurrent}>
              {t('task.conflict.useCurrent')}
            </Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
