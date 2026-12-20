// Live refresh in the client (spec § 3.3): one server-sent events connection per tab, and a
// registry of the queries to refetch when an entity changes.
//
// A screen that shows tasks registers its refetch function:
//   useLiveRefresh(['task'], refetchTasks);
// `startLiveRefresh()` opens the connection once, at start-up (main.tsx).
//
// The stream is read with `fetch`, not `EventSource`, because `EventSource` cannot send the
// token header. After a lost connection it reconnects and refetches every registered query,
// since changes may have been missed meanwhile.
import { useEffect, useRef } from 'react';
import { ChangeEvent, EVENTS_PATH } from '@valmu/schema';
import { apiFetch } from './api.ts';

/** Name of the window event dispatched for every change; `detail` is the {@link ChangeEvent}. */
export const CHANGE_DOM_EVENT = 'valmu:change';

export type Refetch = (event: ChangeEvent | null) => void;

export interface SseMessage {
  event: string;
  data: string;
  id?: string;
}

/** Splits an event-stream text into messages; returns them and the unfinished rest. */
export function parseSse(buffer: string): { messages: SseMessage[]; rest: string } {
  const text = buffer.replace(/\r\n?/g, '\n');
  const messages: SseMessage[] = [];
  let start = 0;
  let end = text.indexOf('\n\n', start);
  while (end >= 0) {
    const frame = text.slice(start, end);
    start = end + 2;
    end = text.indexOf('\n\n', start);
    let event = 'message';
    let id: string | undefined;
    const data: string[] = [];
    for (const line of frame.split('\n')) {
      if (line === '' || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
      else if (field === 'id') id = value;
    }
    if (data.length > 0 || event !== 'message') messages.push(id === undefined ? { event, data: data.join('\n') } : { event, data: data.join('\n'), id });
  }
  return { messages, rest: text.slice(start) };
}

export interface ChangeStreamOptions {
  onChange(event: ChangeEvent): void;
  /** Called on every `ready`; `reconnected` is true after the first. */
  onOpen?(reconnected: boolean): void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** First delay before a reconnect, doubled up to 30 s. Default 1 000 ms. */
  retryMs?: number;
  /** Waits `ms`; replaceable in tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** Opens the change stream and keeps it open until `close()`. A 401 or 403 stops it with a console error. */
export function connectChangeStream(options: ChangeStreamOptions): { close(): void; done: Promise<void> } {
  const doFetch = options.fetch ?? ((url, init) => apiFetch(url, init));
  const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const abort = new AbortController();
  let opened = 0;

  const run = async (): Promise<void> => {
    let delay = options.retryMs ?? 1_000;
    while (!abort.signal.aborted) {
      try {
        const res = await doFetch(EVENTS_PATH, { signal: abort.signal, headers: { accept: 'text/event-stream' } });
        if (res.status === 401 || res.status === 403) {
          console.error(`live refresh: ${EVENTS_PATH} answered ${res.status}; the page has no valid token`);
          return;
        }
        if (res.ok && res.body) {
          const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            const parsed = parseSse(buffer + value);
            buffer = parsed.rest;
            for (const m of parsed.messages) {
              if (m.event === 'ready') {
                options.onOpen?.(opened > 0);
                opened += 1;
                delay = options.retryMs ?? 1_000;
              } else if (m.event === 'change') {
                const event = ChangeEvent.safeParse(JSON.parse(m.data));
                if (event.success) options.onChange(event.data);
              }
            }
          }
        }
      } catch {
        // Network error or aborted; retried below unless closed.
      }
      if (abort.signal.aborted) return;
      await sleep(delay);
      delay = Math.min(delay * 2, 30_000);
    }
  };

  const done = run();
  return { close: () => abort.abort(), done };
}

export interface LiveRefresh {
  /** Calls `refetch` whenever one of `entities` changes, and after a reconnect. Returns the unregister function. */
  watch(entities: readonly string[], refetch: Refetch): () => void;
  /** Feeds one change event (the connection calls it). */
  handleChange(event: ChangeEvent): void;
  /** Refetches every registered query (after a reconnect). */
  refetchAll(): void;
}

export function createLiveRefresh(): LiveRefresh {
  const watchers = new Set<{ entities: ReadonlySet<string>; refetch: Refetch }>();
  return {
    watch(entities, refetch) {
      const w = { entities: new Set(entities), refetch };
      watchers.add(w);
      return () => {
        watchers.delete(w);
      };
    },
    handleChange(event) {
      for (const w of [...watchers]) if (w.entities.has(event.entity)) w.refetch(event);
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CHANGE_DOM_EVENT, { detail: event }));
    },
    refetchAll() {
      for (const w of [...watchers]) w.refetch(null);
    },
  };
}

/** The tab's registry. */
export const liveRefresh = createLiveRefresh();

let connection: { close(): void } | undefined;

/** Opens the tab's change stream once; later calls do nothing. Returns the function that closes it. */
export function startLiveRefresh(): () => void {
  connection ??= connectChangeStream({
    onChange: (event) => liveRefresh.handleChange(event),
    onOpen: (reconnected) => {
      if (reconnected) liveRefresh.refetchAll();
    },
  });
  const current = connection;
  return () => {
    current.close();
    if (connection === current) connection = undefined;
  };
}

/** React hook: refetch when one of `entities` changes. `refetch` may change between renders. */
export function useLiveRefresh(entities: readonly string[], refetch: Refetch): void {
  const latest = useRef(refetch);
  latest.current = refetch;
  const key = [...entities].sort().join('\n');
  useEffect(() => liveRefresh.watch(key.split('\n'), (event) => latest.current(event)), [key]);
}
