// T-002 trap T1: the server must bind to loopback only (spec § 3), and the check must connect
// from a non-loopback address and see the connection refused.
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import { startIsolatedInstance, type IsolatedInstance } from '@valmu/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** A non-loopback IPv4 address of this machine, or 127.0.0.2 when the machine has none. */
function otherAddress(): string {
  for (const list of Object.values(networkInterfaces())) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal) return info.address;
    }
  }
  // 127.0.0.2 is still loopback, but a server bound to 127.0.0.1 alone does not answer on it,
  // while one bound to all interfaces does. The control below proves the address is reachable.
  return '127.0.0.2';
}

function tryConnect(host: string, port: number): Promise<'connected' | string> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    socket.setTimeout(24_000);
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve('ETIMEDOUT');
    });
    socket.once('error', (err: NodeJS.ErrnoException) => resolve(err.code ?? err.message));
  });
}

describe('T-002 C1: the server listens on loopback only', () => {
  let instance: IsolatedInstance;
  beforeAll(async () => {
    instance = await startIsolatedInstance();
  });
  afterAll(async () => {
    await instance.stop();
  });

  it('reports a 127.0.0.1 URL and answers on it', async () => {
    expect(new URL(instance.url).hostname).toBe('127.0.0.1');
    const res = await fetch(new URL('/api/health', instance.url));
    expect(res.status).toBe(200);
  });

  it('refuses a connection to its port on a non-loopback address', async () => {
    const host = otherAddress();
    // Control: a socket bound to all interfaces on a free port is reachable at `host`,
    // so a refusal below means "not listening there", not "address unreachable".
    const control = net.createServer((s) => s.destroy());
    await new Promise<void>((resolve) => control.listen(0, '0.0.0.0', resolve));
    const controlPort = (control.address() as net.AddressInfo).port;
    try {
      expect(await tryConnect(host, controlPort)).toBe('connected');
    } finally {
      await new Promise<void>((resolve) => control.close(() => resolve()));
    }

    const result = await tryConnect(host, instance.port);
    expect(result, `connection to ${host}:${instance.port}`).toBe('ECONNREFUSED');
  });
});
