// A test client for the server-sent events endpoint (`T-008`, spec § 3.3). A feature test opens
// one, makes a change, and waits for the change event:
//
//   const stream = await openEventStream(instance);
//   await instance.api('/api/...', { method: 'PUT', ... });
//   const event = await stream.next((e) => e.entity === 'task');
//   stream.close();
import { ChangeEvent, EVENTS_PATH } from '@valmu/schema';
import type { IsolatedInstance } from './instance.ts';

export interface EventStream {
  /** Every change event received, in order. */
  events: ChangeEvent[];
  /** Resolves with the first event (already received or later) that matches; rejects after `timeoutMs`. */
  next(match?: (e: ChangeEvent) => boolean, timeoutMs?: number): Promise<ChangeEvent>;
  /** `performance.now()` at which each event arrived, by `seq`. */
  arrivedAt: Map<number, number>;
  close(): void;
}

/**
 * Opens `GET /api/events` with the instance's token and resolves once the server said `ready`. Its
 * waits default to 15 s, 3 times the earlier 5 s (D-097).
 */
export async function openEventStream(instance: Pick<IsolatedInstance, 'api'>, timeoutMs = 15_000): Promise<EventStream> {
  const abort = new AbortController();
  const res = await instance.api(EVENTS_PATH, { signal: abort.signal, headers: { accept: 'text/event-stream' } });
  if (res.status !== 200 || !res.body) throw new Error(`GET ${EVENTS_PATH} answered ${res.status}`);
  const events: ChangeEvent[] = [];
  const arrivedAt = new Map<number, number>();
  const waiters = new Set<() => void>();
  let readyResolve: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    readyResolve = resolve;
  });

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  void (async () => {
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value.replace(/\r\n?/g, '\n');
        let end = buffer.indexOf('\n\n');
        while (end >= 0) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          end = buffer.indexOf('\n\n');
          const lines = frame.split('\n');
          const type = lines.find((l) => l.startsWith('event:'))?.slice(6).trim() ?? 'message';
          const data = lines
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).replace(/^ /, ''))
            .join('\n');
          if (type === 'ready') readyResolve();
          if (type === 'change') {
            const event = ChangeEvent.parse(JSON.parse(data));
            arrivedAt.set(event.seq, performance.now());
            events.push(event);
            for (const w of [...waiters]) w();
          }
        }
      }
    } catch {
      // Aborted by close().
    }
  })();

  await Promise.race([
    ready,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no "ready" event')), timeoutMs)),
  ]);

  return {
    events,
    arrivedAt,
    next(match = () => true, waitMs = 15_000) {
      return new Promise<ChangeEvent>((resolve, reject) => {
        const check = (): boolean => {
          const found = events.find(match);
          if (!found) return false;
          waiters.delete(waiter);
          clearTimeout(timer);
          resolve(found);
          return true;
        };
        const waiter = (): void => {
          check();
        };
        const timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error(`no matching change event within ${waitMs} ms; received ${JSON.stringify(events)}`));
        }, waitMs);
        waiters.add(waiter);
        check();
      });
    },
    close() {
      abort.abort();
    },
  };
}
