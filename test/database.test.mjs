import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { cacheStatements, openDatabase } from '../src/database/database.mjs';

function withDirectory(run) {
  return async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'edjt-database-'));
    try {
      await run(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

test('statements: the same SQL gets the same statement, keeping the most recently used', () => {
  const database = cacheStatements(new DatabaseSync(':memory:'), 2);
  try {
    database.exec('CREATE TABLE t (value INTEGER)');
    const insert = database.prepare('INSERT INTO t (value) VALUES (?)');
    assert.equal(database.prepare('INSERT INTO t (value) VALUES (?)'), insert);
    insert.run(1);
    insert.run(2);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM t').get().n, 2);

    // Using the insert again keeps it; the count, used longest ago, makes way for a third.
    const count = database.prepare('SELECT COUNT(*) AS n FROM t');
    database.prepare('INSERT INTO t (value) VALUES (?)');
    database.prepare('SELECT SUM(value) AS total FROM t');
    assert.equal(database.prepare('INSERT INTO t (value) VALUES (?)'), insert);
    assert.notEqual(database.prepare('SELECT COUNT(*) AS n FROM t'), count);
  } finally {
    database.close();
  }
});

test('statements: a kept statement still works once its table is dropped and made again (a reset or rebuild)', () => {
  const database = cacheStatements(new DatabaseSync(':memory:'));
  try {
    database.exec('CREATE TABLE t (value INTEGER); INSERT INTO t VALUES (1);');
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM t').get().n, 1);
    database.exec('DROP TABLE t; CREATE TABLE t (value INTEGER, extra TEXT); INSERT INTO t VALUES (1, NULL), (2, NULL);');
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM t').get().n, 2);
  } finally {
    database.close();
  }
});

test('statements: a statement iterated to the end can be used again straight away', () => {
  const database = cacheStatements(new DatabaseSync(':memory:'));
  try {
    database.exec('CREATE TABLE t (value INTEGER); INSERT INTO t VALUES (1), (2), (3);');
    const values = () => [...database.prepare('SELECT value FROM t ORDER BY value').iterate()].map((row) => row.value);
    assert.deepEqual(values(), [1, 2, 3]);
    assert.deepEqual(values(), [1, 2, 3]);
  } finally {
    database.close();
  }
});

test('database: the WAL file is cut back after a large transaction', withDirectory((directory) => {
  const databasePath = path.join(directory, 'journals.db');
  const database = openDatabase(databasePath);
  try {
    database.exec('CREATE TABLE filler (data BLOB)');
    const insert = database.prepare('INSERT INTO filler (data) VALUES (?)');
    // About 40 MB in one transaction: more than the 32 MB limit.
    database.exec('BEGIN');
    for (let index = 0; index < 40000; index += 1) insert.run(Buffer.alloc(1000, index));
    database.exec('COMMIT');
    const walBytes = () => statSync(`${databasePath}-wal`).size;
    assert.ok(walBytes() > 32 * 1024 * 1024, `the WAL grew (${walBytes()} bytes)`);

    // Small writes, as while playing: once the WAL starts again from the beginning, it's cut back.
    for (let index = 0; index < 2000; index += 1) insert.run(Buffer.alloc(100));
    assert.ok(walBytes() <= 32 * 1024 * 1024, `the WAL was cut back (${walBytes()} bytes)`);
  } finally {
    database.close();
  }
}));
