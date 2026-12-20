// The one place where a refused request becomes an HTTP answer (task T-007). Route code throws
// `ApiError`, or lets a `WriteError` of the write path (T-006) or an invalid body pass through;
// `apiErrorResponse` maps each to its status and the body `{ error, message, ... }` of
// `ApiErrorBody` (packages/schema/src/workspace-api.ts).
import { API_ERRORS, type ApiErrorBody, type ApiErrorCode } from '@valmu/schema';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { WriteError, type WriteErrorCode } from '../entities/write-path.ts';

export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly extra: Omit<Partial<ApiErrorBody>, 'error' | 'message'> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** `WriteError` code → API error code. Its status is in `API_ERRORS` (`version-conflict` → 409). */
export const WRITE_ERROR_CODES: Readonly<Record<WriteErrorCode, ApiErrorCode>> = {
  'not-found': 'not-found',
  'version-conflict': 'version-conflict',
  deleted: 'deleted',
  'not-deleted': 'not-deleted',
  'invalid-input': 'invalid-input',
  // A programming error: two writes nested in one request.
  'nested-transaction': 'internal',
};

function body(code: ApiErrorCode, message: string, extra: object = {}): ApiErrorBody {
  return { error: code, message, ...extra } as ApiErrorBody;
}

/**
 * The HTTP answer for a refused request, or undefined when `err` is not a refusal (then it is an
 * unexpected error, logged and answered 500 by the caller).
 */
export function apiErrorResponse(err: unknown, c: Context): Response | undefined {
  if (err instanceof ApiError) {
    return c.json(body(err.code, err.message, err.extra), API_ERRORS[err.code] as ContentfulStatusCode);
  }
  if (err instanceof WriteError) {
    const code = WRITE_ERROR_CODES[err.code];
    if (code === 'internal') return undefined;
    return c.json(body(code, err.message, err.current ? { current: err.current } : {}), API_ERRORS[code] as ContentfulStatusCode);
  }
  return undefined;
}

/** The part of a Zod schema of `@valmu/schema` that `parseBody` uses. */
export interface BodySchema<T> {
  safeParse(value: unknown):
    | { success: true; data: T }
    | { success: false; error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] } };
}

/**
 * Reads the JSON body and checks it with `schema` (a Zod schema of `@valmu/schema`). Malformed
 * JSON and a body that does not match are refused with `invalid-input` and the Zod issues. The
 * body text is never logged.
 */
export async function parseBody<T>(c: Context, schema: BodySchema<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError('invalid-input', 'the request body is not valid JSON');
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new ApiError('invalid-input', 'the request body does not match the schema', {
      issues: result.error.issues.map((i) => ({
        path: i.path.filter((p): p is string | number => typeof p !== 'symbol'),
        message: i.message,
      })),
    });
  }
  return result.data;
}
