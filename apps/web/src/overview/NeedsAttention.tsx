// The sidebar's "Needs attention" list (task T-021; spec UC30 "a 'Needs attention' list at the top
// of the sidebar: the most urgent projects (default six) with the main reason under each name").
// The order and the reasons are the server's (`GET attention`, the rules of spec § 7).
import { Link } from '@tanstack/react-router';
import { useI18n } from '../i18n/context.tsx';
import { itemPath } from '../containers/labels.tsx';
import { AttentionMark, useAttentionReasonText } from './AttentionMark.tsx';
import { useAttention } from './data.ts';

const headingClass = 'flex items-center px-2.5 text-xs font-semibold uppercase tracking-wide text-muted';
const rowClass =
  'flex min-h-[34px] w-full items-start gap-1.5 rounded-[5px] px-2 py-1 text-left text-[13px] text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

export function NeedsAttention() {
  const { t } = useI18n();
  const { data } = useAttention();
  const reasonText = useAttentionReasonText();
  if (!data) return null;
  const shown = data.flagged.slice(0, data.listSize);
  return (
    <section aria-labelledby="needs-attention-heading" data-testid="needs-attention-section" className="flex flex-col gap-px">
      <h2 id="needs-attention-heading" className={headingClass}>
        <span className="flex-1">{t('attention.title')}</span>
        <span className="font-mono" data-testid="needs-attention-count">
          {data.flagged.length}
        </span>
      </h2>
      {shown.length === 0 ? (
        <p data-testid="needs-attention-none" className="px-2.5 text-xs text-muted">
          {t('attention.none')}
        </p>
      ) : (
        <ul className="flex flex-col gap-px">
          {shown.map((row) => {
            const main = row.reasons[0];
            return (
              <li key={row.containerId}>
                <Link to={itemPath({ id: row.containerId, kind: row.kind })} data-testid="needs-attention-item" data-level={row.level} className={rowClass}>
                  <AttentionMark level={row.level} className="mt-0.5" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{row.name}</span>
                    {main ? (
                      <span data-testid="needs-attention-reason" className={row.level === 'red' ? 'truncate text-xs text-danger' : 'truncate text-xs text-warn'}>
                        {reasonText(main)}
                      </span>
                    ) : null}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {data.flagged.length > shown.length ? (
        <Link to="/" data-testid="needs-attention-more" className={`${rowClass} text-muted`}>
          {t('attention.showAll', { count: data.flagged.length })}
        </Link>
      ) : null}
    </section>
  );
}
