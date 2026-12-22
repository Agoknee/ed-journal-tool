import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { coreSchemaSql, journalFilesIndexesSql, journalFilesTableSql } from './schema.mjs';
import { checkSchemaCompatibility, recordSchemaVersion, SCHEMA_VERSION } from './schema-version.mjs';
import { logger } from '../logger.mjs';

/**
 * A large transaction (a stats rebuild, putting entries back in order, compression) grows the WAL
 * file to its size, and SQLite never shrinks it on its own. With this limit it's cut back after the
 * next checkpoint. Everyday writes stay far below it (the WAL is checkpointed every 1000 pages,
 * about 4 MB), so it never gets in their way.
 */
const WAL_SIZE_LIMIT_BYTES = 32 * 1024 * 1024;

/** Prepared statements kept per connection (see cacheStatements). */
const STATEMENT_CACHE_SIZE = 1000;

/**
 * Opens (and creates if needed) the application database. Its prepare() reuses statements (see
 * cacheStatements). Throws IncompatibleDatabaseError, before changing anything, when the database
 * needs a newer EDJT (see schema-version.mjs).
 * @param {string} databasePath
 * @param {{ appVersion?: string }} [options]  appVersion: recorded as the version that last raised the schema
 * @returns {DatabaseSync}
 */
export function openDatabase(databasePath, { appVersion } = {}) {
  mkdirSync(path.dirname(databasePath), { recursive: true });

  const database = new DatabaseSync(databasePath);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES};
  `);
  cacheStatements(database);
  let stored;
  try {
    stored = checkSchemaCompatibility(database);
  } catch (error) {
    database.close();
    throw error;
  }
  if (stored && stored.version > SCHEMA_VERSION) {
    logger.info(`The database was changed by a newer version of EDJT${stored.written_by ? ` (${stored.written_by})` : ''}; this version can still use it.`);
  }
  database.exec(coreSchemaSql);
  migrateDatabase(database);
  recordSchemaVersion(database, appVersion);
  return database;
}

/**
 * Makes a connection's prepare() hand back the statement it compiled before for the same SQL,
 * keeping the most recently used `maxSize` of them. Routes and updates prepare their SQL each time
 * they run; a statement holds memory outside the JavaScript heap that's only given back when the
 * garbage collector gets to it, and the collector doesn't count it, so compiling anew each time
 * kept memory higher (and compiling costs more than reusing). Sharing a statement is safe here:
 * each use runs it to the end in one go (get, all, run, or an iterate() finished before anything
 * else runs), and none has its options changed. The raw SQL tool's connection doesn't do this; it
 * changes its statements' options.
 * @param {DatabaseSync} database
 * @param {number} [maxSize]
 */
export function cacheStatements(database, maxSize = STATEMENT_CACHE_SIZE) {
  const compile = database.prepare.bind(database);
  const statements = new Map();
  database.prepare = (sql) => {
    let statement = statements.get(sql);
    if (statement) {
      // Moved to the end: the Map's order is least recently used first.
      statements.delete(sql);
    } else {
      statement = compile(sql);
      if (statements.size >= maxSize) statements.delete(statements.keys().next().value);
    }
    statements.set(sql, statement);
    return statement;
  };
  return database;
}

/**
 * Brings a database created by an older version up to date: columns added to existing tables
 * (CREATE TABLE IF NOT EXISTS leaves those alone).
 *
 * Each step checks what the database has rather than going by its schema version, and values a
 * column needs filling in are filled in on every start, not only when the column is added: after a
 * downgrade, an older EDJT can have added rows to a newer database without them. New columns must
 * be nullable or have a default, so an older EDJT's inserts still work (docs/decisions.md). Raise
 * SCHEMA_VERSION (schema-version.mjs) with each new step.
 */
function migrateDatabase(database) {
  const journalFileColumns = new Set(database.prepare('PRAGMA table_info(journal_files)').all().map((column) => column.name));
  if (!journalFileColumns.has('is_missing')) database.exec('ALTER TABLE journal_files ADD COLUMN is_missing INTEGER NOT NULL DEFAULT 0;');
  // Filled in from each journal's stored first entry by the ingester.
  if (!journalFileColumns.has('header_hash')) database.exec('ALTER TABLE journal_files ADD COLUMN header_hash TEXT;');
  database.exec('CREATE INDEX IF NOT EXISTS idx_journal_files_header ON journal_files(header_hash);');
  if (!journalFileColumns.has('is_legacy')) database.exec('ALTER TABLE journal_files ADD COLUMN is_legacy INTEGER NOT NULL DEFAULT 0;');
  // Every start: an EDJT from before the column leaves the Legacy journals it reads at 0. Its stats
  // carry an older data revision, so they're rebuilt (without these journals) after this anyway.
  // The same rule as isLegacyGameVersion in journals/journal-files.mjs.
  database.exec("UPDATE journal_files SET is_legacy = 1 WHERE is_legacy = 0 AND game_version GLOB '[0-3].*';");

  if (!journalFileColumns.has('directory')) rebuildJournalFilesWithDirectory(database);

  // Added while schema 4 was still unreleased; databases from that work have the table without it.
  const overrideColumns = new Set(database.prepare('PRAGMA table_info(hauling_project_overrides)').all().map((column) => column.name));
  if (!overrideColumns.has('trip_ids')) database.exec('ALTER TABLE hauling_project_overrides ADD COLUMN trip_ids TEXT;');

  // A dictionary for each event type with enough entries (entry-compression.mjs); NULL is the shared one.
  const dictionaryColumns = new Set(database.prepare('PRAGMA table_info(entry_dictionaries)').all().map((column) => column.name));
  if (!dictionaryColumns.has('event')) database.exec('ALTER TABLE entry_dictionaries ADD COLUMN event TEXT;');

  // Frontier's details of a carrier beside its orders and hold (capi-carrier, capi-squadron).
  const snapshotColumns = new Set(database.prepare('PRAGMA table_info(carrier_snapshots)').all().map((column) => column.name));
  if (!snapshotColumns.has('details')) database.exec('ALTER TABLE carrier_snapshots ADD COLUMN details TEXT;');

  // Event counts per file replaced the (commander, time) index on journal entries.
  const hasCommanderTimeIndex = database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = 'idx_journal_entries_commander_time'").get();
  if (hasCommanderTimeIndex) {
    runInTransaction(database, () => {
      database.exec(`
        DELETE FROM journal_file_events;
        INSERT INTO journal_file_events (journal_file_id, event, entry_count)
          SELECT journal_file_id, event, COUNT(*) FROM journal_entries GROUP BY journal_file_id, event;
        DROP INDEX idx_journal_entries_commander_time;
      `);
    });
  }
}

/**
 * Journal files used to be identified by file name alone (one journal folder). Now it's folder and
 * file name, which needs the table rebuilt (SQLite can't change a UNIQUE constraint in place), the
 * way SQLite documents: build the new table, copy the rows (keeping their ids, which journal
 * entries refer to), drop the old one and rename the new one into place, with foreign keys off so
 * dropping the old table doesn't touch the entries. Existing journals get folder '' until the
 * ingester finds which journal folder holds them.
 */
function rebuildJournalFilesWithDirectory(database) {
  const oldColumns = database.prepare('PRAGMA table_info(journal_files)').all().map((column) => column.name);
  database.exec('PRAGMA foreign_keys = OFF;');
  try {
    runInTransaction(database, () => {
      database.exec('DROP TABLE IF EXISTS journal_files_new;');
      database.exec(journalFilesTableSql('journal_files_new'));
      const newColumns = new Set(database.prepare('PRAGMA table_info(journal_files_new)').all().map((column) => column.name));
      const copiedColumns = oldColumns.filter((column) => newColumns.has(column)).join(', ');
      database.exec(`
        INSERT INTO journal_files_new (${copiedColumns}) SELECT ${copiedColumns} FROM journal_files;
        DROP TABLE journal_files;
        ALTER TABLE journal_files_new RENAME TO journal_files;
      `);
      database.exec(journalFilesIndexesSql);
      const brokenReferences = database.prepare('PRAGMA foreign_key_check').all();
      if (brokenReferences.length > 0) throw new Error(`Journal file table rebuild left ${brokenReferences.length} broken references`);
    });
  } finally {
    database.exec('PRAGMA foreign_keys = ON;');
  }
}

/**
 * Opens a read-only connection, used for user-supplied raw SQL queries.
 * @param {string} databasePath
 * @returns {DatabaseSync}
 */
export function openReadOnlyDatabase(databasePath) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  database.exec('PRAGMA busy_timeout = 5000;');
  return database;
}

/**
 * Runs a function inside a transaction, rolling back if it throws.
 * @template T
 * @param {DatabaseSync} database
 * @param {() => T} work
 * @returns {T}
 */
export function runInTransaction(database, work) {
  database.exec('BEGIN');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
