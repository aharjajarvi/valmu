'use strict';
// T-003 spike: a throwaway one-page server. It proves that the packaged folder runs
// with its own runtime and the native SQLite module. Not part of the real app.
//
// Each request to "/" writes one value to a SQLite file, closes the connection,
// opens a new read-only connection, reads the value back from the file and shows it.

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { exec } = require('node:child_process');

const BIND = '127.0.0.1'; // loopback only; not configurable in this spike
const DEFAULT_PORT = 47831;
const MODULE_DIR = path.join(__dirname, 'node_modules', 'better-sqlite3');
const NATIVE_BINDING = path.join(MODULE_DIR, 'prebuilds', `${process.platform}-${process.arch}.node`);

// A relative require: module resolution must not walk up into a development node_modules.
const Database = require('./node_modules/better-sqlite3');

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

function resolveDataDir() {
  const given = process.env.VALMU_DATA_DIR;
  const dir = given ? path.resolve(given) : fs.mkdtempSync(path.join(os.tmpdir(), 'valmu-spike-'));
  // Spec § 3.2: a live database never sits in a synced folder or on a network share.
  if (dir.startsWith('\\\\') || /onedrive|dropbox|nextcloud|google drive/i.test(dir)) {
    fail(`refusing data directory in a synced or network folder: ${dir}`);
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const dataDir = resolveDataDir();
const dbFile = path.join(dataDir, 'spike.db');

function openDb(options) {
  return new Database(dbFile, { ...options, nativeBinding: NATIVE_BINDING });
}

// Load the native module at start, so a broken package fails here and not on the first request.
let sqliteVersion;
try {
  const mem = new Database(':memory:', { nativeBinding: NATIVE_BINDING });
  sqliteVersion = mem.prepare('SELECT sqlite_version() AS v').get().v;
  mem.close();
} catch (err) {
  fail(`cannot load the native SQLite module ${NATIVE_BINDING}: ${err.message}`);
}

function writeAndReadBack(value) {
  const writer = openDb({});
  let id;
  try {
    writer.exec('CREATE TABLE IF NOT EXISTS probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL, written_at TEXT NOT NULL)');
    id = writer.prepare('INSERT INTO probe (value, written_at) VALUES (?, ?)').run(value, new Date().toISOString()).lastInsertRowid;
  } finally {
    writer.close();
  }
  const reader = openDb({ readonly: true, fileMustExist: true });
  try {
    const row = reader.prepare('SELECT value FROM probe WHERE id = ?').get(id);
    const { version } = reader.prepare('SELECT sqlite_version() AS version').get();
    const { count } = reader.prepare('SELECT count(*) AS count FROM probe').get();
    return { id: Number(id), readBack: row ? row.value : null, sqliteVersion: version, rows: count };
  } finally {
    reader.close();
  }
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function page(value, result) {
  const ok = result.readBack === value;
  const rows = [
    ['Value written', value],
    ['Value read back from the database file', result.readBack],
    ['Row id', result.id],
    ['Rows in the file', result.rows],
    ['SQLite version', result.sqliteVersion],
    ['Database file', dbFile],
    ['Runtime', `${process.execPath} (${process.version})`],
    ['Native module', NATIVE_BINDING],
  ];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Valmu packaging spike</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;max-width:60rem}td{padding:.25rem .75rem;vertical-align:top}
.ok{color:#126b2e}.bad{color:#a11}code{word-break:break-all}</style></head>
<body data-status="${ok ? 'ok' : 'mismatch'}" data-runtime="${escapeHtml(process.execPath)}" data-native="${escapeHtml(NATIVE_BINDING)}" data-db="${escapeHtml(dbFile)}">
<h1 class="${ok ? 'ok' : 'bad'}">${ok ? 'OK: the value was written to SQLite and read back' : 'FAILED: the value read back does not match'}</h1>
<p>Value read back: <code id="value">${escapeHtml(result.readBack)}</code></p>
<table>${rows.map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td><code>${escapeHtml(v)}</code></td></tr>`).join('')}</table>
<p>Reload the page to write and read another value. Close the console window to stop the server.</p>
</body></html>`;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${BIND}`);
  if (req.method !== 'GET' || url.pathname !== '/') {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
    return;
  }
  const given = url.searchParams.get('value');
  const value = given && /^[A-Za-z0-9-]{1,64}$/.test(given) ? given : `v-${crypto.randomUUID()}`;
  try {
    const result = writeAndReadBack(value);
    res.writeHead(result.readBack === value ? 200 : 500, { 'content-type': 'text/html; charset=utf-8' }).end(page(value, result));
  } catch (err) {
    console.error(err);
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end(`SQLite error: ${err.message}`);
  }
});

server.on('error', (err) => fail(`cannot listen on ${BIND}: ${err.message}`));

const port = process.env.VALMU_PORT !== undefined ? Number(process.env.VALMU_PORT) : DEFAULT_PORT;
if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`invalid VALMU_PORT: ${process.env.VALMU_PORT}`);

server.listen(port, BIND, () => {
  const address = server.address();
  const url = `http://${address.address}:${address.port}/`;
  console.log(`Runtime: ${process.execPath} ${process.version}, SQLite ${sqliteVersion}`);
  console.log(`Database file: ${dbFile}`);
  console.log(`LISTENING ${url}`);
  console.log('Close this window or press Ctrl+C to stop.');
  if (process.env.VALMU_NO_BROWSER !== '1' && process.platform === 'win32') {
    exec(`start "" "${url}"`);
  }
});

process.on('SIGINT', () => server.close(() => process.exit(0)));
