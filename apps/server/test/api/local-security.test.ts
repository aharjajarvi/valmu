// T-008 C1 and C2 (spec § 3 "Local security", § 12.5 "API / integration": loopback, Host/Origin
// and token checks). Trap T1: every request names its headers explicitly through `rawRequest`,
// which sends no header the test did not set, so a pass never rests on a missing `Origin`.
import { TOKEN_FILE, TOKEN_HEADER, TOKEN_META_NAME } from '@valmu/schema';
import { type IsolatedInstance, rawRequest, startIsolatedInstance } from '@valmu/testkit';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let instance: IsolatedInstance;
let own: string;
// A stand-in client build, so this suite does not depend on `npm run build:web` having run.
const webDir = mkdtempSync(path.join(tmpdir(), 'valmu-test-web-'));
writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><html><head><title>Valmu</title></head><body></body></html>\n');

beforeAll(async () => {
  instance = await startIsolatedInstance({ webDir, env: { VALMU_TEST_ROUTES: '1' } });
  own = `127.0.0.1:${instance.port}`;
});
afterAll(async () => {
  await instance.stop();
  rmSync(webDir, { recursive: true, force: true });
});

const get = (urlPath: string, headers: Record<string, string>) => rawRequest({ port: instance.port, path: urlPath, headers });
const put = (urlPath: string, headers: Record<string, string>, body: unknown) =>
  rawRequest({
    port: instance.port,
    method: 'PUT',
    path: urlPath,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

describe('T-008 C1: a foreign Host or Origin is refused, the own ones pass', () => {
  it('passes a GET with the own Host and no Origin (control)', async () => {
    expect((await get('/api/health', { host: own })).status).toBe(200);
  });

  it('passes a GET and a PUT with the own Host and an explicit own Origin', async () => {
    const token = { [TOKEN_HEADER]: instance.token };
    expect((await get('/api/health', { host: own, origin: `http://${own}` })).status).toBe(200);
    expect((await get('/api/health', { host: own, origin: `http://localhost:${instance.port}` })).status).toBe(200);
    expect((await put('/api/test/notes/own-origin', { host: own, origin: `http://${own}`, ...token }, { text: 'x' })).status).toBe(200);
  });

  it('refuses a GET with a foreign Host, also for the client page', async () => {
    for (const host of ['evil.example', `evil.example:${instance.port}`, `127.0.0.1:${instance.port + 1}`, `localhost.evil.example:${instance.port}`]) {
      const api = await get('/api/health', { host });
      expect(api.status, `GET /api/health with Host ${host}`).toBe(403);
      const page = await get('/', { host });
      expect(page.status, `GET / with Host ${host}`).toBe(403);
      expect(page.body).not.toContain(instance.token);
    }
  });

  it('refuses a request without a Host header', async () => {
    // The check must not treat "no Host" as own. Node's HTTP server already answers 400 to an
    // HTTP/1.1 request without Host; the middleware answers 403 if one gets through.
    const res = await rawRequest({ port: instance.port, path: '/api/health', headers: {} });
    expect([400, 403]).toContain(res.status);
  });

  it('refuses a GET with the own Host and a foreign Origin', async () => {
    for (const origin of [
      'http://evil.example',
      `http://evil.example:${instance.port}`,
      `https://${own}`,
      `http://127.0.0.1:${instance.port + 1}`,
      'null',
      'not a url',
    ]) {
      const res = await get('/api/health', { host: own, origin });
      expect(res.status, `GET with Origin ${origin}`).toBe(403);
    }
  });

  it('refuses a write with a foreign Origin even with the right token, and nothing is stored', async () => {
    const res = await put(
      '/api/test/notes/foreign-write',
      { host: own, origin: 'http://evil.example', [TOKEN_HEADER]: instance.token },
      { text: 'should not be stored' },
    );
    expect(res.status).toBe(403);
    expect((await get('/api/test/notes/foreign-write', { host: own, [TOKEN_HEADER]: instance.token })).status).toBe(404);
  });
});

describe('T-008 C2: the per-install token', () => {
  it('was created in the data directory at the first start', () => {
    const fromFile = readFileSync(path.join(instance.dataDir, TOKEN_FILE), 'utf8').trim();
    expect(fromFile).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(instance.token).toBe(fromFile);
  });

  it('refuses an API request without the token or with a wrong one', async () => {
    for (const headers of [{ host: own }, { host: own, [TOKEN_HEADER]: 'wrong' }, { host: own, [TOKEN_HEADER]: `${instance.token}x` }]) {
      expect((await get('/api/events', headers)).status).toBe(401);
      expect((await get('/api/test/notes/a', headers)).status).toBe(401);
      expect((await get('/api/no-such-route', headers)).status).toBe(401);
      expect((await put('/api/test/notes/no-token', headers, { text: 'x' })).status).toBe(401);
    }
    expect((await get('/api/test/notes/no-token', { host: own, [TOKEN_HEADER]: instance.token })).status).toBe(404);
  });

  it('passes an API request with the token', async () => {
    expect((await put('/api/test/notes/with-token', { host: own, [TOKEN_HEADER]: instance.token }, { text: 'x' })).status).toBe(200);
    expect((await get('/api/test/notes/with-token', { host: own, [TOKEN_HEADER]: instance.token })).status).toBe(200);
  });

  it('exempts only GET /api/health, the inspection endpoint of spec § 12.8', async () => {
    expect((await get('/api/health', { host: own })).status).toBe(200);
    expect((await rawRequest({ port: instance.port, method: 'POST', path: '/api/health', headers: { host: own } })).status).toBe(401);
  });

  it('gives the token to the client page that the server serves', async () => {
    for (const urlPath of ['/', '/some/client/route']) {
      const page = await get(urlPath, { host: own });
      expect(page.status).toBe(200);
      expect(page.headers['cache-control']).toBe('no-store');
      expect(page.body).toContain(`<meta name="${TOKEN_META_NAME}" content="${instance.token}" />`);
    }
  });
});
