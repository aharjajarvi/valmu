// `npm run smoke:keystore` (task T-029; spec § 12.8 "The real implementations get a thin smoke test
// on their own platform"): the platform keystore of the backup key, for real, with 32 random bytes
// (not a key of any install) under a temporary data directory, which is removed at the end. It is not
// part of `check`, which uses the in-memory stand-in only.
//
// | Platform | What it does |
// |---|---|
// | Windows | Protects the bytes with DPAPI for the current user into the temporary folder and reads them back |
// | Linux with `secret-tool` (T-018 O12) | Stores them in the user's keyring through `secret-tool`, reads them back, clears the item; fails when the store falls back to memory (no D-Bus session, a locked keyring) |
// | Linux without `secret-tool` | Says that the key is kept in memory until the stop, and exits 0 |
//
// The script imports only `keystore.ts`, which uses Node.js built-ins only, so Node.js 22.18 or later
// can also run it directly, without `tsx` (`node scripts/keystore-smoke.ts`).
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dpapiKeystore, findOnPath, libsecretKeystore, secretToolRunner } from '../apps/server/src/backup/keystore.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'valmu-keystore-smoke-'));
try {
  const secret = randomBytes(32);
  const started = Date.now();
  if (process.platform === 'win32') {
    const store = dpapiKeystore(dir);
    await store.save(secret);
    const files = readdirSync(dir);
    const blob = readFileSync(path.join(dir, 'backup-key.dpapi'), 'utf8');
    if (files.join() !== 'backup-key.dpapi') throw new Error(`unexpected files ${files.join(', ')}`);
    if (blob.includes(secret.toString('base64')) || blob.includes(secret.toString('hex'))) throw new Error('the protected file holds the secret in plain form');
    const back = await store.load();
    if (!back?.equals(secret)) throw new Error('the key read back differs');
    await store.clear();
    console.log(`KEYSTORE SMOKE TEST PASSED: DPAPI protect and unprotect of 32 random bytes in ${Date.now() - started} ms; the file held only the protected blob`);
  } else {
    const tool = findOnPath('secret-tool');
    if (!tool) {
      console.log('KEYSTORE SMOKE TEST SKIPPED: secret-tool is not on the PATH; the app keeps the backup key in memory until the stop (keystore "session")');
    } else {
      const reasons: string[] = [];
      const store = libsecretKeystore(dir, secretToolRunner(tool), (r) => reasons.push(r));
      if ((await store.load()) !== null) throw new Error('the keyring has an item for a new temporary folder');
      await store.save(secret);
      if (store.kind !== 'libsecret') throw new Error(`the keyring cannot be used, the store fell back to "${store.kind}": ${reasons.join('; ')}`);
      const back = await libsecretKeystore(dir, secretToolRunner(tool), (r) => reasons.push(r)).load();
      if (!back?.equals(secret)) throw new Error(`a new store read back ${back ? 'another key' : 'no key'}${reasons.length ? `: ${reasons.join('; ')}` : ''}`);
      await store.clear();
      if ((await store.load()) !== null || store.kind !== 'libsecret') throw new Error(`the item is still there after clear, or the store fell back: ${reasons.join('; ')}`);
      if (readdirSync(dir).length !== 0) throw new Error(`files written to the data directory: ${readdirSync(dir).join(', ')}`);
      console.log(`KEYSTORE SMOKE TEST PASSED: ${tool} stored 32 random bytes in the keyring, a new store read them back, clear removed them, in ${Date.now() - started} ms; no file was written`);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
