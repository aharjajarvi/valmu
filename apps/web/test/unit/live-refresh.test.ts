// T-008 C4, client side: the change stream helper parses the server's event stream, sends the
// token, refetches the queries of the changed entity, and refetches everything after a reconnect.
import type { ChangeEvent } from '@valmu/schema';
import { describe, expect, it, vi } from 'vitest';
import { apiFetch, readToken } from '../../src/api.ts';
import { connectChangeStream, createLiveRefresh, parseSse } from '../../src/live-refresh.ts';

function streamResponse(chunks: string[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(new TextEncoder().encode(c));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
}

const change = (seq: number, entity: string): string =>
  `event: change\nid: ${seq}\ndata: ${JSON.stringify({ seq, entity, ids: [`${entity}-${seq}`], op: 'update' })}\n\n`;

describe('parseSse', () => {
  it('splits messages, joins data lines, ignores comments and keeps an unfinished rest', () => {
    const { messages, rest } = parseSse('retry: 2000\nevent: ready\ndata: {}\n\n: ping\n\nevent: change\nid: 4\ndata: a\ndata: b\n\nevent: cha');
    expect(messages).toEqual([
      { event: 'ready', data: '{}' },
      { event: 'change', data: 'a\nb', id: '4' },
    ]);
    expect(rest).toBe('event: cha');
  });
});

describe('connectChangeStream and the live refresh registry', () => {
  it('refetches only the queries of the changed entity, also when a message is split across chunks', async () => {
    const live = createLiveRefresh();
    const tasks = vi.fn();
    const notes = vi.fn();
    live.watch(['task'], tasks);
    live.watch(['note'], notes);
    const msg = change(1, 'task');
    const fetchStub = vi.fn(async (_url: string, _init: RequestInit) =>
      streamResponse(['event: ready\ndata: {}\n\n', msg.slice(0, 20), msg.slice(20)]),
    );
    const conn = connectChangeStream({
      fetch: fetchStub,
      onChange: (e) => live.handleChange(e),
      sleep: () => new Promise(() => undefined),
    });
    await vi.waitFor(() => expect(tasks).toHaveBeenCalledTimes(1));
    conn.close();
    expect(tasks.mock.calls[0]?.[0]).toMatchObject({ seq: 1, entity: 'task', ids: ['task-1'] } satisfies Partial<ChangeEvent>);
    expect(notes).not.toHaveBeenCalled();
    expect(fetchStub.mock.calls[0]?.[0]).toBe('/api/events');
  });

  it('reconnects after the stream ends and then refetches every registered query', async () => {
    const live = createLiveRefresh();
    const tasks = vi.fn();
    live.watch(['task'], tasks);
    let calls = 0;
    const conn = connectChangeStream({
      fetch: async () => {
        calls += 1;
        return calls <= 2 ? streamResponse(['event: ready\ndata: {}\n\n']) : new Promise<Response>(() => undefined);
      },
      onChange: (e) => live.handleChange(e),
      onOpen: (reconnected) => {
        if (reconnected) live.refetchAll();
      },
      sleep: async () => undefined,
    });
    await vi.waitFor(() => expect(tasks).toHaveBeenCalledWith(null));
    conn.close();
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it('stops with a console error on 401 instead of retrying', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchStub = vi.fn(async () => new Response('{}', { status: 401 }));
    const conn = connectChangeStream({ fetch: fetchStub, onChange: () => undefined, sleep: async () => undefined });
    await conn.done;
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it('stops watching after unregistering', () => {
    const live = createLiveRefresh();
    const tasks = vi.fn();
    const stop = live.watch(['task'], tasks);
    stop();
    live.handleChange({ seq: 1, entity: 'task', ids: ['t'], op: 'update' });
    expect(tasks).not.toHaveBeenCalled();
  });
});

describe('apiFetch', () => {
  it('reads the token from the page meta element and sends it in the header', async () => {
    const doc = { querySelector: () => ({ content: 'tok-123' }) } as unknown as Document;
    expect(readToken(doc)).toBe('tok-123');
    const original = globalThis.fetch;
    const seen: Headers[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      return new Response('{}');
    }) as typeof fetch;
    try {
      await apiFetch('/api/x', {}, readToken(doc));
    } finally {
      globalThis.fetch = original;
    }
    expect(seen[0]?.get('x-valmu-token')).toBe('tok-123');
  });
});
