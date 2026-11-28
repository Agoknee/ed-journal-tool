import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { clearDatabase } from '../src/database/database-maintenance.mjs';
import { openDatabase } from '../src/database/database.mjs';
import { IncompatibleDatabaseError, OLDEST_COMPATIBLE_SCHEMA_VERSION, readSchemaVersion, SCHEMA_VERSION } from '../src/database/schema-version.mjs';

/** Runs work with the path of a database in a new temporary folder. */
function withScratchDatabase(work) {
  const directory = mkdtempSync(path.join(tmpdir(), 'edjt-schema-'));
  try {
    return work(path.join(directory, 'test.db'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** A database as a newer EDJT would leave it: only its schema version row, with the given numbers. */
function writeNewerSchemaVersion(databasePath, { version, oldestCompatibleVersion }) {
  const database = new DatabaseSync(databasePath);
  database.exec(`
    CREATE TABLE schema_version (id INTEGER PRIMARY KEY, version INTEGER NOT NULL, oldest_compatible_version INTEGER NOT NULL, written_by TEXT);
  `);
  database.prepare("INSERT INTO schema_version VALUES (1, ?, ?, '9.9.9')").run(version, oldestCompatibleVersion);
  database.close();
}

test('a new database records this schema version and the app version', () => withScratchDatabase((databasePath) => {
  const database = openDatabase(databasePath, { appVersion: '1.2.3' });
  try {
    assert.deepEqual({ ...readSchemaVersion(database) }, { version: SCHEMA_VERSION, oldest_compatible_version: OLDEST_COMPATIBLE_SCHEMA_VERSION, written_by: '1.2.3' });
  } finally {
    database.close();
  }
}));

test('a database that needs a newer EDJT is refused without being changed', () => withScratchDatabase((databasePath) => {
  writeNewerSchemaVersion(databasePath, { version: SCHEMA_VERSION + 2, oldestCompatibleVersion: SCHEMA_VERSION + 1 });
  assert.throws(() => openDatabase(databasePath), (error) => error instanceof IncompatibleDatabaseError && error.message.includes('9.9.9'));

  const database = new DatabaseSync(databasePath);
  try {
    assert.equal(database.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'journal_files'").get(), undefined);
    assert.equal(readSchemaVersion(database).version, SCHEMA_VERSION + 2);
  } finally {
    database.close();
  }
}));

test('a newer database this EDJT can still use opens, and keeps its newer numbers', () => withScratchDatabase((databasePath) => {
  writeNewerSchemaVersion(databasePath, { version: SCHEMA_VERSION + 2, oldestCompatibleVersion: SCHEMA_VERSION });
  const database = openDatabase(databasePath, { appVersion: '0.0.1' });
  try {
    assert.ok(database.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'journal_files'").get());
    assert.deepEqual({ ...readSchemaVersion(database) }, { version: SCHEMA_VERSION + 2, oldest_compatible_version: SCHEMA_VERSION, written_by: '9.9.9' });
  } finally {
    database.close();
  }
}));

test('Legacy journals an older EDJT added without the flag are flagged on the next start', () => withScratchDatabase((databasePath) => {
  let database = openDatabase(databasePath);
  // What an EDJT from before is_legacy leaves: the column at its default for every journal.
  const insertFile = database.prepare("INSERT INTO journal_files (directory, file_name, sort_key, game_version, is_legacy) VALUES ('', ?, ?, ?, 0)");
  insertFile.run('Journal.2026-01-01T000000.01.log', '1', '3.8.0.407');
  insertFile.run('Journal.2026-01-02T000000.01.log', '2', '4.2.0.0');
  database.close();

  database = openDatabase(databasePath);
  try {
    const flags = database.prepare('SELECT game_version, is_legacy FROM journal_files ORDER BY sort_key').all().map((row) => ({ ...row }));
    assert.deepEqual(flags, [{ game_version: '3.8.0.407', is_legacy: 1 }, { game_version: '4.2.0.0', is_legacy: 0 }]);
  } finally {
    database.close();
  }
}));

test('a database reset keeps the schema version', () => withScratchDatabase((databasePath) => {
  const database = openDatabase(databasePath, { appVersion: '1.2.3' });
  try {
    clearDatabase(database);
    assert.equal(readSchemaVersion(database)?.version, SCHEMA_VERSION);
  } finally {
    database.close();
  }
}));
