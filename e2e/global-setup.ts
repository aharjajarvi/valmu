// Global setup of the end-to-end suite (T-038): bundles the server once from the current sources, so
// that the isolated server of each test starts `node <bundle>` instead of the sources under `tsx`.
// The workers start after this and inherit the variable; the returned function removes the bundle.
import { buildServerBundle, SERVER_BUNDLE_ENV } from '@valmu/testkit';

export default async function globalSetup(): Promise<() => void> {
  const bundle = await buildServerBundle();
  process.env[SERVER_BUNDLE_ENV] = bundle.file;
  return () => {
    delete process.env[SERVER_BUNDLE_ENV];
    bundle.dispose();
  };
}
