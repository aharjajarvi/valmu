// The note changed elsewhere while this tab had unsaved text (task T-015; spec § 3.3 "A stale edit
// is rejected and nothing is lost"): both texts side by side; nothing is saved until the user chooses.
import { useId } from 'react';
import { Button } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { useI18n } from '../i18n/context.tsx';

function TextColumn({ heading, text, testId }: { heading: string; text: string; testId: string }) {
  const { t } = useI18n();
  return (
    <section data-testid={testId} className="flex min-w-0 flex-1 flex-col gap-1.5 rounded-md border border-line bg-surface-2 p-2.5">
      <h3 className="text-xs font-semibold text-muted">{heading}</h3>
      <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[12.5px]">{text === '' ? t('note.conflict.noText') : text}</pre>
    </section>
  );
}

export function NoteConflict({ conflict, onKeepMine, onUseCurrent }: { conflict: { current: string; mine: string } | null; onKeepMine(): void; onUseCurrent(): void }) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <Dialog open={conflict !== null} onClose={onUseCurrent} labelledBy={titleId} testId="note-conflict">
      {conflict ? (
        <div className="flex flex-col gap-3 p-4">
          <h2 id={titleId} className="text-base font-semibold">
            {t('note.conflict.title')}
          </h2>
          <p className="text-sm text-muted">{t('note.conflict.body')}</p>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <TextColumn heading={t('note.conflict.current')} text={conflict.current} testId="note-conflict-current" />
            <TextColumn heading={t('note.conflict.mine')} text={conflict.mine} testId="note-conflict-mine" />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" size="sm" data-testid="note-conflict-keep-mine" onClick={onKeepMine}>
              {t('note.conflict.keepMine')}
            </Button>
            <Button size="sm" data-testid="note-conflict-use-current" onClick={onUseCurrent}>
              {t('note.conflict.useCurrent')}
            </Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
