// The chips of a capture (spec UC1: "The parsed result shows as chips before Enter, so there are no
// surprises"; § 6 "Capture line"): where the task lands, then one chip per token. An ambiguous
// token lists its candidates as buttons; nothing is saved until one is chosen (spec UC32).
import type { CaptureChip, CaptureData, CaptureTarget, ResolvedCapture } from '@valmu/schema';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useDateLabel } from '../tasks/fields.tsx';
import { targetName } from './model.ts';

const chipClass = 'inline-flex min-h-6 max-w-full items-center gap-1 rounded-full border px-2 text-xs';
const STATE_CLASSES: Readonly<Record<CaptureChip['state'], string>> = {
  set: 'border-line bg-surface-2 text-fg',
  unknown: 'border-warn bg-warn-bg text-warn',
  ambiguous: 'border-danger bg-danger-bg text-danger',
  duplicate: 'border-danger bg-danger-bg text-danger',
};

export type ChooseHandler = (chip: CaptureChip, target: CaptureTarget) => void;

function ChipText({ chip, data }: { chip: CaptureChip; data: CaptureData }) {
  const { t } = useI18n();
  const dateLabel = useDateLabel();
  const raw = chip.token.raw;
  const name = chip.target ? targetName(data, chip.target) : '';
  switch (chip.state) {
    case 'duplicate':
      return <>{t('capture.chip.duplicate', { text: raw })}</>;
    case 'ambiguous':
      return <>{t('capture.chip.ambiguous', { text: raw })}</>;
    case 'unknown':
      if (chip.token.kind === 'project') return <>{t('capture.chip.projectUnknown', { text: raw })}</>;
      // T-012 O7: nothing is created without the click on "create site" (spec UC32).
      if (chip.token.kind === 'site') return <>{t('capture.site.unknown', { text: raw })}</>;
      // T-019: an unknown `%x` adds no tag; "create tag x" is offered (spec UC24).
      if (chip.token.kind === 'tag') return <>{t('tag.capture.unknown', { text: raw })}</>;
      return <>{t('capture.chip.personUnknown', { text: raw })}</>;
    case 'set':
      switch (chip.token.kind) {
        case 'project':
          return <>{t('capture.chip.project', { name })}</>;
        case 'priority':
          return <>{t('task.priority.short', { n: chip.token.priority ?? 0 })}</>;
        case 'date':
          return <>{t('capture.chip.due', { date: dateLabel(chip.token.date ?? '') })}</>;
        case 'owner':
          return <>{t('capture.chip.owner', { name })}</>;
        case 'waiting':
          return <>{t('capture.chip.waiting', { name })}</>;
        case 'site':
          return <>{t('capture.site.chip', { name })}</>;
        case 'tag':
          return <>{t('tag.capture.chip', { name })}</>;
        default:
          return <>{raw}</>;
      }
  }
}

export function CaptureChips({
  resolved,
  data,
  workspaceName,
  onChoose,
  onCreateSite,
  onCreateTag,
  testId = 'capture-chips',
}: {
  resolved: ResolvedCapture;
  data: CaptureData;
  /** Set when the capture goes to another workspace (its capture prefix). */
  workspaceName: string | null;
  onChoose: ChooseHandler;
  /** T-012 O7: the click on "create site xyz" of an unknown `+xyz` (spec UC32). */
  onCreateSite?: ((name: string) => void) | undefined;
  /** T-019: the click on "create tag xyz" of an unknown `%xyz` (spec UC24). */
  onCreateTag?: ((name: string) => void) | undefined;
  testId?: string;
}) {
  const { t } = useI18n();
  const containerName = resolved.fields.containerId === data.inboxId ? t('nav.inbox') : targetName(data, { kind: 'project', id: resolved.fields.containerId });
  // T-013: the default site of the project, when no `+` token names one; it is what the task gets.
  // T-037 O6: or the site of the open site page, which comes first.
  const defaultSite = resolved.fields.siteId !== null && !resolved.chips.some((c) => c.token.kind === 'site') ? targetName(data, { kind: 'site', id: resolved.fields.siteId }) : null;
  return (
    <ul data-testid={testId} aria-label={t('capture.chips.label')} className="m-0 flex min-w-0 list-none flex-wrap items-center gap-1.5 p-0">
      {workspaceName !== null ? (
        <li data-testid="capture-chip-workspace" className={cn(chipClass, 'border-accent bg-surface text-accent font-semibold')}>
          {t('capture.chip.workspace', { name: workspaceName })}
        </li>
      ) : null}
      <li data-testid="capture-chip-container" data-from={resolved.containerFrom} className={cn(chipClass, STATE_CLASSES.set)}>
        {t('capture.chip.container', { name: containerName })}
      </li>
      {defaultSite !== null ? (
        <li data-testid="capture-chip-site-default" data-from={resolved.siteFrom ?? ''} className={cn(chipClass, STATE_CLASSES.set)}>
          {resolved.siteFrom === 'page' ? t('capture.site.pageDefault', { name: defaultSite }) : t('capture.site.default', { name: defaultSite })}
        </li>
      ) : null}
      {resolved.chips.map((chip) => (
        <li
          key={`${chip.token.start}-${chip.token.raw}`}
          data-testid="capture-chip"
          data-kind={chip.token.kind}
          data-state={chip.state}
          className={cn(chipClass, STATE_CLASSES[chip.state])}
        >
          <span className="min-w-0 truncate">
            <ChipText chip={chip} data={data} />
          </span>
          {chip.state === 'ambiguous'
            ? (chip.candidates ?? []).map((c) => (
                <button
                  key={`${c.kind}-${c.id}`}
                  type="button"
                  data-testid="capture-choice"
                  onClick={() => onChoose(chip, c)}
                  className="rounded-full border border-danger bg-surface px-1.5 text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {targetName(data, c)}
                </button>
              ))
            : null}
          {chip.state === 'unknown' && chip.token.kind === 'site' && onCreateSite ? (
            <button
              type="button"
              data-testid="capture-create-site"
              onClick={() => onCreateSite(chip.token.value)}
              className="rounded-full border border-warn bg-surface px-1.5 text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              {t('capture.site.create', { name: chip.token.value })}
            </button>
          ) : null}
          {chip.state === 'unknown' && chip.token.kind === 'tag' && onCreateTag ? (
            <button
              type="button"
              data-testid="capture-create-tag"
              onClick={() => onCreateTag(chip.token.value)}
              className="rounded-full border border-warn bg-surface px-1.5 text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              {t('tag.capture.create', { name: chip.token.value })}
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** The reasons a capture cannot be saved, in the UI language. */
export function useProblemText(): (resolved: ResolvedCapture) => string | null {
  const { t } = useI18n();
  return (resolved) => {
    const [first] = resolved.problems;
    if (first === undefined) return null;
    if (first === 'title-empty') return t('capture.problem.titleEmpty');
    if (first === 'title-too-long') return t('capture.problem.titleTooLong');
    if (first === 'ambiguous') return t('capture.problem.ambiguous');
    return t('capture.problem.duplicate');
  };
}
