// Global setup of the API suite (T-038): bundles the server once from the current sources, so that
// every `startIsolatedInstance` and `spawnServer` of this run starts `node <bundle>` (about 0.4 s)
// instead of the sources under `tsx` (about 1.4 s). The bundle is removed when the run ends.
import { buildServerBundle, SERVER_BUNDLE_ENV } from '@valmu/testkit';

export default async function setup(): Promise<() => void> {
  const bundle = await buildServerBundle();
  // The test workers start after the global setup and inherit this variable.
  process.env[SERVER_BUNDLE_ENV] = bundle.file;
  return () => {
    delete process.env[SERVER_BUNDLE_ENV];
    bundle.dispose();
  };
}
