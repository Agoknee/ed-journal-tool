import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { openDatabase } from '../src/database/database.mjs';
import { getDatabaseStats } from '../src/database/database-maintenance.mjs';
import { compactJournalEntries, getEntryCodec, vacuumIfDue } from '../src/database/entry-compression.mjs';
import { coreSchemaSql } from '../src/database/schema.mjs';
import { createJournalRoutes } from '../src/server/routes/journal-routes.mjs';
import { createSqlRoutes } from '../src/server/routes/sql-routes.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

/** A varied play session, including text that only round-trips if stored byte for byte. */
function playSession(at, count) {
  const events = [...sessionStart({ credits: 50_000, at })];
  for (let index = 0; index < count; index += 1) {
    events.push(event('Bounty', { Target: 'pirate', TotalReward: 1000 + index, VictimFaction: 'Ünïcødé Brothers 🚀' }, at));
    events.push(event('ReceiveText', { From: 'CMDR Zoë', Message: `o7 «${index}» 日本語`, Channel: 'local' }, at));
    events.push(event('MarketSell', { MarketID: 1, Type: 'gold', Count: 2, SellPrice: 500, TotalSale: 1000, AvgPricePaid: 400 }, at));
  }
  events.push(event('Shutdown', {}, at));
  return events;
}

async function serve(fixture) {
  const app = express();
  app.use(express.json());
  app.use('/api', createJournalRoutes(fixture.database));
  const sqlRoutes = createSqlRoutes(fixture.databasePath, fixture.database);
  app.use('/api/sql', sqlRoutes);
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    get: async (apiPath) => (await fetch(base + apiPath)).json(),
    sql: async (query) => (await fetch(`${base}/api/sql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) })).json(),
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      sqlRoutes.closeDatabase();
    },
  };
}

function withoutTiming({ elapsedMs: _elapsedMs, ...result }) {
  return result;
}

/** Everything a user can see that comes from stored entries. */
async function captureViews(fixture, api) {
  const commanderId = fixture.commanderId();
  const stats = {};
  for (const statPath of ['credits', 'commodities/trades', 'commodities/totals', 'combat/status', 'chat/messages', 'chat/totals', 'commanders']) {
    const { status, body } = await fixture.get(`/api/stats/${statPath}?commander=${commanderId}`);
    assert.equal(status, 200, statPath);
    stats[statPath] = body;
  }
  const fileIds = fixture.database.prepare('SELECT id FROM journal_files ORDER BY id').all().map((row) => row.id);
  const entries = [];
  for (const fileId of fileIds) entries.push(await api.get(`/api/journals/${fileId}/entries?limit=1000&order=asc`));
  return {
    stats,
    entries,
    summary: (await api.get(`/api/journals/summary?commander=${commanderId}`)).topEvents,
    allSummary: (await api.get('/api/journals/summary')).topEvents,
    sql: withoutTiming(await api.sql("SELECT COUNT(*) AS bounties, SUM(json_extract(data, '$.TotalReward')) AS reward, MAX(data) AS last FROM journal_entries WHERE event = 'Bounty'")),
  };
}

/** Each stored entry, decoded, next to the exact line in its journal file. */
function assertEntriesMatchFiles(fixture) {
  const codec = getEntryCodec(fixture.database);
  const files = fixture.database.prepare('SELECT id, file_name FROM journal_files').all();
  let checkedCount = 0;
  for (const file of files) {
    const lines = readFileSync(path.join(fixture.journalDirectory, file.file_name), 'utf8').split('\r\n');
    for (const entry of fixture.database.prepare('SELECT line_number, data FROM journal_entries WHERE journal_file_id = ?').all(file.id)) {
      assert.equal(codec.decode(entry.data), lines[entry.line_number - 1]);
      checkedCount += 1;
    }
  }
  return checkedCount;
}

test('entry codec: lossless with and without a dictionary, and never changes text it can’t store exactly', async () => {
  const fixture = await createFixture();
  try {
    const codec = getEntryCodec(fixture.database);
    const line = JSON.stringify(event('ReceiveText', { Message: 'Zoë 🚀 日本語' }));
    const plain = codec.encode(line);
    assert.equal(plain[0], 0);
    assert.equal(codec.decode(plain), line);
    assert.equal(codec.decode(line), line, 'old uncompressed entries read as they are');
    const broken = '{"Message":"\uD800"}';
    assert.equal(codec.encode(broken), broken);
  } finally {
    await fixture.close();
  }
});

test('compacting entries keeps every stored line, stat and query result exactly the same', async () => {
  const fixture = await createFixture();
  const api = await serve(fixture);
  try {
    fixture.writeJournal(playSession('2026-01-01T00:00:00Z', 150));
    fixture.writeJournal(playSession('2026-01-02T00:00:00Z', 150));
    await fixture.build();
    const before = await captureViews(fixture, api);
    assert.equal(before.sql.rows[0][0], 300);
    assert.equal(before.summary.find((row) => row.event === 'Bounty').entry_count, 300);

    // In chunks of 100, so progress is reported along the way.
    const progress = [];
    const result = await compactJournalEntries(fixture.database, { minTrainingEntryCount: 1, chunkSize: 100, onProgress: (update) => progress.push(update) });
    const entryCount = fixture.database.prepare('SELECT COUNT(*) AS entryCount FROM journal_entries').get().entryCount;
    assert.equal(result.compressedCount, entryCount);
    assert.ok(progress.length >= 3, `${progress.length} progress updates`);
    assert.ok(progress.every((update, index) => index === 0 || update.checkedCount > progress[index - 1].checkedCount), 'progress only goes up');
    assert.deepEqual(progress.at(-1), { checkedCount: progress.at(-1).totalCount, totalCount: progress.at(-1).totalCount, compressedCount: entryCount });
    assert.equal(result.keptCount, 0);
    const storedKinds = fixture.database.prepare('SELECT typeof(data) AS kind, unicode(data) AS dictionaryId, COUNT(*) AS entryCount FROM journal_entries GROUP BY 1, 2').all();
    assert.deepEqual(storedKinds.map((row) => ({ ...row })), [{ kind: 'blob', dictionaryId: 1, entryCount }]);
    assert.equal(assertEntriesMatchFiles(fixture), entryCount);

    // Rebuilding every stat from the compressed entries gives the same results.
    fixture.statsEngine.resetAllModules();
    await fixture.statsEngine.processNewEntries();
    assert.deepEqual(await captureViews(fixture, api), before);

    // Running again has nothing to do; new entries use the dictionary straight away.
    assert.deepEqual(await compactJournalEntries(fixture.database, { minTrainingEntryCount: 1 }), { compressedCount: 0, keptCount: 0 });
    fixture.writeJournal(playSession('2026-01-03T00:00:00Z', 5));
    await fixture.build();
    assert.equal(fixture.database.prepare('SELECT COUNT(*) AS n FROM journal_entries WHERE typeof(data) != \'blob\' OR unicode(data) != 1').get().n, 0);
    assertEntriesMatchFiles(fixture);
    assert.equal((await api.get('/api/journals/summary')).topEvents.find((row) => row.event === 'Bounty').entry_count, 305);

    // Reprocessing a file replaces its event counts rather than adding to them.
    fixture.ingester.resetFile(1);
    await fixture.build();
    assert.equal((await api.get('/api/journals/summary')).topEvents.find((row) => row.event === 'Bounty').entry_count, 305);
  } finally {
    await api.close();
    await fixture.close();
  }
});

/** Each stored entry's dictionary id next to the one its event should have, as rows of mismatches. */
function entriesNotOnTheirDictionary(fixture) {
  const codec = getEntryCodec(fixture.database);
  return fixture.database.prepare('SELECT id, event, data FROM journal_entries').all()
    .filter((entry) => typeof entry.data === 'string' || entry.data[0] !== codec.dictionaryIdFor(entry.event));
}

test('per-event dictionaries: each busy event gets its own, entries read back exactly and are smaller, and stats are unchanged', async () => {
  const fixture = await createFixture();
  const api = await serve(fixture);
  try {
    fixture.writeJournal(playSession('2026-01-01T00:00:00Z', 150));
    fixture.writeJournal(playSession('2026-01-02T00:00:00Z', 150));
    await fixture.build();
    const before = await captureViews(fixture, api);

    await compactJournalEntries(fixture.database, { minTrainingEntryCount: 1, minEventEntryCount: 100 });
    const dictionaries = fixture.database.prepare('SELECT id, event FROM entry_dictionaries ORDER BY id').all().map((row) => ({ ...row }));
    assert.deepEqual(dictionaries, [
      { id: 1, event: null },
      // 300 entries each (most first; level, so by name).
      { id: 2, event: 'Bounty' },
      { id: 3, event: 'MarketSell' },
      { id: 4, event: 'ReceiveText' },
    ]);
    assert.deepEqual(entriesNotOnTheirDictionary(fixture), []);
    const codec = getEntryCodec(fixture.database);
    assert.equal(codec.dictionaryIdFor('Fileheader'), 1, 'events with few entries use the shared one');
    assert.equal(assertEntriesMatchFiles(fixture), fixture.database.prepare('SELECT COUNT(*) AS n FROM journal_entries').get().n);

    // Smaller than with the shared dictionary alone.
    const bounties = fixture.database.prepare("SELECT data FROM journal_entries WHERE event = 'Bounty'").all();
    const storedBytes = bounties.reduce((total, row) => total + row.data.length, 0);
    const sharedBytes = bounties.reduce((total, row) => total + codec.encode(codec.decode(row.data)).length, 0);
    assert.ok(storedBytes < sharedBytes, `${storedBytes} bytes with Bounty's own dictionary, ${sharedBytes} with the shared one`);

    fixture.statsEngine.resetAllModules();
    await fixture.statsEngine.processNewEntries();
    assert.deepEqual(await captureViews(fixture, api), before);
  } finally {
    await api.close();
    await fixture.close();
  }
});

test('per-event dictionaries: a database compacted with the shared one only rewrites those events, carrying on where it stopped', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal(playSession('2026-01-01T00:00:00Z', 150));
    fixture.writeJournal(playSession('2026-01-02T00:00:00Z', 150));
    await fixture.build();
    await compactJournalEntries(fixture.database, { minTrainingEntryCount: 1 });
    assert.equal(fixture.database.prepare('SELECT COUNT(*) AS n FROM entry_dictionaries').get().n, 1, 'no event has 500 entries');
    // As left by an EDJT from before event dictionaries.
    fixture.database.prepare("DELETE FROM storage_state WHERE key = 'entries_compacted_with_dictionary'").run();
    const untouched = fixture.database.prepare("SELECT id, data FROM journal_entries WHERE event NOT IN ('Bounty', 'MarketSell', 'ReceiveText')").all();

    // Stopped after the first chunk (quitting, say).
    const options = { minTrainingEntryCount: 1, minEventEntryCount: 100, chunkSize: 50 };
    const progress = [];
    await assert.rejects(compactJournalEntries(fixture.database, {
      ...options,
      onProgress: (update) => {
        progress.push(update);
        throw new Error('stopped');
      },
    }), /stopped/);
    assert.deepEqual(progress, [{ checkedCount: 50, totalCount: 900, compressedCount: 50 }], 'only the three events are checked');

    const finished = await compactJournalEntries(fixture.database, options);
    assert.equal(finished.compressedCount, 850);
    assert.deepEqual(entriesNotOnTheirDictionary(fixture), []);
    assertEntriesMatchFiles(fixture);
    const after = new Map(fixture.database.prepare('SELECT id, data FROM journal_entries').all().map((row) => [row.id, row.data]));
    for (const entry of untouched) assert.deepEqual(after.get(entry.id), entry.data, 'other entries are left as they were');
    assert.deepEqual(await compactJournalEntries(fixture.database, options), { compressedCount: 0, keptCount: 0 });
  } finally {
    await fixture.close();
  }
});

test('per-event dictionaries: built while the journals are first read, so later entries are stored with them', async () => {
  const fixture = await createFixture();
  try {
    const thresholds = { minTrainingEntryCount: 100, minEventEntryCount: 100 };
    fixture.ingester.dictionarySettings = { ...thresholds, checkEveryEntries: 100 };
    fixture.writeJournal(playSession('2026-01-01T00:00:00Z', 60));
    fixture.writeJournal(playSession('2026-01-02T00:00:00Z', 60));
    fixture.writeJournal(playSession('2026-01-03T00:00:00Z', 60));
    await fixture.build();

    // After the first file: the shared one. After the second: 120 of each busy event, so their own.
    assert.deepEqual(fixture.database.prepare('SELECT event FROM entry_dictionaries ORDER BY id').all().map((row) => row.event), [null, 'Bounty', 'MarketSell', 'ReceiveText']);
    const lastFileId = fixture.database.prepare('SELECT MAX(id) AS id FROM journal_files').get().id;
    const lastFileMismatches = entriesNotOnTheirDictionary(fixture).filter((entry) => fixture.database.prepare('SELECT journal_file_id AS fileId FROM journal_entries WHERE id = ?').get(entry.id).fileId === lastFileId);
    assert.deepEqual(lastFileMismatches, [], 'the third file was stored with them straight away');

    const entryCount = fixture.database.prepare('SELECT COUNT(*) AS n FROM journal_entries').get().n;
    const result = await compactJournalEntries(fixture.database, thresholds);
    assert.ok(result.compressedCount > 0 && result.compressedCount < entryCount * 0.7, `${result.compressedCount} of ${entryCount} rewritten`);
    assert.deepEqual(entriesNotOnTheirDictionary(fixture), []);
    assertEntriesMatchFiles(fixture);
  } finally {
    await fixture.close();
  }
});

test('per-event dictionaries: no more are built than the limit', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal(playSession('2026-01-01T00:00:00Z', 150));
    await fixture.build();
    await compactJournalEntries(fixture.database, { minTrainingEntryCount: 1, minEventEntryCount: 100, maxEventDictionaries: 2 });
    assert.deepEqual(fixture.database.prepare('SELECT event FROM entry_dictionaries ORDER BY id').all().map((row) => row.event), [null, 'Bounty', 'MarketSell']);
    assert.deepEqual(entriesNotOnTheirDictionary(fixture), []);
    assertEntriesMatchFiles(fixture);
  } finally {
    await fixture.close();
  }
});

test('an older database is migrated: event counts replace the index, entries are compressed and the file shrinks', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'edjt-compress-'));
  const databasePath = path.join(directory, 'old.db');
  let database = null;
  try {
    const old = new DatabaseSync(databasePath);
    old.exec(coreSchemaSql
      .replace('data             BLOB NOT NULL', 'data             TEXT NOT NULL')
      .replace(/CREATE TABLE IF NOT EXISTS (entry_dictionaries|journal_file_events|storage_state) \([\s\S]*?\)( WITHOUT ROWID)?;/g, ''));
    old.exec('CREATE INDEX idx_journal_entries_commander_time ON journal_entries(commander_id, timestamp);');
    old.exec("INSERT INTO commanders (id, commander_key, name) VALUES (1, 'F1', 'TESTER'); INSERT INTO journal_files (id, file_name, sort_key, commander_id) VALUES (1, 'a', 'a', 1), (2, 'b', 'b', 1);");
    const insert = old.prepare('INSERT INTO journal_entries (journal_file_id, commander_id, line_number, timestamp, event, data) VALUES (?, 1, ?, ?, ?, ?)');
    const originals = new Map();
    old.exec('BEGIN');
    for (let index = 1; index <= 30_000; index += 1) {
      const entry = event(index % 3 ? 'Music' : 'Bounty', { MusicTrack: `Track ${index % 7}`, TotalReward: index, Text: 'Zoë 🚀' });
      const text = JSON.stringify(entry);
      insert.run(index % 2 ? 1 : 2, index, entry.timestamp, entry.event, text);
      originals.set(index, text);
    }
    old.exec('COMMIT');
    old.close();

    database = openDatabase(databasePath);
    assert.equal(database.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name = 'idx_journal_entries_commander_time'").get().n, 0);
    const counts = database.prepare('SELECT journal_file_id, event, entry_count FROM journal_file_events ORDER BY 1, 2').all().map((row) => ({ ...row }));
    assert.deepEqual(counts, [
      { journal_file_id: 1, event: 'Bounty', entry_count: 5000 },
      { journal_file_id: 1, event: 'Music', entry_count: 10000 },
      { journal_file_id: 2, event: 'Bounty', entry_count: 5000 },
      { journal_file_id: 2, event: 'Music', entry_count: 10000 },
    ]);

    const result = await compactJournalEntries(database);
    assert.equal(result.compressedCount, 30_000);
    const codec = getEntryCodec(database);
    for (const row of database.prepare('SELECT id, data FROM journal_entries').all()) {
      assert.equal(typeof row.data, 'object');
      assert.equal(codec.decode(row.data), originals.get(row.id));
    }
    const sizeBefore = database.prepare('PRAGMA page_count').get().page_count;
    // Shown on the Settings page, which offers shrinking it now: compressing leaves half-empty pages, not free ones.
    assert.equal(getDatabaseStats(database, databasePath).isShrinkDue, true);
    assert.equal(vacuumIfDue(database), true);
    assert.equal(getDatabaseStats(database, databasePath).isShrinkDue, false);
    assert.ok(database.prepare('PRAGMA page_count').get().page_count < sizeBefore / 2);
    for (const row of database.prepare('SELECT id, data FROM journal_entries').all()) assert.equal(codec.decode(row.data), originals.get(row.id));
  } finally {
    database?.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
