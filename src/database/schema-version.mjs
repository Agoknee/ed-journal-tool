/**
 * Which schema a database has, so an older EDJT can tell whether it can still use a database a
 * newer one has changed.
 *
 * Two numbers are kept:
 * - the schema version: raised by every migration, so it says which EDJT last changed the database;
 * - the oldest compatible version: the lowest schema version whose code can still use the
 *   database. Raised only by a migration older code can't cope with (stored data it can't read, a
 *   constraint its writes break), so downgrading across ordinary changes keeps working.
 *
 * An EDJT whose schema version is below the database's oldest compatible version refuses to open
 * it rather than crash or build wrong stats. The migrations themselves don't go by these numbers:
 * each checks what the database has, so data an older EDJT wrote into a newer database gets filled
 * in when a newer one opens it again (see migrateDatabase in database.mjs).
 */

/**
 * Raise with every migration in migrateDatabase.
 * 1: everything up to EDJT 0.5.0 (recorded from the release after it; 0.5.0 and older don't check).
 * 2: the reporting tables (report_cursors, report_outbox). New tables only, which older code
 *    ignores, so the oldest compatible version stays.
 * 3: carrier_snapshots. A new table only, so the oldest compatible version stays.
 * 4: hauling_projects and hauling_project_overrides. New tables only, so the oldest compatible
 *    version stays.
 * 5: journal_large_integers. A new table only, so the oldest compatible version stays.
 * 6: entry_dictionaries.event (a dictionary for each event type). A nullable column, and older
 *    code finds dictionaries by id, so it reads every entry: the oldest compatible version stays.
 * 7: carrier_snapshots.details, and the frontier_squadrons and frontier_squadron_members tables. A
 *    nullable column and new tables, which older code ignores: the oldest compatible version stays.
 */
export const SCHEMA_VERSION = 7;

/**
 * Set to the new SCHEMA_VERSION when a migration makes the database unusable for older code;
 * otherwise left alone.
 */
export const OLDEST_COMPATIBLE_SCHEMA_VERSION = 1;

/** Its own table so a database reset, which empties every other table, leaves it alone. */
export const SCHEMA_VERSION_TABLE = 'schema_version';

const schemaVersionTableSql = `
  CREATE TABLE IF NOT EXISTS ${SCHEMA_VERSION_TABLE} (
    id                         INTEGER PRIMARY KEY CHECK (id = 1),
    version                    INTEGER NOT NULL,
    oldest_compatible_version  INTEGER NOT NULL,
    written_by                 TEXT  -- the EDJT version that last raised the schema version
  );`;

/** Thrown when the database needs a newer EDJT. */
export class IncompatibleDatabaseError extends Error {
  constructor({ databaseVersion, oldestCompatibleVersion, writtenBy }) {
    super(`This database was changed by a newer version of EDJT${writtenBy ? ` (${writtenBy})` : ''} in a way this one can't handle `
      + `(database schema ${databaseVersion}, needs schema ${oldestCompatibleVersion} or later; this version has ${SCHEMA_VERSION}). `
      + 'Run the newer version again, or start this one with --database pointing at another file to read the journals into a new database.');
    this.name = 'IncompatibleDatabaseError';
  }
}

/**
 * The stored numbers, or null for a database created before they were recorded (or a new one).
 * @param {import('node:sqlite').DatabaseSync} database
 */
export function readSchemaVersion(database) {
  const hasTable = database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(SCHEMA_VERSION_TABLE);
  if (!hasTable) return null;
  return database.prepare(`SELECT version, oldest_compatible_version, written_by FROM ${SCHEMA_VERSION_TABLE} WHERE id = 1`).get() ?? null;
}

/**
 * Throws IncompatibleDatabaseError if this EDJT can't use the database. Run before anything
 * changes it.
 * @param {import('node:sqlite').DatabaseSync} database
 */
export function checkSchemaCompatibility(database) {
  const stored = readSchemaVersion(database);
  if (stored && stored.oldest_compatible_version > SCHEMA_VERSION) {
    throw new IncompatibleDatabaseError({
      databaseVersion: stored.version,
      oldestCompatibleVersion: stored.oldest_compatible_version,
      writtenBy: stored.written_by,
    });
  }
  return stored;
}

/**
 * Records this EDJT's schema after the migrations. Never lowers either number, so an older (but
 * compatible) EDJT leaves a newer database marked as such.
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {string | null} appVersion
 */
export function recordSchemaVersion(database, appVersion) {
  database.exec(schemaVersionTableSql);
  // In the UPDATE, the bare column names are the stored values.
  database.prepare(`
    INSERT INTO ${SCHEMA_VERSION_TABLE} (id, version, oldest_compatible_version, written_by) VALUES (1, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET
      written_by = CASE WHEN excluded.version > version THEN excluded.written_by ELSE written_by END,
      version = MAX(version, excluded.version),
      oldest_compatible_version = MAX(oldest_compatible_version, excluded.oldest_compatible_version)
  `).run(SCHEMA_VERSION, OLDEST_COMPATIBLE_SCHEMA_VERSION, appVersion ?? null);
}
