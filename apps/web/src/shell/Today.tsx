// Today's date and ISO week of the server's clock (`GET /api/health`), on the heading line of the
// Overview (spec § 6 "Overview"; T-043 moved it there from the sidebar).
import { useQuery } from '@tanstack/react-query';
import { isoWeek } from '@valmu/i18n';
import { HealthResponse } from '@valmu/schema';
import { apiFetch } from '../api.ts';
import { useI18n } from '../i18n/context.tsx';
import { useLiveRefresh } from '../live-refresh.ts';

async function fetchHealth(): Promise<HealthResponse> {
  const res = await apiFetch('/api/health');
  return HealthResponse.parse(await res.json());
}

export function Today() {
  const { t, formatDate } = useI18n();
  const health = useQuery({ queryKey: ['health'], queryFn: fetchHealth });
  // Health belongs to no entity: no entity list, so it refetches only after a reconnect.
  useLiveRefresh([], () => void health.refetch());
  const now = health.data ? new Date(health.data.now) : undefined;
  return (
    <span data-testid="today" className="text-[13px] text-muted">
      {now ? t('shell.today', { date: formatDate(now), week: isoWeek(now) }) : '…'}
    </span>
  );
}
