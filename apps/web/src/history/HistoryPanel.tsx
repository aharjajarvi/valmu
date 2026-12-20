// The History panel (task T-027 O2–O5; spec UC23, § 6 "History (panel on every item)"): the
// versions of an item, newest first, with date, user and a one-line summary in the viewer's
// language. Selecting a version shows what it changed against the previous version: texts as a
// diff, inline or side by side, at word level inside changed lines; fields as old → new. Any
// version but the newest can be restored as a new version. A page mounts it once:
// `<HistoryPanel entity="task" id={taskId} />`. It starts closed and loads nothing until opened.
import { type MessageKey, msg } from '@valmu/i18n';
import type { HistoryEntity, HistoryResponse, HistoryVersion } from '@valmu/schema';
import { useId, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useActiveWorkspace } from '../workspace/active.ts';
import { ERROR_MESSAGES } from '../workspace/errors.ts';
import { ApiFailure } from '../containers/data.ts';
import { useHistory, restoreVersion } from './data.ts';
import { type DiffLine, diffText } from './diff.ts';
import { fieldLabel, formatValue, shownColumns, summaryText, TEXT_COLUMNS, type ValueFormat } from './labels.ts';

type Mode = 'inline' | 'side';

const LINE_CLASS: Readonly<Record<DiffLine['kind'], string>> = {
  same: '',
  del: 'bg-diff-del-line',
  add: 'bg-diff-add-line',
};

/** The sign in front of a line, so a change does not rely on colour alone (spec § 11 accessibility). */
const LINE_SIGN: Readonly<Record<DiffLine['kind'], string>> = { same: ' ', del: '−', add: '+' };

function Line({ line }: { line: DiffLine | null }) {
  if (!line) return <div className="min-h-5" data-kind="empty" />;
  return (
    <div data-testid="history-diff-line" data-kind={line.kind} className={cn('flex min-h-5 gap-2 whitespace-pre-wrap break-words px-1.5', LINE_CLASS[line.kind])}>
      <span aria-hidden="true" className="select-none text-muted">
        {LINE_SIGN[line.kind]}
      </span>
      <span className="min-w-0 flex-1">
        {line.parts.map((p, i) =>
          p.change === 'del' ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: a diff is computed once per pair of texts and never reordered; two lines or parts may be equal
            <del key={i} className="bg-diff-del-word">
              {p.text}
            </del>
          ) : p.change === 'add' ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: a diff is computed once per pair of texts and never reordered; two lines or parts may be equal
            <ins key={i} className="bg-diff-add-word no-underline">
              {p.text}
            </ins>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: a diff is computed once per pair of texts and never reordered; two lines or parts may be equal
            <span key={i}>{p.text}</span>
          ),
        )}
      </span>
    </div>
  );
}

function TextDiff({ oldText, newText, mode }: { oldText: string | null; newText: string | null; mode: Mode }) {
  const diff = useMemo(() => diffText(oldText, newText), [oldText, newText]);
  return mode === 'inline' ? (
    <div data-testid="history-diff" data-mode="inline" className="overflow-hidden rounded border border-line font-mono text-[13px] text-fg">
      {diff.inline.map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a diff is computed once per pair of texts and never reordered; two lines or parts may be equal
        <Line key={i} line={line} />
      ))}
    </div>
  ) : (
    <div data-testid="history-diff" data-mode="side" className="grid grid-cols-2 overflow-hidden rounded border border-line font-mono text-[13px] text-fg">
      {diff.side.map((row, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a diff is computed once per pair of texts and never reordered; two lines or parts may be equal
        <div key={i} className="contents">
          <div className="border-r border-line">
            <Line line={row.left} />
          </div>
          <Line line={row.right} />
        </div>
      ))}
    </div>
  );
}

function VersionDetail({ history, version, mode, format }: { history: HistoryResponse; version: HistoryVersion; mode: Mode; format: ValueFormat }) {
  const { t } = useI18n();
  const columns = shownColumns(Object.keys(version.changes));
  if (columns.length === 0) {
    return (
      <p data-testid="history-no-fields" className="text-[13px] text-muted">
        {summaryText(t, version.summaryCode)}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2.5">
      {columns.map((column) => {
        const change = version.changes[column];
        if (!change) return null;
        const label = fieldLabel(t, column);
        if (TEXT_COLUMNS.has(column)) {
          return (
            <div key={column} data-testid="history-text" data-column={column} className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-muted">{label}</span>
              <TextDiff oldText={typeof change.old === 'string' ? change.old : null} newText={typeof change.new === 'string' ? change.new : null} mode={mode} />
            </div>
          );
        }
        return (
          <p key={column} data-testid="history-field" data-column={column} className="text-[13px]">
            <span className="font-semibold">{label}: </span>
            <del className="bg-diff-del-word">{formatValue(format, history.entity, column, change.old)}</del>
            <span aria-hidden="true"> → </span>
            <span className="sr-only">{t('history.to')}</span>
            <ins className="bg-diff-add-word no-underline">{formatValue(format, history.entity, column, change.new)}</ins>
          </p>
        );
      })}
    </div>
  );
}

function Body({ entity, id, readOnly }: { entity: HistoryEntity; id: string; readOnly: boolean }) {
  const { t, language, formatCalendarDate } = useI18n();
  const workspace = useActiveWorkspace();
  const { history, isError } = useHistory(entity, id);
  const [selected, setSelected] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>('inline');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ key: MessageKey; params?: Record<string, string | number>; error: boolean } | null>(null);
  const modeName = useId();

  const formatTime = useMemo(() => {
    const f = new Intl.DateTimeFormat(language === 'fi' ? 'fi-FI' : 'en-GB', {
      day: 'numeric',
      month: language === 'fi' ? 'numeric' : 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: workspace.settings.timeZone,
    });
    return (iso: string) => f.format(new Date(iso));
  }, [language, workspace.settings.timeZone]);

  if (isError) return <p className="text-[13px] text-danger">{t('history.error.load')}</p>;
  if (!history) return <p className="text-[13px] text-muted">{t('history.loading')}</p>;
  const newest = history.versions[0]?.versionNo ?? 0;
  const current = history.versions.find((v) => v.versionNo === (selected ?? newest)) ?? history.versions[0];
  const format: ValueFormat = { t, formatCalendarDate, formatTime, names: history.names };

  const restore = async (versionNo: number) => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await restoreVersion(workspace.id, entity, id, versionNo, history.version);
      setSelected(null);
      if (result.versionNo === null) setMessage({ key: msg('history.restore.same'), error: false });
      else if (result.skipped.length > 0) {
        setMessage({ key: msg('history.restore.skipped'), params: { n: versionNo, fields: result.skipped.map((c) => fieldLabel(t, c).toLocaleLowerCase()).join(', ') }, error: false });
      } else setMessage({ key: msg('history.restore.done'), params: { n: versionNo }, error: false });
    } catch (err) {
      setMessage({ key: err instanceof ApiFailure && err.code !== 'unknown' ? ERROR_MESSAGES[err.code] : msg('history.error.restore'), error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <ol data-testid="history-versions" aria-label={t('history.versions')} className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
        {history.versions.map((v) => {
          const active = v.versionNo === current?.versionNo;
          return (
            <li key={v.versionNo}>
              <button
                type="button"
                data-testid="history-version"
                data-version-no={v.versionNo}
                aria-pressed={active}
                onClick={() => setSelected(v.versionNo)}
                className={cn('flex w-full flex-col items-start rounded px-2 py-1 text-left text-[13px] hover:bg-surface-2', active && 'bg-surface-2')}
              >
                <span className="text-xs text-muted">
                  {t('history.versionLine', { n: v.versionNo, date: formatTime(v.at), user: v.userName ?? t('history.unknownUser') })}
                </span>
                <span data-testid="history-summary" className={cn(active && 'font-semibold')}>
                  {summaryText(t, v.summaryCode)}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {current ? (
        <section data-testid="history-detail" data-version-no={current.versionNo} aria-label={t('history.detail', { n: current.versionNo })} className="flex flex-col gap-2.5 border-t border-line pt-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <fieldset className="flex items-center gap-2 text-[13px]">
              <legend className="sr-only">{t('history.mode')}</legend>
              {(['inline', 'side'] as const).map((m) => (
                <label key={m} className="flex items-center gap-1">
                  <input type="radio" name={modeName} data-testid={`history-mode-${m}`} checked={mode === m} onChange={() => setMode(m)} />
                  {t(m === 'inline' ? msg('history.mode.inline') : msg('history.mode.side'))}
                </label>
              ))}
            </fieldset>
            {readOnly || history.deleted || current.versionNo === newest ? null : (
              <Button size="sm" data-testid="history-restore" disabled={busy} onClick={() => void restore(current.versionNo)}>
                {t('history.restore', { n: current.versionNo })}
              </Button>
            )}
          </div>
          <VersionDetail history={history} version={current} mode={mode} format={format} />
        </section>
      ) : null}
      {message ? (
        <p role={message.error ? 'alert' : 'status'} data-testid="history-message" className={cn('text-[13px]', message.error ? 'text-danger' : 'text-muted')}>
          {t(message.key, message.params)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * T-020: `title` names a panel other than the item's own (the history of the type an item was before
 * a note ↔ meeting switch), and `readOnly` leaves out the restore of such a history.
 */
export function HistoryPanel({
  entity,
  id,
  title,
  readOnly = false,
  testId = 'history-panel',
}: { entity: HistoryEntity; id: string; title?: string; readOnly?: boolean; testId?: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <section data-testid={testId} data-entity={entity} data-item-id={id} className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-3.5 py-2.5">
      <button
        type="button"
        data-testid="history-toggle"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 self-start text-sm font-semibold"
      >
        {open ? <ChevronDown aria-hidden="true" size={14} /> : <ChevronRight aria-hidden="true" size={14} />}
        {title ?? t('history.title')}
      </button>
      {open ? (
        <div id={bodyId}>
          <Body entity={entity} id={id} readOnly={readOnly} />
        </div>
      ) : null}
    </section>
  );
}
