// JSON calls against an isolated instance, for the API tests of task T-007.
import type { IsolatedInstance } from '@valmu/testkit';

export interface JsonResponse<T = unknown> {
  status: number;
  body: T;
}

/** One API call with the instance's token; `body` is sent as JSON, or as raw text when it is a string. */
export async function call<T = Record<string, unknown>>(
  instance: Pick<IsolatedInstance, 'api'>,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<JsonResponse<T>> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    init.headers = { 'content-type': 'application/json' };
  }
  const res = await instance.api(urlPath, init);
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON; the text is returned.
  }
  return { status: res.status, body: parsed as T };
}
