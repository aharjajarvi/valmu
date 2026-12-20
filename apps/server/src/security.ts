// Local security (spec § 3 "Local security"): every request must name the app's own host, a
// request from another origin is refused, and every API request except `GET /api/health` must
// carry the per-install token.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { MiddlewareHandler } from 'hono';
import { TOKEN_FILE, TOKEN_HEADER } from '@valmu/schema';
import type { Logger } from './logger.ts';

/** What the security middleware needs. `allowedHosts` is filled once the port is known. */
export interface SecurityConfig {
  token: string;
  /** Lower-case `host:port` values the app answers to, for example `127.0.0.1:4870`. */
  allowedHosts: ReadonlySet<string>;
}

/** The `Host` values of a server listening on loopback port `port`. */
export function loopbackHosts(port: number): Set<string> {
  const names = ['127.0.0.1', 'localhost', '[::1]'];
  // A browser leaves the default port out of `Host` and `Origin`.
  return new Set(port === 80 ? [...names, ...names.map((n) => `${n}:80`)] : names.map((n) => `${n}:${port}`));
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Reads the per-install token from `<dataDir>/install-token`, or creates it on the first start:
 * 32 random bytes, base64url (43 characters). A file with any other content is replaced.
 */
export function loadOrCreateToken(dataDir: string): { token: string; created: boolean } {
  const file = path.join(dataDir, TOKEN_FILE);
  if (existsSync(file)) {
    const existing = readFileSync(file, 'utf8').trim();
    if (TOKEN_PATTERN.test(existing)) return { token: existing, created: false };
  }
  const token = randomBytes(32).toString('base64url');
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${token}\n`, { mode: 0o600 });
  renameSync(temporary, file);
  return { token, created: true };
}

function sameToken(given: string | undefined, expected: string): boolean {
  if (given === undefined) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** True for the one API request that needs no token: the inspection endpoint of spec § 12.8. */
function tokenExempt(method: string, urlPath: string): boolean {
  return (method === 'GET' || method === 'HEAD') && urlPath === '/api/health';
}

/**
 * Refuses (403) a request whose `Host` is not the app's own or whose `Origin` is present and not
 * the app's own, on every path including the client page. Refuses (401) an API request without
 * the right token.
 */
export function securityMiddleware(security: SecurityConfig, logger: Logger): MiddlewareHandler {
  return async (c, next) => {
    const host = c.req.header('host')?.toLowerCase();
    if (host === undefined || !security.allowedHosts.has(host)) {
      logger.warn('request refused', { reason: 'host', method: c.req.method, path: c.req.path, host: host ?? null });
      return c.json({ error: 'forbidden host' }, 403);
    }
    const origin = c.req.header('origin');
    if (origin !== undefined) {
      let originHost: string | undefined;
      try {
        const parsed = new URL(origin);
        if (parsed.protocol === 'http:' && parsed.pathname === '/') originHost = parsed.host.toLowerCase();
      } catch {
        // `null` and other non-URL values are refused below.
      }
      if (originHost === undefined || !security.allowedHosts.has(originHost)) {
        logger.warn('request refused', { reason: 'origin', method: c.req.method, path: c.req.path, origin });
        return c.json({ error: 'forbidden origin' }, 403);
      }
    }
    const isApi = c.req.path === '/api' || c.req.path.startsWith('/api/');
    if (isApi && !tokenExempt(c.req.method, c.req.path) && !sameToken(c.req.header(TOKEN_HEADER), security.token)) {
      logger.warn('request refused', { reason: 'token', method: c.req.method, path: c.req.path });
      return c.json({ error: 'missing or wrong token' }, 401);
    }
    await next();
  };
}
