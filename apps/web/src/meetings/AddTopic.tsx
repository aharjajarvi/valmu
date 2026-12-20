// "Add to next meeting" (task T-017; spec UC5 "topics are queued between meetings (from anywhere:
// 'add to next Timo meeting')"): a dialog with the series, the topic's text and its project. Opened
// from a project or area page, from a task in the editor, and the palette adds a typed text directly.
// Every entry point is hidden while the feature `meetings` is off.
import { useId, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { fieldClass } from '../tasks/fields.tsx';
import { useMeetingsEnabled, useMeetingWrites, useSeriesList } from './data.ts';
import { errorMessage, ProjectSelect, useLinkableItems } from './parts.tsx';

export interface TopicDraft {
  text: string;
  containerId: string | null;
}

/** The button and its dialog. `draft` fills the dialog when it opens (a project page: its project; a task: its title and project). */
export function AddTopicButton({ draft, testId = 'add-topic', className }: { draft: () => TopicDraft; testId?: string; className?: string }) {
  const { t } = useI18n();
  const enabled = useMeetingsEnabled();
  const [open, setOpen] = useState<TopicDraft | null>(null);
  if (!enabled) return null;
  return (
    <>
      <Button size="sm" data-testid={testId} aria-haspopup="dialog" className={className} onClick={() => setOpen(draft())}>
        {t('agenda.add.button')}
      </Button>
      <AddTopicDialog draft={open} onClose={() => setOpen(null)} />
    </>
  );
}

export function AddTopicDialog({ draft, onClose }: { draft: TopicDraft | null; onClose(): void }) {
  const titleId = useId();
  return (
    <Dialog open={draft !== null} onClose={onClose} labelledBy={titleId} testId="add-topic-dialog" className="w-[min(520px,calc(100vw-32px))]">
      {draft ? <AddTopicForm titleId={titleId} draft={draft} onClose={onClose} /> : null}
    </Dialog>
  );
}

function AddTopicForm({ titleId, draft, onClose }: { titleId: string; draft: TopicDraft; onClose(): void }) {
  const { t } = useI18n();
  const ids = { series: useId(), text: useId(), project: useId() };
  const { series } = useSeriesList();
  const writes = useMeetingWrites();
  const [seriesId, setSeriesId] = useState<string>('');
  const [text, setText] = useState(draft.text);
  const items = useLinkableItems();
  const [picked, setContainerId] = useState<string | null>(draft.containerId);
  // A task in the Inbox has no project to name: the topic is about none.
  const containerId = picked !== null && items.some((i) => i.id === picked) ? picked : null;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = seriesId || series?.[0]?.id || '';

  const submit = async () => {
    if (busy || !chosen || text.trim() === '') return;
    setBusy(true);
    setError(null);
    try {
      await writes.createTopic({ seriesId: chosen, text: text.trim(), containerId });
      onClose();
    } catch (err) {
      setError(t(errorMessage(err)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 id={titleId} className="font-bold">
        {t('agenda.add.title')}
      </h2>
      {series && series.length === 0 ? <p className="text-[13px] text-muted">{t('series.none')}</p> : null}
      <label htmlFor={ids.series} className="text-xs text-muted">
        {t('agenda.add.series')}
      </label>
      <select id={ids.series} data-testid="add-topic-series" className={fieldClass} value={chosen} onChange={(e) => setSeriesId(e.target.value)}>
        {(series ?? []).map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
      <label htmlFor={ids.text} className="text-xs text-muted">
        {t('agenda.add.text')}
      </label>
      <input
        id={ids.text}
        data-testid="add-topic-text"
        className={cn(fieldClass, 'w-full')}
        maxLength={500}
        // biome-ignore lint/a11y/noAutofocus: the dialog opens for typing the topic
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <label htmlFor={ids.project} className="text-xs text-muted">
        {t('agenda.add.project')}
      </label>
      <ProjectSelect id={ids.project} value={containerId} onChange={setContainerId} label={t('agenda.add.project')} testId="add-topic-project" />
      {error ? (
        <p role="alert" data-testid="add-topic-error" className="text-[13px] text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" data-testid="add-topic-save" disabled={busy || !chosen || text.trim() === ''}>
          {t('agenda.add.save')}
        </Button>
        <Button data-testid="add-topic-cancel" onClick={onClose}>
          {t('meeting.cancel')}
        </Button>
      </div>
    </form>
  );
}
