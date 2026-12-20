// Token-aware fetch for the client (spec § 3 "Local security"). The server puts the per-install
// token into the page as `<meta name="valmu-token">`; every API request sends it back in the
// `x-valmu-token` header. Use `apiFetch` instead of `fetch` for every `/api` request.
import { TOKEN_HEADER, TOKEN_META_NAME } from '@valmu/schema';

/** The token from the page, or undefined when the page has none (then API requests get 401). */
export function readToken(doc: Pick<Document, 'querySelector'> = document): string | undefined {
  const meta = doc.querySelector<HTMLMetaElement>(`meta[name="${TOKEN_META_NAME}"]`);
  return meta?.content || undefined;
}

/** Called with every successful write's answer (T-027: the tab's undo stack reads its `WRITES_HEADER`). */
export type WriteListener = (path: string, res: Response) => void;

let writeListener: WriteListener | null = null;

/** Sets the one listener of successful writes; null removes it. */
export function setWriteListener(listener: WriteListener | null): void {
  writeListener = listener;
}

/** `fetch` with the token header added. */
export async function apiFetch(input: string, init: RequestInit = {}, token: string | undefined = readToken()): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token !== undefined) headers.set(TOKEN_HEADER, token);
  const res = await fetch(input, { ...init, headers });
  const method = (init.method ?? 'GET').toUpperCase();
  if (res.ok && method !== 'GET' && method !== 'HEAD') writeListener?.(input, res);
  return res;
}
