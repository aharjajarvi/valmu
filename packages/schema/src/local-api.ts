// The contract of the local API's security and live refresh (spec § 3, § 3.3), shared by the
// server, the client and the test kit.
import { z } from 'zod';

/** Request header that carries the per-install token. Required on every API request except `GET /api/health`. */
export const TOKEN_HEADER = 'x-valmu-token';

/** Name of the `<meta>` element through which the server gives the token to the client page. */
export const TOKEN_META_NAME = 'valmu-token';

/** File in the data directory that holds the per-install token. */
export const TOKEN_FILE = 'install-token';

/** Server-sent events endpoint (`text/event-stream`). Needs the token. */
export const EVENTS_PATH = '/api/events';

/**
 * One change, sent as an SSE message with `event: change` and this object as JSON `data`.
 * It holds IDs only, never content (spec § 11, the same rule as the log).
 */
export const ChangeEvent = z.object({
  /** Monotonic number per server process; also the SSE `id`. */
  seq: z.number().int().positive(),
  /** Entity kind, for example `task` or `note`. The client refetches the queries that show it. */
  entity: z.string().min(1),
  /** IDs of the changed rows. */
  ids: z.array(z.string()),
  op: z.enum(['create', 'update', 'delete']),
  /** The workspace whose rows changed (T-007). Absent for an event about no single workspace's rows. */
  workspaceId: z.string().optional(),
});
export type ChangeEvent = z.infer<typeof ChangeEvent>;

/** What a feature route passes to the change bus; the bus adds `seq`. */
export type ChangeInput = Omit<ChangeEvent, 'seq'>;
