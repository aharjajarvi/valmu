// Waiting for the background hash of the stored attachment files (`T-036`, `D-061`).
//
// The server hashes every stored file after it listens. A test that changes, removes, renames or
// links a stored file or the `files` folder of a workspace while the server runs waits for that hash
// first: otherwise the hash may still be reading and report the change as an error line, which fails
// the test only on a slower machine (CI run 43630581068).
import { HealthResponse } from '@valmu/schema';
import type { IsolatedInstance } from './instance.ts';

/**
 * Asks `GET /api/health` every 25 ms until `attachmentHash.state` is `done`, and returns that answer.
 * Throws after `timeoutMs` (default 60 s, 3 times the earlier 20 s, D-097), for example when `VALMU_TEST_ATTACHMENT_HASH=manual` holds
 * the hash and the test did not start it.
 */
export async function waitForAttachmentHash(instance: Pick<IsolatedInstance, 'api'>, timeoutMs = 60_000): Promise<HealthResponse> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const res = await instance.api('/api/health');
    const health = HealthResponse.parse(await res.json());
    if (health.attachmentHash.state === 'done') return health;
    if (Date.now() > end) throw new Error(`the background attachment hash did not finish within ${timeoutMs} ms: ${JSON.stringify(health.attachmentHash)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
