// A separate copy of EDJT for testing changes to it, beside the one you play with (npm start):
// - its own data folder (%TEMP%\edjt-test\edjt, or $TMPDIR/edjt-test/edjt), holding a copy of your
//   database and settings.json made at each start (--keep reuses the last copy), so a migration or
//   anything else being tried never touches the real ones (CLAUDE.md);
// - port 4269 (yours stays on 4267), no tray icon;
// - reporting to the local stand-ins (--mock-reporting), started here on port 4268 unless
//   `npm run mock-reporting` already has them running, with every request logged to
//   %TEMP%\edjt-dev\mock-reporting.jsonl.
// It reads the same journal folders (EDJT only ever reads journals). API keys in the copied
// settings still decrypt: same user, same computer. Stop it with CTRL+C.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { dataDirectoryPath } from '../src/data-paths.mjs';
import { MOCK_REPORTING_PORT } from '../src/reporting/endpoints.mjs';
import { startMockReportingServers } from '../src/reporting/mock-servers.mjs';

const TEST_PORT = 4269;
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testRoot = path.join(os.tmpdir(), 'edjt-test');
const testDataDirectory = path.join(testRoot, 'edjt');
const keepCopy = process.argv.includes('--keep');

if (!keepCopy || !existsSync(path.join(testDataDirectory, 'journals.db'))) {
  rmSync(testDataDirectory, { recursive: true, force: true });
  mkdirSync(testDataDirectory, { recursive: true });
  const realDatabasePath = path.join(dataDirectoryPath, 'journals.db');
  if (existsSync(realDatabasePath)) {
    // Read-only, and a consistent snapshot even while your EDJT is writing to it.
    const started = Date.now();
    const database = new DatabaseSync(realDatabasePath, { readOnly: true });
    database.exec('PRAGMA busy_timeout = 5000;');
    database.prepare('VACUUM INTO ?').run(path.join(testDataDirectory, 'journals.db'));
    database.close();
    console.log(`Copied the database in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
  }
  for (const name of ['settings.json', 'inara']) {
    const source = path.join(dataDirectoryPath, name);
    if (existsSync(source)) cpSync(source, path.join(testDataDirectory, name), { recursive: true });
  }
}
console.log(`Test copy's data folder: ${testDataDirectory}`);

const logDirectory = path.join(os.tmpdir(), 'edjt-dev');
mkdirSync(logDirectory, { recursive: true });
let mockServers = null;
try {
  mockServers = await startMockReportingServers({ port: MOCK_REPORTING_PORT, logFilePath: path.join(logDirectory, 'mock-reporting.jsonl') });
  console.log(`Reporting stand-ins on http://127.0.0.1:${MOCK_REPORTING_PORT}`);
} catch (error) {
  if (error.code !== 'EADDRINUSE') throw error;
  console.log(`Port ${MOCK_REPORTING_PORT} is in use: assuming the stand-ins are already running (npm run mock-reporting).`);
}

const child = spawn(process.execPath, [path.join(projectRoot, 'src', 'index.mjs'), '--port', String(TEST_PORT), '--dev-client', '--mock-reporting', '--no-tray'], {
  cwd: projectRoot,
  stdio: 'inherit',
  // The data folder is where LOCALAPPDATA says (data-paths.mjs), on Linux too.
  env: { ...process.env, LOCALAPPDATA: testRoot },
});
const stop = () => child.kill('SIGINT');
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('exit', async (code) => {
  await mockServers?.close();
  process.exit(code ?? 0);
});
