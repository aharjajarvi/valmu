// T-003 spike: build the self-contained Windows folder and a zip of it.
// Usage: node scripts/build.mjs   (from spikes/packaging, after npm ci)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAME = 'valmu-spike-win-x64';
const dist = path.join(root, 'dist');
const out = path.join(dist, NAME);
const zip = path.join(dist, `${NAME}.zip`);

if (process.platform !== 'win32' || process.arch !== 'x64') {
  console.error(`This spike builds the Windows x64 package only; this is ${process.platform}-${process.arch}.`);
  process.exit(1);
}

const moduleSrc = path.join(root, 'node_modules', 'better-sqlite3');
const nativeSrc = path.join(moduleSrc, 'prebuilds', 'win32-x64.node');
if (!fs.existsSync(nativeSrc)) {
  console.error(`Missing ${nativeSrc}. Run "npm ci" in spikes/packaging first.`);
  process.exit(1);
}

fs.rmSync(out, { recursive: true, force: true });
fs.rmSync(zip, { force: true });
fs.mkdirSync(out, { recursive: true });

const copy = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
};
const crlf = (text) => text.replace(/\r?\n/g, '\r\n');

// 1. Runtime: the node.exe of the Node.js that runs this build, plus its licence.
copy(process.execPath, path.join(out, 'runtime', 'node.exe'));
const nodeLicence = path.join(path.dirname(process.execPath), 'LICENSE');
if (fs.existsSync(nodeLicence)) copy(nodeLicence, path.join(out, 'runtime', 'LICENSE'));

// 2. App: the server and only the runtime files of better-sqlite3 (no sources, no other platforms).
copy(path.join(root, 'src', 'server.js'), path.join(out, 'app', 'server.js'));
const moduleOut = path.join(out, 'app', 'node_modules', 'better-sqlite3');
for (const item of ['package.json', 'LICENSE', 'lib']) copy(path.join(moduleSrc, item), path.join(moduleOut, item));
copy(nativeSrc, path.join(moduleOut, 'prebuilds', 'win32-x64.node'));

// 3. Launcher and notes, with Windows line endings.
fs.writeFileSync(path.join(out, 'start.cmd'), crlf(fs.readFileSync(path.join(root, 'src', 'start.cmd'), 'utf8')));
const bsVersion = JSON.parse(fs.readFileSync(path.join(moduleSrc, 'package.json'), 'utf8')).version;
fs.writeFileSync(path.join(out, 'README.txt'), crlf(`Valmu packaging spike (T-003). Throwaway build, not the app.

Start: double-click start.cmd. A console window opens and the browser opens
http://127.0.0.1:47831/ . The page writes one value to a SQLite file in your
temporary folder, reads it back and shows "OK".
Stop: close the console window.

Nothing is installed. No administrator rights are needed. The server listens on
127.0.0.1 only and makes no network calls.

Contents
  start.cmd                  launcher
  runtime\\node.exe           Node.js ${process.version} (signed by the OpenJS Foundation)
  app\\server.js              the one-page server (unsigned script)
  app\\node_modules\\better-sqlite3   better-sqlite3 ${bsVersion}, native module win32-x64.node (unsigned)

Built ${new Date().toISOString()}
`));

// 4. Load check with the copied runtime: the native module must load from the package itself.
const check = execFileSync(path.join(out, 'runtime', 'node.exe'), ['-e',
  `const D=require(${JSON.stringify(path.join(moduleOut, 'lib', 'index.js'))});` +
  `const db=new D(':memory:',{nativeBinding:${JSON.stringify(path.join(moduleOut, 'prebuilds', 'win32-x64.node'))}});` +
  `console.log(process.version+' sqlite '+db.prepare('select sqlite_version() v').get().v);db.close();`,
], { encoding: 'utf8' }).trim();

// 5. Zip with the tar.exe that ships with Windows 10 and 11.
execFileSync('tar.exe', ['-a', '-c', '-f', zip, '-C', dist, NAME]);

const size = (p) => fs.statSync(p).isDirectory()
  ? fs.readdirSync(p).reduce((s, f) => s + size(path.join(p, f)), 0)
  : fs.statSync(p).size;
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
console.log(`Built ${out}`);
console.log(`  folder ${mb(size(out))}, zip ${mb(size(zip))}`);
console.log(`  load check with bundled runtime: ${check}`);
