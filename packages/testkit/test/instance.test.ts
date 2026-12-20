import { describe, expect, it } from 'vitest';
import { cleanEnv, isErrorLine } from '../src/instance.ts';

describe('isErrorLine (spec § 12.8: a server error log line fails the test)', () => {
  it('treats an error-level JSON line as an error', () => {
    expect(isErrorLine({ stream: 'stderr', text: '{"level":"error","msg":"boom"}' })).toBe(true);
  });
  it('treats info and warn JSON lines as not errors', () => {
    expect(isErrorLine({ stream: 'stdout', text: '{"level":"info","msg":"request"}' })).toBe(false);
    expect(isErrorLine({ stream: 'stderr', text: '{"level":"warn","msg":"slow"}' })).toBe(false);
  });
  it('treats any non-JSON stderr text, such as a crash trace, as an error', () => {
    expect(isErrorLine({ stream: 'stderr', text: 'TypeError: x is not a function' })).toBe(true);
    expect(isErrorLine({ stream: 'stdout', text: 'plain stdout text' })).toBe(false);
  });
});

describe('cleanEnv', () => {
  it('drops every VALMU_ variable of the parent so none leaks into a test server', () => {
    process.env['VALMU_LEAK_PROBE'] = 'x';
    try {
      const env = cleanEnv({ VALMU_PORT: '0' });
      expect(env['VALMU_LEAK_PROBE']).toBeUndefined();
      expect(env['VALMU_PORT']).toBe('0');
    } finally {
      delete process.env['VALMU_LEAK_PROBE'];
    }
  });
});
