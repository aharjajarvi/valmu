// The text of the rules engine's results (task T-021): a reason of Next 5, a reason of an attention
// level, and the mark of a level. Spec UC30: "Each signal is shown as text, never as colour only":
// the mark is a shape with the level as its accessible name, and the reasons are always text.
import { type MessageKey, msg } from '@valmu/i18n';
import type { AttentionLevel, AttentionReason, ContainerSignalRow, NextReason } from '@valmu/schema';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useDateLabel } from '../tasks/fields.tsx';

export const LEVEL_LABELS: Readonly<Record<Exclude<AttentionLevel, 'quiet'>, MessageKey>> = {
  red: msg('attention.level.red'),
  amber: msg('attention.level.amber'),
};

/** The text of a reason of an attention level. */
export function useAttentionReasonText(): (reason: AttentionReason) => string {
  const { t } = useI18n();
  const dateLabel = useDateLabel();
  return (r) => {
    switch (r.kind) {
      case 'overdue':
        return t('attention.reason.overdue', { count: r.count });
      case 'due-today':
        return t('attention.reason.dueToday', { count: r.count });
      case 'waiting-nudge':
        return t('attention.reason.waitingNudge', { count: r.count, days: r.days });
      case 'review-passed':
        return t('attention.reason.reviewPassed', { date: dateLabel(r.date) });
      case 'no-next-step':
        return t('attention.reason.noNextStep');
    }
  };
}

/** Every reason of a row, and the priority-1 limit when it is over (not a level, spec § 7 "Limits"), joined. */
export function useSignalText(): (row: ContainerSignalRow, limit: number) => string[] {
  const { t } = useI18n();
  const reason = useAttentionReasonText();
  return (row, limit) => [...row.reasons.map(reason), ...(row.overLimit ? [t('attention.limit', { count: row.priorityOne, limit })] : [])];
}

/** The text of a reason of Next 5. */
export function useNextReasonText(): (reason: NextReason) => string {
  const { t } = useI18n();
  return (r) => {
    switch (r.kind) {
      case 'overdue':
        return r.days === 1 ? t('overview.reason.overdueOne') : t('overview.reason.overdue', { days: r.days });
      case 'due-soon':
        return r.days === 0 ? t('overview.reason.dueToday') : r.days === 1 ? t('overview.reason.dueTomorrow') : t('overview.reason.dueSoon', { days: r.days });
      case 'priority-1':
        return t('overview.reason.priority1');
      case 'now-unblocked':
        return t('tasks.dependencies.badge.unblocked');
      case 'waiting-nudge':
        return t('overview.reason.waitingNudge', { days: r.days });
      case 'oldest-priority-2':
        return t('overview.reason.oldestP2', { days: r.days });
    }
  };
}

/**
 * The mark of a level: "!!" for red, "!" for amber, nothing for quiet, so the number of signs tells
 * the level without colour. The level is its accessible name and its tooltip.
 */
export function AttentionMark({ level, className }: { level: AttentionLevel; className?: string }) {
  const { t } = useI18n();
  if (level === 'quiet') return null;
  const label = t(LEVEL_LABELS[level]);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-testid="attention-mark"
      data-level={level}
      className={cn(
        'inline-flex h-4 min-w-4 flex-none items-center justify-center rounded-sm px-0.5 font-mono text-[11px] font-bold leading-none',
        level === 'red' ? 'border border-danger bg-danger-bg text-danger' : 'border border-warn bg-warn-bg text-warn',
        className,
      )}
    >
      <span aria-hidden="true">{level === 'red' ? '!!' : '!'}</span>
    </span>
  );
}
