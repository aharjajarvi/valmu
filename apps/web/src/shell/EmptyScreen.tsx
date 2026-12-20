import { Link } from '@tanstack/react-router';
import type { MessageKey } from '@valmu/i18n';
import { useI18n } from '../i18n/context.tsx';
import { settingsPath } from '../settings/sections.ts';

const linkClass = 'text-[13px] text-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

/** The address of a screen that is not built in this version (T-043 C5, `D-074`): its heading and a sentence that says so. */
export function NotInVersion({ label }: { label: MessageKey }) {
  const { t } = useI18n();
  return (
    <>
      <h1 className="text-xl font-bold">{t(label)}</h1>
      <p data-testid="not-in-version" className="text-muted">
        {t('shell.notInVersion')}
      </p>
    </>
  );
}

/** A screen of an optional feature that is off in the active workspace (spec § 3.1), with a link to Settings → Features, where it is switched on (T-047). */
export function FeatureOff({ label }: { label: MessageKey }) {
  const { t } = useI18n();
  return (
    <>
      <h1 className="text-xl font-bold">{t(label)}</h1>
      <p data-testid="feature-off" className="text-muted">
        {t('workspace.featureOff')}
      </p>
      <Link to={settingsPath('features')} data-testid="feature-off-settings" className={linkClass}>
        {t('shell.featureOff.settings')}
      </Link>
    </>
  );
}

export function NotFound() {
  const { t } = useI18n();
  return <h1 className="text-xl font-bold">{t('notFound.title')}</h1>;
}
