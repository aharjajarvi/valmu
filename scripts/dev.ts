// `npm run dev`: starts the server on an isolated instance (temporary data directory, free port,
// seed data) and the Vite dev server for the client, then prints the URLs.
// `npm run serve`: builds the client and lets the server serve it alone (no Vite).
// Options: --clock <ISO time> fixes the server clock (default: system clock); --seed <n>.
// Stop with Ctrl+C; the temporary data directory is removed on exit. A hard kill (a killed
// process tree) leaves it behind as <system temp>/valmu-dev-*; delete that folder by hand.
import path from 'node:path';
import { DEFAULT_SEED, REPO_ROOT, startIsolatedInstance, WEB_DIST } from '@valmu/testkit';

function option(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const serveBuilt = process.argv.includes('--serve');
const clock = option('--clock') ?? null;
const seed = Number(option('--seed') ?? DEFAULT_SEED);

const instance = await startIsolatedInstance({
  clock,
  seed,
  prefix: 'valmu-dev-',
  ...(serveBuilt ? { webDir: WEB_DIST } : {}),
  onLine: (line) => console.log(`[server] ${line.text}`),
});

let appUrl = instance.url;
let closeVite: () => Promise<void> = async () => undefined;
if (!serveBuilt) {
  process.env['VALMU_API_URL'] = instance.url.replace(/\/$/, '');
  // The Vite page gets the server's token in the same <meta> the server would serve (T-008).
  process.env['VALMU_TOKEN'] = instance.token;
  const { createServer } = await import('vite');
  const vite = await createServer({ configFile: path.join(REPO_ROOT, 'apps', 'web', 'vite.config.ts') });
  await vite.listen();
  appUrl = vite.resolvedUrls?.local[0] ?? appUrl;
  closeVite = () => vite.close();
}

const info = {
  url: appUrl,
  apiUrl: instance.url,
  health: new URL('/api/health', instance.url).href,
  dataDir: instance.dataDir,
  seed,
  clock: clock ?? 'system',
  mode: serveBuilt ? 'serve' : 'dev',
};
console.log('');
console.log('Valmu is running on an isolated instance.');
console.log(`  App:      ${info.url}`);
console.log(`  Health:   ${info.health}`);
console.log(`  Data dir: ${info.dataDir} (temporary, removed on exit)`);
console.log('  Stop:     Ctrl+C');
console.log(`VALMU_DEV ${JSON.stringify(info)}`);

let stopping = false;
const stop = async (): Promise<void> => {
  if (stopping) return;
  stopping = true;
  await closeVite();
  await instance.stop();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
instance.process.once('exit', (code) => {
  if (!stopping) {
    console.error(`[dev] server exited with code ${code}`);
    void closeVite().then(() => process.exit(1));
  }
});
