// Settings → Overview and attention (task T-021; spec § 3.1 "Priority-1 limit, attention thresholds",
// § 6 Settings "priority-1 limit, attention thresholds", § 7). The core thresholds are always shown;
// the priority-1 limit and the staleness days only while the feature `weekly-review` is on. A save
// sends the version the form started from; a change made elsewhere is refused and the form takes the
// current values. T-047 (`D-076`): each threshold is a setting row; the one Save below the rows is
// enabled while a value differs from the stored one and every value is a whole number in its range.
import { type MessageKey, msg } from '@valmu/i18n';
import { ATTENTION_SETTING_RANGES, type AttentionSettings } from '@valmu/schema';
import { type FormEvent, useId, useState } from 'react';
import { ApiFailure } from '../containers/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { SaveRow, SettingRow, SettingRows, SettingsPage } from '../settings/parts.tsx';
import { useActiveWorkspace } from '../workspace/active.ts';
import { useAttentionSettings } from './data.ts';

type Key = keyof AttentionSettings;

const FIELDS: readonly { key: Key; label: MessageKey; weeklyReview?: boolean }[] = [
  { key: 'waitingNudgeDays', label: msg('overview.settings.waitingNudgeDays') },
  { key: 'dueSoonDays', label: msg('overview.settings.dueSoonDays') },
  { key: 'attentionListSize', label: msg('overview.settings.attentionListSize') },
  { key: 'priorityOneLimit', label: msg('overview.settings.priorityOneLimit'), weeklyReview: true },
  { key: 'staleDays', label: msg('overview.settings.staleDays'), weeklyReview: true },
];

const inputClass =
  'min-h-[30px] w-24 rounded-md border border-line bg-surface px-2 text-[13px] text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

type Message = { key: MessageKey; error: boolean } | null;

function Form({ settings, message, setMessage }: { settings: AttentionSettings & { version: number }; message: Message; setMessage(m: Message): void }) {
  const { t } = useI18n();
  const { save, refetch } = useAttentionSettings();
  const features = useActiveWorkspace().settings.features;
  const baseId = useId();
  const fields = FIELDS.filter((f) => !f.weeklyReview || features.includes('weekly-review'));
  const [values, setValues] = useState<Record<Key, string>>(() => {
    const out = {} as Record<Key, string>;
    for (const f of FIELDS) out[f.key] = String(settings[f.key]);
    return out;
  });

  const inRange = (f: (typeof FIELDS)[number]): boolean => {
    const n = values[f.key].trim() === '' ? Number.NaN : Number(values[f.key]);
    const { min, max } = ATTENTION_SETTING_RANGES[f.key];
    return Number.isInteger(n) && n >= min && n <= max;
  };
  const valid = fields.every(inRange);
  const body: Partial<Record<Key, number>> = {};
  for (const f of fields) if (inRange(f) && Number(values[f.key]) !== settings[f.key]) body[f.key] = Number(values[f.key]);
  const changed = Object.keys(body).length > 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (!valid) {
      setMessage({ key: msg('overview.settings.invalid'), error: true });
      return;
    }
    if (!changed) return;
    try {
      await save({ expectedVersion: settings.version, ...body });
      setMessage({ key: msg('overview.settings.saved'), error: false });
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'version-conflict') {
        await refetch();
        setMessage({ key: msg('overview.settings.conflict'), error: true });
      } else setMessage({ key: msg('overview.settings.error'), error: true });
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} data-testid="attention-settings-form" className="flex flex-col gap-3 text-[13px]">
      <SettingRows>
      {fields.map((f) => {
        const { min, max } = ATTENTION_SETTING_RANGES[f.key];
        return (
          <SettingRow key={f.key} label={t(f.label)} help={t('settings.attention.help', { min, max })} htmlFor={`${baseId}-${f.key}`}>
            <input
              id={`${baseId}-${f.key}`}
              data-testid={`attention-setting-${f.key}`}
              type="number"
              inputMode="numeric"
              min={min}
              max={max}
              step={1}
              className={inputClass}
              value={values[f.key]}
              aria-invalid={!inRange(f)}
              onChange={(e) => {
                setValues({ ...values, [f.key]: e.target.value });
                setMessage(null);
              }}
            />
          </SettingRow>
        );
      })}
      </SettingRows>
      <SaveRow testId="attention-settings-save" enabled={valid && changed}>
        {message ? (
          <span role={message.error ? 'alert' : 'status'} data-testid="attention-settings-message" className={message.error ? 'text-xs text-danger' : 'text-xs text-ok'}>
            {t(message.key)}
          </span>
        ) : null}
      </SaveRow>
      {!valid ? <p className="text-xs text-danger">{t('overview.settings.invalid')}</p> : null}
    </form>
  );
}

export function AttentionSettingsSection() {
  const { t } = useI18n();
  const { settings, isError } = useAttentionSettings();
  // A new form after each save or conflict (a new version) starts from the stored values.
  const [message, setMessage] = useState<Message>(null);
  return (
    <SettingsPage id="attention" testId="settings-attention" intro={t('overview.settings.intro')}>
      {isError ? <p className="text-sm text-danger">{t('overview.settings.error')}</p> : null}
      {settings ? <Form key={settings.version} settings={settings} message={message} setMessage={setMessage} /> : null}
    </SettingsPage>
  );
}
