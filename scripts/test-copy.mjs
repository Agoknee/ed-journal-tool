/**
 * The test copy of EDJT, which is what the development server runs on (npm start, restart, stop;
 * run by restart-dev-server.mjs): EDJT from source, beside the one you play with (an installed
 * release), for trying changes to EDJT itself on your live data without touching the real thing.
 * - Its own data folder, %TEMP%\edjt-test\edjt (or $TMPDIR/edjt-test/edjt), set through
 *   LOCALAPPDATA (data-paths.mjs reads it on Linux too), holding a copy of your database and
 *   settings.json, so a migration or anything else tried never touches the real ones (CLAUDE.md).
 * - Port 4269 (yours stays on 4267), and no tray icon, so only yours has one.
 * - --mock-reporting: EDDN, Inara and EDSM reports go to stand-ins it runs itself on port 4268,
 *   which log every request to %TEMP%\edjt-dev\mock-reporting.jsonl.
 * It reads the same journal folders (EDJT only ever reads journals). API keys in the copied
 * settings still decrypt: same user, same computer. Frontier logins are left out of the copy, and
 * Frontier's API is a stand-in on the same port as the reporting ones.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dataDirectoryPath } from '../src/data-paths.mjs';
import { withoutFrontierLogins } from '../src/frontier/frontier-settings.mjs';

export const TEST_PORT = 4269;
/** What LOCALAPPDATA is set to for the test copy; its data folder is the edjt folder inside. */
export const TEST_ROOT = path.join(os.tmpdir(), 'edjt-test');
export const TEST_DATA_DIRECTORY = path.join(TEST_ROOT, 'edjt');

/** Whether a copy has been made already. */
export function hasTestCopy() {
  return existsSync(path.join(TEST_DATA_DIRECTORY, 'journals.db'));
}

/**
 * Replaces the test copy's data with a fresh copy of the real database (opened read-only: a
 * consistent snapshot even while your EDJT writes to it), settings.json and Inara images. The test
 * copy must be stopped first.
 */
export function copyRealData() {
  // Run with LOCALAPPDATA already pointing at the test copy, "the real data" would be the copy
  // itself, and the line below would delete it before copying from it.
  if (path.resolve(TEST_DATA_DIRECTORY).toLowerCase() === path.resolve(dataDirectoryPath).toLowerCase()) {
    throw new Error(`The real data folder is the test copy's (${TEST_DATA_DIRECTORY}): LOCALAPPDATA is set to the test copy's.`);
  }
  rmSync(TEST_DATA_DIRECTORY, { recursive: true, force: true });
  mkdirSync(TEST_DATA_DIRECTORY, { recursive: true });
  const realDatabasePath = path.join(dataDirectoryPath, 'journals.db');
  if (existsSync(realDatabasePath)) {
    const started = Date.now();
    const database = new DatabaseSync(realDatabasePath, { readOnly: true });
    database.exec('PRAGMA busy_timeout = 5000;');
    database.prepare('VACUUM INTO ?').run(path.join(TEST_DATA_DIRECTORY, 'journals.db'));
    database.close();
    console.log(`Copied the database in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
  }
  for (const name of ['settings.json', 'inara']) {
    const source = path.join(dataDirectoryPath, name);
    if (existsSync(source)) cpSync(source, path.join(TEST_DATA_DIRECTORY, name), { recursive: true });
  }
  // Without the Frontier logins: refreshing one from here would replace the installed EDJT's
  // refresh token and log it out (frontier-settings.mjs).
  const copiedSettingsPath = path.join(TEST_DATA_DIRECTORY, 'settings.json');
  if (existsSync(copiedSettingsPath)) {
    const copiedSettings = JSON.parse(readFileSync(copiedSettingsPath, 'utf8'));
    writeFileSync(copiedSettingsPath, `${JSON.stringify(withoutFrontierLogins(copiedSettings), null, 2)}\n`, { mode: 0o600 });
  }
  console.log(`Test copy's data folder: ${TEST_DATA_DIRECTORY}`);
}
