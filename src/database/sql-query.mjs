import { spawn } from 'node:child_process';
import { logger } from '../logger.mjs';
import { openReadOnlyDatabase } from './database.mjs';
import { exposeEntryTextInSql } from './entry-compression.mjs';

export const MAX_RESULT_ROWS = 1000;
/** A query still running after this is stopped (its process killed). */
export const QUERY_TIME_LIMIT_MS = 60 * 1000;
/** The query process is closed after this long without a query, so it isn't kept for nothing. */
const IDLE_CLOSE_MS = 5 * 60 * 1000;
const STARTUP_TIME_LIMIT_MS = 30 * 1000;

/** Set for the query process: the app's entry script runs runSqlWorker instead of the app. */
export const SQL_WORKER_ENV = 'EDJT_SQL_WORKER';
const SQL_DATABASE_ENV = 'EDJT_SQL_DATABASE';

/**
 * Runs one query (the SQL tool's) on a read-only connection: its columns and up to
 * MAX_RESULT_ROWS rows, with numbers JSON can't hold exactly as strings.
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {string} queryText
 */
export function runSqlQuery(database, queryText) {
  const startTime = performance.now();
  const statement = database.prepare(queryText);
  statement.setReadBigInts(true);
  const columns = statement.columns().map((column) => column.name);
  const rows = [];
  let isTruncated = false;
  for (const row of statement.iterate()) {
    if (rows.length >= MAX_RESULT_ROWS) {
      isTruncated = true;
      break;
    }
    rows.push(columns.map((columnName) => toJsonSafeValue(row[columnName])));
  }
  return { columns, rows, rowCount: rows.length, isTruncated, maxRows: MAX_RESULT_ROWS, elapsedMs: Math.round(performance.now() - startTime) };
}

function toJsonSafeValue(value) {
  if (typeof value === 'bigint') {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString();
  }
  if (value instanceof Uint8Array) return `<blob ${value.byteLength} bytes>`;
  return value;
}

/**
 * The SQL tool's queries, run in a process of their own: a heavy one (a cross join of
 * journal_entries, say) would otherwise freeze the server, journal reading included, until it
 * finished, and node:sqlite can't interrupt a query. A process can be killed even in the middle of
 * SQLite's own work, so one that runs past QUERY_TIME_LIMIT_MS is stopped. One query at a time.
 *
 * The process is the app's own entry script (so it works in the packaged executable too, as the
 * background launch does), told by SQL_WORKER_ENV to run runSqlWorker. It's started on the first
 * query and closed when idle.
 */
export class SqlQueryRunner {
  /**
   * @param {object} options
   * @param {string} options.databasePath
   * @param {string} options.entryScript  the app's entry script (src/index.mjs, or the executable's)
   * @param {number} [options.timeLimitMs]
   */
  constructor({ databasePath, entryScript, timeLimitMs = QUERY_TIME_LIMIT_MS }) {
    this.databasePath = databasePath;
    this.entryScript = entryScript;
    this.timeLimitMs = timeLimitMs;
    this.child = null;
    this.childReady = null;
    /** Each process not gone yet (a stopped one takes a moment), with a promise for when it is. */
    this.childExits = new Map();
    this.isRunning = false;
    this.nextQueryId = 1;
    this.idleTimer = null;
  }

  /**
   * @param {string} queryText
   * @returns {Promise<ReturnType<typeof runSqlQuery>>} rejects with a status 400 error for a bad
   *   or too slow query, 409 while another is running
   */
  async run(queryText) {
    if (this.isRunning) throw Object.assign(new Error('Another query is still running. Try again once it has finished.'), { status: 409 });
    this.isRunning = true;
    clearTimeout(this.idleTimer);
    try {
      const child = await this.startChild();
      return await this.ask(child, queryText);
    } finally {
      this.isRunning = false;
      this.idleTimer = setTimeout(() => this.close(), IDLE_CLOSE_MS);
      this.idleTimer.unref?.();
    }
  }

  startChild() {
    if (this.childReady) return this.childReady;
    const child = spawn(process.execPath, [this.entryScript], {
      env: { ...process.env, [SQL_WORKER_ENV]: '1', [SQL_DATABASE_ENV]: this.databasePath },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      windowsHide: true,
    });
    this.child = child;
    this.childExits.set(child, new Promise((resolve) => {
      const markGone = () => {
        this.childExits.delete(child);
        resolve();
      };
      child.once('exit', markGone);
      // One that couldn't be started never exits.
      child.once('error', () => { if (child.pid === undefined) markGone(); });
    }));
    child.once('exit', () => {
      if (this.child === child) {
        this.child = null;
        this.childReady = null;
      }
    });
    this.childReady = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('The query process didn\'t start.'));
      }, STARTUP_TIME_LIMIT_MS);
      child.on('message', (message) => {
        if (message?.type !== 'ready') return;
        clearTimeout(timer);
        resolve(child);
      });
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`The query process stopped as it started (exit code ${code}).`)); });
    });
    // Not started: the next query tries again.
    this.childReady.catch((error) => {
      logger.error('SQL tool:', error.message);
      if (this.child === child) {
        this.child = null;
        this.childReady = null;
      }
    });
    return this.childReady;
  }

  ask(child, queryText) {
    const id = this.nextQueryId++;
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        child.off('message', onMessage);
        child.off('exit', onExit);
      };
      const onMessage = (message) => {
        if (message?.id !== id) return;
        finish();
        if (message.error !== undefined) reject(Object.assign(new Error(message.error), { status: 400 }));
        else resolve(message.result);
      };
      const onExit = (code) => {
        finish();
        reject(new Error(`The query process stopped during the query (exit code ${code}).`));
      };
      const timer = setTimeout(() => {
        finish();
        // The only way to stop it. Forgotten now, not once it has exited, so the next query
        // starts a new process rather than asking this one.
        child.kill();
        if (this.child === child) {
          this.child = null;
          this.childReady = null;
        }
        reject(Object.assign(new Error(`The query was stopped after ${this.timeLimitMs / 1000} seconds. Try a narrower one (with WHERE or LIMIT).`), { status: 400 }));
      }, this.timeLimitMs);
      child.on('message', onMessage);
      child.on('exit', onExit);
      try {
        child.send({ id, query: queryText });
      } catch (error) {
        finish();
        reject(error);
      }
    });
  }

  /**
   * Closes the query process (when idle, and for tests); the next query starts another.
   * @returns {Promise<void>} once every query process is gone: until then, Windows won't let the
   *   database file be deleted
   */
  async close() {
    clearTimeout(this.idleTimer);
    this.child?.kill();
    this.child = null;
    this.childReady = null;
    await Promise.all(this.childExits.values());
  }
}

/**
 * The query process (SqlQueryRunner): a read-only connection answering each query sent. It exits
 * when the app does (the IPC channel closes).
 */
export function runSqlWorker() {
  const database = openReadOnlyDatabase(process.env[SQL_DATABASE_ENV]);
  exposeEntryTextInSql(database);
  process.on('message', ({ id, query }) => {
    try {
      process.send({ id, result: runSqlQuery(database, query) });
    } catch (error) {
      process.send({ id, error: error.message });
    }
  });
  process.once('disconnect', () => process.exit(0));
  process.send({ type: 'ready' });
}
