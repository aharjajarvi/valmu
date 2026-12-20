// Live refresh (spec § 3.3): a change bus inside the server, and the server-sent events
// endpoint that forwards every change to every open tab.
import type { Hono } from 'hono';
import { type ChangeEvent, type ChangeInput, EVENTS_PATH } from '@valmu/schema';

export interface ChangeBus {
  /**
   * Announces a change to every open event stream. A feature route calls it after the change is
   * committed. Pass IDs only, never content.
   */
  publish(change: ChangeInput): ChangeEvent;
  /** Calls `listener` for each later change; returns the function that stops it. */
  subscribe(listener: (event: ChangeEvent) => void, onClose?: () => void): () => void;
  /** Number of open subscriptions. */
  size(): number;
  /** Ends every subscription (server shutdown). */
  close(): void;
}

export function createChangeBus(): ChangeBus {
  let seq = 0;
  const subscribers = new Map<number, { listener: (event: ChangeEvent) => void; onClose?: () => void }>();
  let nextId = 0;
  return {
    publish(change) {
      seq += 1;
      const event: ChangeEvent = {
        seq,
        entity: change.entity,
        ids: [...change.ids],
        op: change.op,
        ...(change.workspaceId !== undefined ? { workspaceId: change.workspaceId } : {}),
      };
      for (const { listener } of [...subscribers.values()]) listener(event);
      return event;
    },
    subscribe(listener, onClose) {
      const id = nextId++;
      subscribers.set(id, onClose ? { listener, onClose } : { listener });
      return () => {
        subscribers.delete(id);
      };
    },
    size: () => subscribers.size,
    close() {
      const all = [...subscribers.values()];
      subscribers.clear();
      for (const s of all) s.onClose?.();
    },
  };
}

/** Milliseconds between keep-alive comments on an idle stream. */
export const PING_INTERVAL_MS = 20_000;

/**
 * `GET /api/events`: a `text/event-stream`. It sends `event: ready` at once, then one
 * `event: change` message per change (`id` = `seq`, `data` = the change as JSON), and a comment
 * line every {@link PING_INTERVAL_MS}. The token and origin checks run before it.
 */
export function registerEventRoutes(app: Hono, bus: ChangeBus): void {
  app.get(EVENTS_PATH, (c) => {
    const encoder = new TextEncoder();
    let stop = (): void => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let open = true;
        const send = (text: string): void => {
          if (!open) return;
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            stop();
          }
        };
        const ping = setInterval(() => send(': ping\n\n'), PING_INTERVAL_MS);
        const unsubscribe = bus.subscribe(
          (event) => send(`event: change\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`),
          () => {
            stop();
            try {
              controller.close();
            } catch {
              // Already closed by the client.
            }
          },
        );
        stop = () => {
          open = false;
          clearInterval(ping);
          unsubscribe();
        };
        c.req.raw.signal.addEventListener('abort', () => stop());
        send('retry: 2000\nevent: ready\ndata: {}\n\n');
      },
      cancel() {
        stop();
      },
    });
    return new Response(body, {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        'x-accel-buffering': 'no',
      },
    });
  });
}
