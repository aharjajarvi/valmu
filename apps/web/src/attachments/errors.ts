// The message of a refused attachment request (task T-016): the API's error code in the UI language,
// else the given fallback (a network failure, an answer without a code).
import type { MessageKey } from '@valmu/i18n';
import { ApiFailure } from '../containers/data.ts';
import { ERROR_MESSAGES } from '../workspace/errors.ts';

export function failureKey(err: unknown, fallback: MessageKey): MessageKey {
  return err instanceof ApiFailure && err.code !== 'unknown' ? ERROR_MESSAGES[err.code] : fallback;
}
